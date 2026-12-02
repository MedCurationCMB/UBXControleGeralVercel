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

// O que falta lançar de cada pedido (o já lançado está nas contas). O pedido só guarda mês e ano:
// entra no último dia do mês. Meses anteriores ao atual: somados em `antigos` (aviso) e marcados no item,
// datados de hoje, para a tela incluir quando o usuário pedir.
export function itensDosPedidos(tipo: TipoFluxo, linhas: LinhaPedido[], lancado: Map<number, number>, hoje: string) {
  const itens: Item[] = []
  let antigos = 0
  for (const l of aLancar(linhas, lancado)) {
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

// ---- Visões de Compras e de Vendas (por mês): a escadinha orçado > pedido > aprovado > lançado > pago/recebido ----

export interface LinhaOrcamento { mes: string; valor: number; saldo: number; empresa: string; categoria: string } // mes: 'AAAA-MM'
export const SERIES_COMPRAS = ['orcado', 'saldoOrcamento', 'aprovado', 'naoAprovado', 'lancado', 'pago', 'aLancar', 'aPagarLancado', 'aPagarTotal'] as const
export type SerieCompras = typeof SERIES_COMPRAS[number]
export type MesCompras = { mes: string } & Record<SerieCompras, number>

const mesDe = (l: { ano: number; mes: number }) => `${l.ano}-${String(l.mes).padStart(2, '0')}`
const paga = (c: Conta) => c.status === 3 || c.valor_pagamento != null
const cents = (n: number) => Math.round(n * 100) / 100

// Quanto já foi lançado em contas, por pedido
export function lancadoPorPedido(contas: Conta[]) {
  const m = new Map<number, number>()
  for (const c of contas) {
    if (c.pedido_id != null && (paga(c) || !c.pedido_encerrado)) m.set(c.pedido_id, (m.get(c.pedido_id) ?? 0) + Number(c.valor_pagar ?? 0))
  }
  return m
}

// O que falta lançar de cada pedido, nos meses do fluxo dele: o já lançado abate os meses mais antigos primeiro.
export function aLancar(linhas: LinhaPedido[], lancado: Map<number, number>): LinhaPedido[] {
  const resta = new Map(lancado)
  const out: LinhaPedido[] = []
  for (const l of [...linhas].sort((a, b) => a.ano - b.ano || a.mes - b.mes)) {
    const disponivel = resta.get(l.pedido_id) ?? 0
    const usado = Math.min(disponivel, l.valor)
    resta.set(l.pedido_id, disponivel - usado)
    const falta = cents(l.valor - usado)
    if (falta > 0) out.push({ ...l, valor: falta })
  }
  return out
}

// Meses de `de` a `ate` ('AAAA-MM'). O que está em aberto de mês passado (a lançar e a pagar) entra no mês atual;
// do orçamento, o saldo não usado de meses passados fica fora. Não aprovado = aguardando autorização ou ajuste.
export function visaoCompras(contas: Conta[], linhas: LinhaPedido[], orcamento: LinhaOrcamento[], hoje: string, de: string, ate: string): MesCompras[] {
  const meses = new Map<string, MesCompras>()
  for (let m = de; m <= ate && meses.size < 60;) {
    meses.set(m, { mes: m, ...Object.fromEntries(SERIES_COMPRAS.map(s => [s, 0])) } as MesCompras)
    const [a, n] = m.split('-').map(Number)
    m = new Date(Date.UTC(a, n, 1)).toISOString().slice(0, 7)
  }
  const atual = hoje.slice(0, 7)
  const somar = (m: string, serie: SerieCompras, v: number) => {
    const linha = meses.get(m)
    if (linha) linha[serie] = cents(linha[serie] + v)
  }
  const emAberto = (m: string) => (m < atual ? atual : m)

  for (const c of contas) {
    const venc = dia(c.data_vencimento)
    const quando = venc ?? dia(c.data_pagamento)
    if (!quando || (!paga(c) && c.pedido_encerrado)) continue
    somar(quando.slice(0, 7), 'lancado', Number(c.valor_pagar ?? 0))
    if (paga(c)) somar((dia(c.data_pagamento) ?? quando).slice(0, 7), 'pago', Number(c.valor_pagamento ?? c.valor_pagar ?? 0))
    else {
      somar(emAberto(quando.slice(0, 7)), 'aPagarLancado', Number(c.valor_pagar ?? 0))
      somar(emAberto(quando.slice(0, 7)), 'aPagarTotal', Number(c.valor_pagar ?? 0))
    }
  }
  for (const l of linhas) somar(mesDe(l), l.status === 'Autorizado' ? 'aprovado' : 'naoAprovado', l.valor)
  for (const l of aLancar(linhas, lancadoPorPedido(contas))) {
    if (l.status !== 'Autorizado') continue
    somar(emAberto(mesDe(l)), 'aLancar', l.valor)
    somar(emAberto(mesDe(l)), 'aPagarTotal', l.valor)
  }
  for (const o of orcamento) {
    somar(o.mes, 'orcado', o.valor)
    if (o.mes >= atual) somar(o.mes, 'saldoOrcamento', Math.max(o.saldo, 0))
  }
  return [...meses.values()]
}

export interface PedidoCompra {
  pedido_id: number; parte: string; empresa: string; categoria: string; aprovado: boolean; meses: string[]
  valor: number; lancado: number; pago: number; aLancar: number; aPagarLancado: number; aPagarTotal: number
}

// Um pedido por linha, com a mesma conta da escadinha
export function pedidosDeCompra(contas: Conta[], linhas: LinhaPedido[]): PedidoCompra[] {
  const m = new Map<number, PedidoCompra>()
  for (const l of linhas) {
    const p = m.get(l.pedido_id) ?? {
      pedido_id: l.pedido_id, parte: l.parte, empresa: l.empresa, categoria: l.categoria, aprovado: l.status === 'Autorizado',
      meses: [], valor: 0, lancado: 0, pago: 0, aLancar: 0, aPagarLancado: 0, aPagarTotal: 0,
    }
    p.valor = cents(p.valor + l.valor)
    p.meses.push(mesDe(l))
    m.set(l.pedido_id, p)
  }
  for (const c of contas) {
    const p = c.pedido_id == null ? undefined : m.get(c.pedido_id)
    if (!p) continue
    p.lancado = cents(p.lancado + Number(c.valor_pagar ?? 0))
    if (paga(c)) p.pago = cents(p.pago + Number(c.valor_pagamento ?? c.valor_pagar ?? 0))
    else p.aPagarLancado = cents(p.aPagarLancado + Number(c.valor_pagar ?? 0))
  }
  for (const p of m.values()) {
    p.aLancar = p.aprovado ? Math.max(cents(p.valor - p.lancado), 0) : 0
    p.aPagarTotal = cents(p.aLancar + p.aPagarLancado)
  }
  return [...m.values()].sort((a, b) => b.pedido_id - a.pedido_id)
}

// Saldo do orçamento como saída (compras) ou entrada (vendas) possível, linha à parte no Fluxo de Caixa:
// último dia do mês, só do mês atual em diante; o que sobrou de meses passados fica fora.
export const itensDoOrcamento = (orcamento: LinhaOrcamento[], hoje: string, tipo: TipoFluxo = 'saida'): Item[] => orcamento
  .filter(o => o.saldo > 0 && o.mes >= hoje.slice(0, 7))
  .map(o => ({
    data: new Date(Date.UTC(Number(o.mes.slice(0, 4)), Number(o.mes.slice(5)), 0)).toISOString().slice(0, 10),
    tipo, valor: sinal(tipo, o.saldo), camada: 'lancado', situacao: 'Previsto', empresa: o.empresa, categoria: o.categoria, parte: '', pedido_id: null,
  }))

export interface PedidoSemFluxo {
  pedido_id: number; valor: number; status: string; parte: string; empresa: string; categoria: string
  data: string | null // data da solicitação
}

// Pedido sem linha de fluxo (lançamento direto, fluxo 3): vira uma linha com o valor do pedido,
// no mês do primeiro vencimento das contas dele; sem conta, no mês da solicitação.
export function linhasSemFluxo(pedidos: PedidoSemFluxo[], comFluxo: Set<number>, contas: Conta[]): LinhaPedido[] {
  const vencimento = new Map<number, string>()
  for (const c of contas) {
    const d = dia(c.data_vencimento) ?? dia(c.data_pagamento)
    const atual = c.pedido_id == null ? undefined : vencimento.get(c.pedido_id)
    if (c.pedido_id != null && d && (!atual || d < atual)) vencimento.set(c.pedido_id, d)
  }
  return pedidos.flatMap(({ data, ...p }) => {
    const quando = vencimento.get(p.pedido_id) ?? data
    if (comFluxo.has(p.pedido_id) || !quando || !(p.valor > 0)) return []
    return [{ ...p, ano: Number(quando.slice(0, 4)), mes: Number(quando.slice(5, 7)) }]
  })
}
