import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { clienteDoUsuario } from '@/lib/supabase/usuario'
import { CONTAS, type TipoConta } from '@/lib/extratoVinculo'
import { itensDasContas, itensDosPedidos, type Conta, type Item, type LinhaPedido, type SaldoInicial, type TipoFluxo } from '@/lib/fluxoCaixa'

const CHAVE_SALDO = 'fluxo_saldo_inicial' // tabela config, por projeto: {"valor":0,"data":"AAAA-MM-DD"}
const PAGE = 1000
const EM_ABERTO = ['Autorizado', 'Aguardando Autorização', 'Aguardando Ajuste']

// Só owner e administrador sem módulo (o fluxo junta Pagamentos e Recebimentos)
async function sessaoAdmin() {
  const s = await getSession()
  if (!s || (s.hierarquia !== 'owner' && (s.hierarquia !== 'admin' || s.modulo))) return null
  return s
}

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

async function carregar(db: Awaited<ReturnType<typeof clienteDoUsuario>>, projetoId: number, lado: TipoConta, hoje: string) {
  const { tabela, pedido, fluxo, parte, benef, status } = CONTAS[lado]
  const tipo: TipoFluxo = lado === 'pagar' ? 'saida' : 'entrada'

  const [contas, pedidos, linhas] = await Promise.all([
    todas((a, b) => db.from(tabela)
      .select(`id, pedido_id, data_vencimento, data_pagamento, valor_pagar, valor_pagamento, ${status}, ${benef}, ${pedido}(empresa, categoria, ${parte}, status, cancelado)`)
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
  return { itens: [...a.itens, ...b.itens], semData: a.semData, antigos: b.antigos }
}

export async function GET() {
  const s = await sessaoAdmin()
  if (!s) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  const db = await clienteDoUsuario(s) // com RLS: projeto e centros do usuário
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  try {
    const [pagar, receber, config] = await Promise.all([
      carregar(db, s.projetoId, 'pagar', hoje),
      carregar(db, s.projetoId, 'receber', hoje),
      db.from('config').select('valor').eq('projeto_id', s.projetoId).eq('chave', CHAVE_SALDO).maybeSingle(),
    ])
    let saldoInicial: SaldoInicial | null = null
    try { saldoInicial = config.data?.valor ? JSON.parse(config.data.valor as string) : null } catch {}
    const itens: Item[] = [...pagar.itens, ...receber.itens].sort((x, y) => x.data.localeCompare(y.data))
    // ponytail: manda todos os itens e a tela filtra; agregar no banco se passar de dezenas de milhares de contas
    return NextResponse.json({
      hoje, itens, saldoInicial,
      semData: pagar.semData + receber.semData,
      antigos: { saida: pagar.antigos, entrada: receber.antigos },
    })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  const s = await sessaoAdmin()
  if (!s) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  const { valor, data } = await req.json().catch(() => ({}))
  if (typeof valor !== 'number' || !Number.isFinite(valor) || !/^\d{4}-\d{2}-\d{2}$/.test(String(data)) || Number.isNaN(Date.parse(data))) {
    return NextResponse.json({ error: 'Informe o valor e a data do saldo inicial' }, { status: 400 })
  }
  const db = await clienteDoUsuario(s)
  const { error } = await db.from('config')
    .upsert({ projeto_id: s.projetoId, chave: CHAVE_SALDO, valor: JSON.stringify({ valor, data }) }, { onConflict: 'projeto_id,chave' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
