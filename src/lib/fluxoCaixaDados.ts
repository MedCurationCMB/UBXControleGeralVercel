import { clienteDoUsuario } from '@/lib/supabase/usuario'
import { createServerClient } from '@/lib/supabase/server'
import { CONTAS, type TipoConta } from '@/lib/extratoVinculo'
import {
  itensDasContas, itensDosPedidos, itensDosAjustes, lancadoPorPedido, linhasDeConsumo, datasPrevistas, comSaldoLivre,
  type Ajuste, type Conta, type Item, type LinhaOrcamento, type LinhaPedido, type SaldoInicial, type TipoFluxo,
} from '@/lib/fluxoCaixa'
import type { SessionPayload } from '@/types/database'

// Leitura e gravação do Fluxo de Caixa, usadas pelas rotas da tela e pelo MCP.
// Saldo inicial, saldo informado do banco e ajustes ficam em TABELA: sem policy de RLS, só o servidor lê e grava.
const TABELA = 'fluxo_saldo_lancamentos'
const PAGE = 1000
const EM_ABERTO = ['Autorizado', 'Aguardando Autorização', 'Aguardando Ajuste']

// Só owner e administrador sem módulo (o fluxo junta Pagamentos e Recebimentos)
export const podeFluxo = (s: SessionPayload) => s.hierarquia === 'owner' || (s.hierarquia === 'admin' && !s.modulo)
// Conciliação e saldo são do projeto inteiro: quem vê só alguns centros não recebe nem grava
export const veTudo = (s: SessionPayload) => s.hierarquia === 'owner' || !s.restrito
export const hojeBrasilia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const dataValida = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
const centavos = (v: number) => Math.round(v * 100) / 100

type Linha = Record<string, unknown>
type Resposta = PromiseLike<{ data: unknown; error: { message: string } | null }>

async function todas(consulta: (de: number, ate: number) => Resposta): Promise<Linha[]> {
  const out: Linha[] = []
  for (let de = 0; ; de += PAGE) {
    const { data, error } = await consulta(de, de + PAGE - 1)
    if (error) throw new Error(error.message)
    const lote = (data ?? []) as Linha[]
    out.push(...lote)
    if (lote.length < PAGE) return out
  }
}

// Linhas e períodos dos extratos do projeto (sem policy de RLS: cliente de serviço, filtrado pelo projeto)
async function carregarExtratos(projetoId: number) {
  const servico = createServerClient()
  const [extratos, linhas] = await Promise.all([
    todas((a, b) => servico.from('extratos_bancarios').select('periodo_inicio, periodo_fim').eq('projeto_id', projetoId).order('periodo_inicio').range(a, b)),
    todas((a, b) => servico.from('extratos_bancarios_lancamentos')
      .select('id, data, descricao, valor, extratos_bancarios!inner(projeto_id)')
      .eq('extratos_bancarios.projeto_id', projetoId).order('id').range(a, b)),
  ])
  return {
    periodos: extratos.map(e => ({ de: e.periodo_inicio as string, ate: e.periodo_fim as string })),
    linhas: linhas.map(l => ({ id: l.id as number, data: l.data as string, descricao: l.descricao as string, valor: Number(l.valor) })),
  }
}

