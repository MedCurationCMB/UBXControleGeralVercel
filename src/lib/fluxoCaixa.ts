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
  direto?: boolean // pedido sem fluxo (lançamento direto): não consome orçamento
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

// ---- Pedidos, contas e orçamento ----

export interface LinhaOrcamento { mes: string; valor: number; saldo: number; empresa: string; categoria: string } // mes: 'AAAA-MM'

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
    return [{ ...p, ano: Number(quando.slice(0, 4)), mes: Number(quando.slice(5, 7)), direto: true }]
  })
}

// ---- Recorte Tudo ----

// Os cinco estados de cada real, pelo mês do pedido/orçamento: livre + em aprovação + a lançar + a pagar + pago = orçado.
// "Pago" e "a pagar" usam o valor da conta (juros não contam). Fora dos cinco: pedido que não consome orçamento
// (lançado direto ou sem linha de orçamento) em `fora` (o que dele ainda não foi pago, se aprovado, em `foraAberto`), e conta acima do valor do pedido em `excesso`.
export const ESTADOS = ['livre', 'emAprovacao', 'aLancar', 'aPagar', 'pago'] as const
export type Estado = typeof ESTADOS[number]
export type MesEstados = { mes: string; orcado: number; fora: number; foraAberto: number; excesso: number } & Record<Estado, number>

export function mesesEntre(de: string, ate: string) {
  const out: string[] = []
  for (let m = de.slice(0, 7); m <= ate.slice(0, 7) && out.length < 60;) {
    out.push(m)
    const [a, n] = m.split('-').map(Number)
    m = new Date(Date.UTC(a, n, 1)).toISOString().slice(0, 7)
  }
  return out
}

export function estadosPorMes(contas: Conta[], linhas: LinhaPedido[], orcamento: LinhaOrcamento[], meses: string[]): MesEstados[] {
  const out = new Map(meses.map(mes => [mes, { mes, orcado: 0, livre: 0, emAprovacao: 0, aLancar: 0, aPagar: 0, pago: 0, fora: 0, foraAberto: 0, excesso: 0 } as MesEstados]))
  const somar = (mes: string, campo: Exclude<keyof MesEstados, 'mes'>, v: number) => {
    const m = out.get(mes)
    if (m) m[campo] = cents(m[campo] + v)
  }
  const comOrcamento = new Set<string>()
  for (const o of orcamento) {
    comOrcamento.add(`${o.empresa}|${o.categoria}|${o.mes}`)
    somar(o.mes, 'orcado', o.valor)
    somar(o.mes, 'livre', Math.max(o.saldo, 0))
  }
  const lancado = lancadoPorPedido(contas)
  const pago = lancadoPorPedido(contas.filter(paga))
  const antes = new Map<number, number>()
  const ultimoMes = new Map<number, string>()
  for (const l of [...linhas].sort((a, b) => a.ano - b.ano || a.mes - b.mes)) {
    const mes = mesDe(l)
    const ja = antes.get(l.pedido_id) ?? 0
    antes.set(l.pedido_id, ja + l.valor)
    ultimoMes.set(l.pedido_id, mes)
    const coberto = (total: Map<number, number>) => Math.min(Math.max((total.get(l.pedido_id) ?? 0) - ja, 0), l.valor)
    if (l.direto || !comOrcamento.has(`${l.empresa}|${l.categoria}|${mes}`)) {
      somar(mes, 'fora', l.valor)
      if (l.status === 'Autorizado') somar(mes, 'foraAberto', l.valor - coberto(pago))
    } else if (l.status !== 'Autorizado') somar(mes, 'emAprovacao', l.valor)
    else {
      somar(mes, 'pago', coberto(pago))
      somar(mes, 'aPagar', coberto(lancado) - coberto(pago))
      somar(mes, 'aLancar', l.valor - coberto(lancado))
    }
  }
  for (const [pedido, mes] of ultimoMes) somar(mes, 'excesso', Math.max((lancado.get(pedido) ?? 0) - antes.get(pedido)!, 0))
  return [...out.values()]
}

export interface PontoCaixa { chave: string; saldo: number; faixa: [number, number] | null; orcamento: number | null }
export interface BarraCaixa { chave: string; entradas: number; pago: number; lancado: number; aLancar: number; emAprovacao: number; liquido: number }
export interface Atraso { valor: number; qtd: number; partes: number }

