// Regras do Fluxo de Caixa (funções puras; teste: node scripts/teste-fluxo-caixa.mts).
// Entrada é positiva, saída é negativa.

export type Camada = 'lancado' | 'autorizado' | 'pendente'
export type Situacao = 'Realizado' | 'Previsto' | 'Atrasado' | 'Ajuste'
export type TipoFluxo = 'entrada' | 'saida'

export interface Item {
  data: string // AAAA-MM-DD: dia em que entra no fluxo
  tipo: TipoFluxo
  valor: number
  camada: Camada
  situacao: Situacao
  empresa: string
  categoria: string
  parte: string
  pedido_id: number | null
  antigo?: string // 'MM/AAAA': pedido sem conta de mês que já passou; só entra se o usuário marcar na tela
  conciliado?: string // conta realizada vinculada ao extrato: data da linha do banco
}

export interface Conta {
  pedido_id: number | null
  data_vencimento: string | null
  data_pagamento: string | null
  valor_pagar: number | null
  valor_pagamento: number | null
  status: number | null // 3 = pago/recebido
  parte: string
  empresa: string
  categoria: string
  pedido_encerrado: boolean // pedido cancelado ou não autorizado
  conciliado?: string | null // data da linha do extrato vinculada
}

export interface LinhaPedido {
  pedido_id: number
  mes: number
  ano: number
  valor: number
  status: string // do pedido: 'Autorizado', 'Aguardando Autorização' ou 'Aguardando Ajuste'
  parte: string
  empresa: string
  categoria: string
}

const sinal = (tipo: TipoFluxo, v: number) => (tipo === 'saida' ? -v : v)
const dia = (d: string | null) => d?.slice(0, 10) ?? null

// Contas lançadas. Paga: data do pagamento (sem ela, o vencimento). Em aberto: vencimento; se já venceu, vai para hoje.
export function itensDasContas(tipo: TipoFluxo, contas: Conta[], hoje: string) {
  const itens: Item[] = []
  let semData = 0
  for (const c of contas) {
    const paga = c.status === 3 || c.valor_pagamento != null
    if (!paga && c.pedido_encerrado) continue
    const venc = dia(c.data_vencimento)
    const data = paga ? dia(c.data_pagamento) ?? venc : venc
    if (!data) { semData++; continue }
    const atrasada = !paga && data < hoje
    itens.push({
      data: atrasada ? hoje : data, tipo, camada: 'lancado',
      valor: sinal(tipo, Number((paga ? c.valor_pagamento ?? c.valor_pagar : c.valor_pagar) ?? 0)),
      situacao: paga ? 'Realizado' : atrasada ? 'Atrasado' : 'Previsto',
      empresa: c.empresa, categoria: c.categoria, parte: c.parte, pedido_id: c.pedido_id,
      ...(paga && c.conciliado && { conciliado: c.conciliado.slice(0, 10) }),
    })
  }
  return { itens, semData }
}

// Pedidos que ainda não viraram conta (com conta, o valor já está em "lançado"). O pedido só guarda mês e ano:
// entra no último dia do mês. Meses anteriores ao atual: somados em `antigos` (aviso) e marcados no item,
// datados de hoje, para a tela incluir quando o usuário pedir.
export function itensDosPedidos(tipo: TipoFluxo, linhas: LinhaPedido[], comConta: Set<number>, hoje: string) {
  const itens: Item[] = []
  let antigos = 0
  for (const l of linhas) {
    if (comConta.has(l.pedido_id)) continue
    const data = new Date(Date.UTC(l.ano, l.mes, 0)).toISOString().slice(0, 10)
    const valor = sinal(tipo, l.valor)
    const antigo = data.slice(0, 7) < hoje.slice(0, 7)
    if (antigo) antigos += valor
    itens.push({
      data: antigo ? hoje : data, tipo, valor, camada: l.status === 'Autorizado' ? 'autorizado' : 'pendente',
      situacao: antigo ? 'Atrasado' : 'Previsto',
      empresa: l.empresa, categoria: l.categoria, parte: l.parte, pedido_id: l.pedido_id,
      ...(antigo && { antigo: `${data.slice(5, 7)}/${data.slice(0, 4)}` }),
    })
  }
  return { itens, antigos }
}

export interface Ponto { data: string; lancado: number; autorizado: number; pendente: number }
export interface SaldoInicial { valor: number; data: string }

const proximoDia = (d: string) => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)

// Saldo acumulado dia a dia. As três linhas são cumulativas: lançado; + autorizados; + pendentes.
// Com saldo inicial, soma a partir da data dele; sem saldo, começa em 0 no início do período.
// porMes: um ponto por mês (saldo no último dia mostrado).
export function serie(itens: Item[], saldo: SaldoInicial | null, de: string, ate: string, porMes: boolean): Ponto[] {
  const inicio = saldo && saldo.data > de ? saldo.data : de
  const contaDesde = saldo ? saldo.data : de
  const base = saldo?.valor ?? 0
  const total: Record<Camada, number> = { lancado: 0, autorizado: 0, pendente: 0 }
  const porDia = new Map<string, Item[]>()
  for (const i of itens) {
    if (i.data < contaDesde || i.data > ate) continue
    if (i.data < inicio) total[i.camada] += i.valor
    else porDia.set(i.data, [...(porDia.get(i.data) ?? []), i])
  }
  const cents = (n: number) => Math.round(n * 100) / 100
  const pontos: Ponto[] = []
  for (let d = inicio; d <= ate; d = proximoDia(d)) {
    for (const i of porDia.get(d) ?? []) total[i.camada] += i.valor
    const lancado = base + total.lancado
    const ponto = { data: d, lancado: cents(lancado), autorizado: cents(lancado + total.autorizado), pendente: cents(lancado + total.autorizado + total.pendente) }
    if (porMes && pontos.length && pontos[pontos.length - 1].data.slice(0, 7) === d.slice(0, 7)) pontos[pontos.length - 1] = ponto
    else pontos.push(ponto)
  }
  return pontos
}

export interface Ajuste { data: string; valor: number; motivo: string; usuario: string; criado_em: string }

// Ajuste de saldo: entra no fluxo na data dele. Não conta como conciliado.
export const itensDosAjustes = (ajustes: Ajuste[]): Item[] => ajustes.map(a => ({
  data: a.data, tipo: a.valor < 0 ? 'saida' : 'entrada', valor: a.valor, camada: 'lancado', situacao: 'Ajuste',
  empresa: '', categoria: '', parte: a.motivo, pedido_id: null,
}))

// Saldo do sistema no fim do dia `ate`: saldo inicial + contas realizadas + ajustes. Sem saldo inicial, parte de 0 e soma tudo.
export function saldoDoSistema(itens: Item[], inicial: SaldoInicial | null, ate: string) {
  const soma = itens.reduce((s, i) =>
    (i.situacao === 'Realizado' || i.situacao === 'Ajuste') && i.data >= (inicial?.data ?? '') && i.data <= ate ? s + i.valor : s, inicial?.valor ?? 0)
  return Math.round(soma * 100) / 100
}

// Meses do período sem nenhum extrato importado: neles a diferença é falta de extrato.
export function mesesSemExtrato(periodos: { de: string; ate: string }[], de: string, ate: string) {
  const out: string[] = []
  for (let m = de.slice(0, 7); m <= ate.slice(0, 7);) {
    if (!periodos.some(x => x.de.slice(0, 7) <= m && x.ate.slice(0, 7) >= m)) out.push(m)
    const [a, n] = m.split('-').map(Number)
    m = new Date(Date.UTC(a, n, 1)).toISOString().slice(0, 7)
  }
  return out
}