async function carregar(db: Awaited<ReturnType<typeof clienteDoUsuario>>, projetoId: number, lado: TipoConta, hoje: string, dataDaLinha: Map<number, string>) {
  const { tabela, pedido, fluxo, parte, benef, status } = CONTAS[lado]
  const tipo: TipoFluxo = lado === 'pagar' ? 'saida' : 'entrada'

  const [contas, pedidos, linhas] = await Promise.all([
    todas((a, b) => db.from(tabela)
      .select(`id, pedido_id, data_vencimento, data_pagamento, valor_pagar, valor_pagamento, extrato_lancamento_id, ${status}, ${benef}, ${pedido}(empresa, categoria, ${parte}, status, cancelado, data_solicitacao)`)
      .eq('projeto_id', projetoId).order('id').range(a, b)),
    todas((a, b) => db.from(pedido).select(`id, status, valor_pedido, empresa, categoria, ${parte}, data_solicitacao, finalizado_em`).eq('projeto_id', projetoId)
      .in('status', EM_ABERTO).not('cancelado', 'is', true).order('id').range(a, b)),
    todas((a, b) => db.from(fluxo).select(`pedido_id, mes, ano, valor_referente, finalizado_sem_lancar, empresa, categoria, ${parte}, ${benef}`)
      .eq('projeto_id', projetoId).order('id').range(a, b)),
  ])

  const lancadas: Conta[] = contas.map(c => {
    const p = (c[pedido] ?? {}) as Linha
    return {
      pedido_id: c.pedido_id as number | null,
      data_vencimento: c.data_vencimento as string | null,
      data_pagamento: c.data_pagamento as string | null,
      valor_pagar: c.valor_pagar as number | null,
      valor_pagamento: c.valor_pagamento as number | null,
      status: c[status] as number | null,
      parte: (c[benef] ?? p[parte] ?? '') as string,
      empresa: (p.empresa ?? '') as string,
      categoria: (p.categoria ?? '') as string,
      pedido_encerrado: p.cancelado === true || p.status === 'Não Autorizado' || p.status === 'Cancelado',
      conciliado: dataDaLinha.get(c.extrato_lancamento_id as number) ?? null,
      data_lancamento: (p.data_solicitacao as string | null) ?? null,
    }
  })
  const statusDoPedido = new Map(pedidos.map(p => [p.id as number, p.status as string]))
  const finalizados = new Set(pedidos.filter(p => p.finalizado_em != null).map(p => p.id as number))
  const doPedido: LinhaPedido[] = linhas.filter(l => statusDoPedido.has(l.pedido_id as number)).map(l => ({
    pedido_id: l.pedido_id as number,
    mes: Number(l.mes),
    ano: Number(l.ano),
    // a sobra finalizada sai do valor: não é mais esperada nem consome orçamento
    valor: Math.round((Number(l.valor_referente) - Number(l.finalizado_sem_lancar ?? 0)) * 100) / 100,
    semLancar: Number(l.finalizado_sem_lancar ?? 0),
    finalizado: finalizados.has(l.pedido_id as number),
    status: statusDoPedido.get(l.pedido_id as number)!,
    parte: (l[benef] ?? l[parte] ?? '') as string,
    empresa: (l.empresa ?? '') as string,
    categoria: (l.categoria ?? '') as string,
  }))

  const comParcela = new Set(linhas.map(l => l.pedido_id as number))
  const comData = datasPrevistas(lancadas, doPedido)
  const consumo = linhasDeConsumo(doPedido, pedidos.filter(p => !finalizados.has(p.id as number)).map(p => ({
    pedido_id: p.id as number, valor: Number(p.valor_pedido), status: p.status as string, parte: (p[parte] ?? '') as string,
    empresa: (p.empresa ?? '') as string, categoria: (p.categoria ?? '') as string, data: p.data_solicitacao as string | null,
  })), comParcela, comData)

  const a = itensDasContas(tipo, comData, hoje)
  const b = itensDosPedidos(tipo, consumo, lancadoPorPedido(comData), hoje)
  const vinculadas = contas.map(c => c.extrato_lancamento_id as number | null).filter((x): x is number => x != null)
  return { itens: [...a.itens, ...b.itens], semData: a.semData, antigos: b.antigos, vinculadas, contas: comData, doPedido: consumo }
}

