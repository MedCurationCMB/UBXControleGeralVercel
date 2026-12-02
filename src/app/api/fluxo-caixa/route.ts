import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { clienteDoUsuario } from '@/lib/supabase/usuario'
import { createServerClient } from '@/lib/supabase/server'
import { CONTAS, type TipoConta } from '@/lib/extratoVinculo'
import {
  itensDasContas, itensDosPedidos, itensDosAjustes,
  type Ajuste, type Conta, type Item, type LinhaPedido, type SaldoInicial, type TipoFluxo,
} from '@/lib/fluxoCaixa'

// Saldo inicial, saldo informado do banco e ajustes. Sem policy de RLS: só o servidor lê e grava.
const TABELA = 'fluxo_saldo_lancamentos'
const PAGE = 1000
const EM_ABERTO = ['Autorizado', 'Aguardando Autorização', 'Aguardando Ajuste']

// Só owner e administrador sem módulo (o fluxo junta Pagamentos e Recebimentos)
async function sessaoAdmin() {
  const s = await getSession()
  if (!s || (s.hierarquia !== 'owner' && (s.hierarquia !== 'admin' || s.modulo))) return null
  return s
}
// Conciliação e saldo são do projeto inteiro: quem vê só alguns centros não recebe nem grava
const veTudo = (s: { hierarquia: string; restrito?: boolean }) => s.hierarquia === 'owner' || !s.restrito
const hojeBrasilia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })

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
      .select(`id, pedido_id, data_vencimento, data_pagamento, valor_pagar, valor_pagamento, extrato_lancamento_id, ${status}, ${benef}, ${pedido}(empresa, categoria, ${parte}, status, cancelado)`)
      .eq('projeto_id', projetoId).order('id').range(a, b)),
    todas((a, b) => db.from(pedido).select('id, status').eq('projeto_id', projetoId)
      .in('status', EM_ABERTO).not('cancelado', 'is', true).order('id').range(a, b)),
    todas((a, b) => db.from(fluxo).select(`pedido_id, mes, ano, valor_referente, empresa, categoria, ${parte}, ${benef}`)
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
    }
  })
  const statusDoPedido = new Map(pedidos.map(p => [p.id as number, p.status as string]))
  const doPedido: LinhaPedido[] = linhas.filter(l => statusDoPedido.has(l.pedido_id as number)).map(l => ({
    pedido_id: l.pedido_id as number,
    mes: Number(l.mes),
    ano: Number(l.ano),
    valor: Number(l.valor_referente),
    status: statusDoPedido.get(l.pedido_id as number)!,
    parte: (l[benef] ?? l[parte] ?? '') as string,
    empresa: (l.empresa ?? '') as string,
    categoria: (l.categoria ?? '') as string,
  }))

  const a = itensDasContas(tipo, lancadas, hoje)
  const comConta = new Set(lancadas.map(c => c.pedido_id).filter((x): x is number => x != null))
  const b = itensDosPedidos(tipo, doPedido, comConta, hoje)
  const vinculadas = contas.map(c => c.extrato_lancamento_id as number | null).filter((x): x is number => x != null)
  return { itens: [...a.itens, ...b.itens], semData: a.semData, antigos: b.antigos, vinculadas }
}

export async function GET() {
  const s = await sessaoAdmin()
  if (!s) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  const db = await clienteDoUsuario(s) // com RLS: projeto e centros do usuário
  const hoje = hojeBrasilia()
  const completo = veTudo(s)
  try {
    const [extratos, saldos] = await Promise.all([
      completo ? carregarExtratos(s.projetoId) : { periodos: [], linhas: [] },
      todas((a, b) => createServerClient().from(TABELA).select('tipo, data, valor, motivo, usuario, criado_em')
        .eq('projeto_id', s.projetoId).order('id').range(a, b)),
    ])
    const dataDaLinha = new Map(extratos.linhas.map(l => [l.id, l.data]))
    const [pagar, receber] = await Promise.all([
      carregar(db, s.projetoId, 'pagar', hoje, dataDaLinha),
      carregar(db, s.projetoId, 'receber', hoje, dataDaLinha),
    ])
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
    // ponytail: manda todos os itens e a tela filtra; agregar no banco se passar de dezenas de milhares de contas
    return NextResponse.json({
      hoje, itens, completo, ajustes,
      saldoInicial: inicial && !completo ? { valor: 0, data: inicial.data } : inicial,
      saldoBanco: completo ? ultimo('saldo_banco') : null,
      periodos: extratos.periodos,
      linhasSemConta: extratos.linhas.filter(l => !vinculadas.has(l.id)).sort((x, y) => x.data.localeCompare(y.data)),
      semData: pagar.semData + receber.semData,
      antigos: { saida: pagar.antigos, entrada: receber.antigos },
    })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

// Grava saldo do banco ou ajuste (o saldo inicial é configurado em Projetos e Acessos). Só inclui: nada é editado nem apagado (correção = novo registro).
export async function POST(req: NextRequest) {
  const s = await sessaoAdmin()
  if (!s || !veTudo(s)) return NextResponse.json({ error: 'Acesso restrito a administradores com todos os centros' }, { status: 403 })
  const { tipo, data, valor, motivo } = await req.json().catch(() => ({}))
  const erro = (m: string) => NextResponse.json({ error: m }, { status: 400 })
  if (!['saldo_banco', 'ajuste'].includes(tipo)) return erro('Tipo inválido')
  if (typeof valor !== 'number' || !Number.isFinite(valor) || !/^\d{4}-\d{2}-\d{2}$/.test(String(data)) || Number.isNaN(Date.parse(data))) {
    return erro('Informe o valor e a data')
  }
  const texto = String(motivo ?? '').trim()
  if (tipo === 'ajuste') {
    if (Math.round(valor * 100) === 0) return erro('O ajuste não pode ser zero')
    if (texto.length < 5) return erro('Descreva o motivo do ajuste (mínimo 5 letras)')
    if (data > hojeBrasilia()) return erro('O ajuste não pode ter data futura')
  }
  const banco = createServerClient()
  if (tipo === 'ajuste') {
    // sem saldo inicial a diferença não significa nada, e o ajuste não pode ser apagado
    const { data: inicial, error: e } = await banco.from(TABELA).select('data')
      .eq('projeto_id', s.projetoId).eq('tipo', 'saldo_inicial').order('id', { ascending: false }).limit(1).maybeSingle()
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    if (!inicial || (inicial.data as string) > data) return erro('Informe o saldo inicial, com data anterior à do ajuste, antes de ajustar')
  }
  const { error } = await banco.from(TABELA).insert({
    projeto_id: s.projetoId, tipo, data, valor: Math.round(valor * 100) / 100, motivo: tipo === 'ajuste' ? texto : null, usuario: s.username,
  })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