// Linha de saldo, barras e indicadores do recorte Tudo, por datas de caixa. `itens` pode trazer os antigos: eles só
// entram em `antigos` (aviso), nunca nos gráficos. Pontos: fim de cada mês, mais "hoje". Até hoje é o realizado; depois,
// lançado + pedidos aprovados, com a faixa entre a menor e a maior das três previsões. O menor saldo é procurado dia a dia.
export function resumoCaixa(itens: Item[], saldo: SaldoInicial | null, orcamento: Item[], hoje: string, de: string, ate: string) {
  const base = saldo ?? { valor: 0, data: de }
  const validos = itens.filter(i => !i.antigo)
  const dias = serie(validos, base, de, ate, false)
  const orc = new Map(serie(orcamento, null, de, ate, false).map(p => [p.data, p.lancado]))
  const porData = new Map(dias.map(p => [p.data, p]))
  const saldoHoje = saldoDoSistema(validos, base, hoje)

  const pontos: PontoCaixa[] = []
  const barras: BarraCaixa[] = []
  const barra = (chave: string): BarraCaixa => ({ chave, entradas: 0, pago: 0, lancado: 0, aLancar: 0, emAprovacao: 0, liquido: 0 })
  const noPeriodo = validos.filter(i => i.data >= (dias[0]?.data ?? de) && i.data <= ate)
  const pontoHoje = () => {
    pontos.push({ chave: 'hoje', saldo: saldoHoje, faixa: [saldoHoje, saldoHoje], orcamento: saldoHoje })
    barras.push(barra('hoje'))
  }
  let temHoje = hoje < de || hoje > ate
  for (const mes of mesesEntre(dias[0]?.data ?? de, ate)) {
    if (!temHoje && mes >= hoje.slice(0, 7)) { pontoHoje(); temHoje = true }
    const fimDoMes = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).toISOString().slice(0, 10)
    const dia = fimDoMes < ate ? fimDoMes : ate
    const p = porData.get(dia)
    if (!p) continue
    if (dia < hoje) {
      pontos.push({ chave: mes, saldo: saldoDoSistema(validos, base, dia), faixa: null, orcamento: null })
    } else {
      const tres = [p.lancado, p.autorizado, p.pendente]
      pontos.push({ chave: mes, saldo: p.autorizado, faixa: [Math.min(...tres), Math.max(...tres)], orcamento: cents(p.pendente + (orc.get(dia) ?? 0)) })
    }
    const b = barra(mes)
    for (const i of noPeriodo) {
      if (i.data.slice(0, 7) !== mes) continue
      if (i.valor > 0) { if (i.camada !== 'pendente') b.entradas += i.valor; continue }
      const campo = i.camada === 'pendente' ? 'emAprovacao' : i.camada === 'autorizado' ? 'aLancar' : i.situacao === 'Realizado' || i.situacao === 'Ajuste' ? 'pago' : 'lancado'
      b[campo] -= i.valor
    }
    for (const k of ['entradas', 'pago', 'lancado', 'aLancar', 'emAprovacao'] as const) b[k] = cents(b[k])
    b.liquido = cents(b.entradas - b.pago - b.lancado - b.aLancar)
    barras.push(b)
  }

  const futuros = dias.filter(p => p.data >= hoje)
  const alvo = futuros.length ? futuros : dias
  const menor = alvo.reduce<Ponto | null>((m, p) => (!m || p.autorizado < m.autorizado ? p : m), null)
  const pior = alvo.length ? Math.min(...alvo.map(p => Math.min(p.lancado, p.autorizado, p.pendente))) : 0

  const aberto = (tipo: TipoFluxo) => {
    const v = noPeriodo.filter(i => i.tipo === tipo && (i.situacao === 'Previsto' || i.situacao === 'Atrasado') && i.camada !== 'pendente')
    const total = (camada: Camada) => cents(Math.abs(v.filter(i => i.camada === camada).reduce((s, i) => s + i.valor, 0)))
    return { lancado: total('lancado'), aLancar: total('autorizado') }
  }
  const atrasados = (tipo: TipoFluxo): Atraso => {
    const v = validos.filter(i => i.tipo === tipo && i.situacao === 'Atrasado' && i.camada === 'lancado')
    return { valor: cents(Math.abs(v.reduce((s, i) => s + i.valor, 0))), qtd: v.length, partes: new Set(v.map(i => i.parte)).size }
  }
  const antigo = (tipo: TipoFluxo) => cents(Math.abs(itens.filter(i => i.antigo && i.camada === 'autorizado' && i.tipo === tipo).reduce((s, i) => s + i.valor, 0)))

  return {
    pontos, barras, saldoHoje,
    menor: menor ? { data: menor.data, valor: menor.autorizado } : null, pior,
    pagar: aberto('saida'), receber: aberto('entrada'),
    atrasoPagar: atrasados('saida'), atrasoReceber: atrasados('entrada'),
    antigos: { pagar: antigo('saida'), receber: antigo('entrada') },
  }
}