export async function carregarFluxo(s: SessionPayload) {
  const db = await clienteDoUsuario(s) // com RLS: projeto e centros do usuário
  const hoje = hojeBrasilia()
  const completo = veTudo(s)
  const [extratos, saldos] = await Promise.all([
    completo ? carregarExtratos(s.projetoId) : { periodos: [], linhas: [] },
    todas((a, b) => createServerClient().from(TABELA).select('tipo, data, valor, motivo, usuario, criado_em')
      .eq('projeto_id', s.projetoId).order('id').range(a, b)),
  ])
  const dataDaLinha = new Map(extratos.linhas.map(l => [l.id, l.data]))
  const [pagar, receber, orcamentoLancado, orcamentoVendasLancado, fluxos] = await Promise.all([
    carregar(db, s.projetoId, 'pagar', hoje, dataDaLinha),
    carregar(db, s.projetoId, 'receber', hoje, dataDaLinha),
    carregarOrcamento(db, s.projetoId, 'pagar'),
    carregarOrcamento(db, s.projetoId, 'receber'),
    db.from('config').select('chave, valor').eq('projeto_id', s.projetoId).in('chave', ['fluxo_sistema', 'fluxo_sistema_receita']),
  ])
  if (fluxos.error) throw new Error(fluxos.error.message)
  // Fluxo 3 = sem pedido (a conta é lançada direto). Vale por lado.
  const semPedido = (chave: string) => fluxos.data?.find(f => f.chave === chave)?.valor === '3'
  const orcamento = comSaldoLivre(orcamentoLancado, pagar.contas, pagar.doPedido)
  const orcamentoVendas = comSaldoLivre(orcamentoVendasLancado, receber.contas, receber.doPedido)
  // vale o último registro de cada tipo; os anteriores ficam como histórico
  const ultimo = (tipo: string): SaldoInicial | null => {
    const r = saldos.filter(x => x.tipo === tipo).at(-1)
    return r ? { valor: Number(r.valor), data: r.data as string } : null
  }
  // quem vê só alguns centros usa a data de início, mas não recebe valores do projeto inteiro
  const inicial = ultimo('saldo_inicial')
  const ajustes: Ajuste[] = saldos.filter(x => completo && x.tipo === 'ajuste').map(x => ({
    data: x.data as string, valor: Number(x.valor), motivo: x.motivo as string, usuario: x.usuario as string, criado_em: x.criado_em as string,
  }))
  const vinculadas = new Set([...pagar.vinculadas, ...receber.vinculadas])
  const itens: Item[] = [...pagar.itens, ...receber.itens, ...itensDosAjustes(ajustes)].sort((x, y) => x.data.localeCompare(y.data))
  // ponytail: devolve todos os itens e quem chama filtra; agregar no banco se passar de dezenas de milhares de contas
  return {
    hoje, itens, completo, ajustes, orcamento, orcamentoVendas,
    lados: {
      pagar: { contas: pagar.contas, linhas: pagar.doPedido },
      receber: { contas: receber.contas, linhas: receber.doPedido },
    },
    saldoInicial: inicial && !completo ? { valor: 0, data: inicial.data } : inicial,
    saldoBanco: completo ? ultimo('saldo_banco') : null,
    periodos: extratos.periodos,
    linhasSemConta: extratos.linhas.filter(l => !vinculadas.has(l.id)).sort((x, y) => x.data.localeCompare(y.data)),
    semData: { qtd: pagar.semData.qtd + receber.semData.qtd, valor: pagar.semData.valor + receber.semData.valor },
    semPedido: { pagar: semPedido('fluxo_sistema'), receber: semPedido('fluxo_sistema_receita') },
    antigos: { saida: pagar.antigos, entrada: receber.antigos },
  }
}

const TABELA_ORCAMENTO = { pagar: 'controle_orcamento', receber: 'controle_orcamento_receita' } as const

async function carregarOrcamento(db: Awaited<ReturnType<typeof clienteDoUsuario>>, projetoId: number, lado: TipoConta): Promise<LinhaOrcamento[]> {
  const orc = await todas((a, b) => db.from(TABELA_ORCAMENTO[lado]).select('empresa, categoria, mes, ano, valor_orcamento, saldo')
    .eq('projeto_id', projetoId).order('id').range(a, b))
  // view sem RLS: filtrada pelo projeto, e só entra em linha de orçamento que o usuário já enxerga
  const { data: reservas, error } = await createServerClient().from('realocacao_reservas').select('empresa, categoria, mes, ano, valor')
    .eq('projeto_id', projetoId).eq('modulo', lado === 'pagar' ? 'pagamentos' : 'recebimentos')
  if (error) throw new Error(error.message)
  const reserva = new Map((reservas ?? []).map(r => [`${r.empresa}|${r.categoria}|${r.mes}|${r.ano}`, Number(r.valor)]))
  return orc.map(o => ({
    mes: `${o.ano}-${String(o.mes).padStart(2, '0')}`, valor: Number(o.valor_orcamento), saldo: Number(o.saldo),
    empresa: (o.empresa ?? '') as string, categoria: (o.categoria ?? '') as string,
    reserva: reserva.get(`${o.empresa}|${o.categoria}|${o.mes}|${o.ano}`),
  }))
}

// Abas Compras ('pagar') e Vendas ('receber'): contas, fluxo dos pedidos em aberto e orçamento (o RLS do usuário vale)
export async function carregarVisao(s: SessionPayload, lado: TipoConta) {
  const db = await clienteDoUsuario(s)
  const hoje = hojeBrasilia()
  const [dados, orcamento, saldo] = await Promise.all([
    carregar(db, s.projetoId, lado, hoje, new Map()),
    carregarOrcamento(db, s.projetoId, lado),
    createServerClient().from(TABELA).select('data').eq('projeto_id', s.projetoId).eq('tipo', 'saldo_inicial')
      .order('id', { ascending: false }).limit(1).maybeSingle(),
  ])
  if (saldo.error) throw new Error(saldo.error.message)
  return { hoje, inicio: (saldo.data?.data as string | undefined) ?? null, contas: dados.contas, linhas: dados.doPedido, orcamento: comSaldoLivre(orcamento, dados.contas, dados.doPedido) }
}

export type ErroSaldo = { erro: string; status: number }
export interface NovoSaldo { tipo: unknown; data: unknown; valor: unknown; motivo?: unknown }

// Confere um saldo ou ajuste antes de gravar (também usado na prévia do MCP). Quem chama já conferiu o perfil.
export async function conferirSaldo(projetoId: number, { tipo, data, valor, motivo }: NovoSaldo): Promise<ErroSaldo | null> {
  const erro = (m: string, status = 400) => ({ erro: m, status })
  if (tipo !== 'saldo_inicial' && tipo !== 'saldo_banco' && tipo !== 'ajuste') return erro('Tipo inválido')
  if (typeof valor !== 'number' || !Number.isFinite(valor) || !dataValida(data)) return erro('Informe o valor e a data')
  if (tipo !== 'ajuste') return null
  if (centavos(valor) === 0) return erro('O ajuste não pode ser zero')
  if (String(motivo ?? '').trim().length < 5) return erro('Descreva o motivo do ajuste (mínimo 5 letras)')
  if (data > hojeBrasilia()) return erro('O ajuste não pode ter data futura')
  // sem saldo inicial a diferença não significa nada, e o ajuste não pode ser apagado
  const { data: inicial, error } = await createServerClient().from(TABELA).select('data')
    .eq('projeto_id', projetoId).eq('tipo', 'saldo_inicial').order('id', { ascending: false }).limit(1).maybeSingle()
  if (error) return erro(error.message, 500)
  if (!inicial || (inicial.data as string) > data) return erro('Informe o saldo inicial, com data anterior à do ajuste, antes de ajustar')
  return null
}

// Só inclui: nada é editado nem apagado (correção = novo registro).
export async function gravarSaldo(projetoId: number, usuario: string, novo: NovoSaldo): Promise<ErroSaldo | null> {
  const problema = await conferirSaldo(projetoId, novo)
  if (problema) return problema
  const { error } = await createServerClient().from(TABELA).insert({
    projeto_id: projetoId, tipo: novo.tipo, data: novo.data, valor: centavos(novo.valor as number),
    motivo: novo.tipo === 'ajuste' ? String(novo.motivo).trim() : null, usuario,
  })
  return error ? { erro: error.message, status: 500 } : null
}