// ---- Recortes Pagamentos e Recebimentos ----

const emAberto = (c: Conta) => !paga(c) && !c.pedido_encerrado

// Contas em aberto por dia de vencimento num mês ('AAAA-MM'). O que falta lançar não tem dia e não entra.
export function vencimentosPorDia(contas: Conta[], mes: string) {
  const total = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).getUTCDate()
  const dias = Array.from({ length: total }, (_, n) => ({ dia: n + 1, valor: 0 }))
  for (const c of contas) {
    const d = dia(c.data_vencimento)
    if (!emAberto(c) || d?.slice(0, 7) !== mes) continue
    const x = dias[Number(d.slice(8)) - 1]
    x.valor = cents(x.valor + Number(c.valor_pagar ?? 0))
  }
  return dias
}

// Contas vencidas em aberto, da mais antiga para a mais nova
export const atrasadas = (contas: Conta[], hoje: string) => contas
  .filter(c => emAberto(c) && c.data_vencimento != null && c.data_vencimento.slice(0, 10) < hoje)
  .map(c => ({ parte: c.parte, pedido_id: c.pedido_id, data: c.data_vencimento!.slice(0, 10), valor: Number(c.valor_pagar ?? 0) }))
  .sort((a, b) => a.data.localeCompare(b.data))

// Pedidos aprovados de meses anteriores ao atual com algo ainda a lançar (um por pedido, no mês mais antigo)
export function pedidosAntigos(contas: Conta[], linhas: LinhaPedido[], hoje: string) {
  const m = new Map<number, { pedido_id: number; mes: string; parte: string; empresa: string; valor: number }>()
  for (const l of aLancar(linhas, lancadoPorPedido(contas))) {
    if (l.status !== 'Autorizado' || mesDe(l) >= hoje.slice(0, 7)) continue
    const p = m.get(l.pedido_id) ?? { pedido_id: l.pedido_id, mes: mesDe(l), parte: l.parte, empresa: l.empresa, valor: 0 }
    p.valor = cents(p.valor + l.valor)
    m.set(l.pedido_id, p)
  }
  return [...m.values()].sort((a, b) => b.valor - a.valor)
}

// ---- Faixa de conciliação do recorte Tudo ----

// % do realizado (por valor, do início até hoje) que está vinculado ao extrato, e saldo do sistema x banco na data do
// saldo informado do banco. `partida` é o saldo inicial que faz a projeção partir do banco (null se não dá para comparar).
export function faixaConciliacao(itens: Item[], inicial: SaldoInicial | null, banco: SaldoInicial | null, hoje: string, de: string) {
  const base = inicial ?? { valor: 0, data: de }
  const realizados = itens.filter(i => i.situacao === 'Realizado' && i.data >= base.data && i.data <= hoje)
  const soma = (v: Item[]) => v.reduce((s, i) => s + Math.abs(i.valor), 0)
  const total = soma(realizados)
  const ref = banco && banco.data >= base.data ? banco : null
  const sistema = saldoDoSistema(itens, base, ref?.data ?? hoje)
  const diferenca = ref ? cents(ref.valor - sistema) : null
  return {
    pct: total ? Math.round((soma(realizados.filter(i => i.conciliado)) / total) * 100) : null,
    sistema, diferenca,
    partida: diferenca == null ? null : { valor: cents(base.valor + diferenca), data: base.data },
  }
}
