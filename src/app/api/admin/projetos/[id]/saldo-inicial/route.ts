import { NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase/server'
import { sessaoGestor, podeGerenciarMembros, ehOwner, negado } from '@/lib/gestao-projetos'

// Configuração do Fluxo de Caixa de um projeto: saldo inicial e a data a partir da qual o fluxo aparece.
// Cada gravação é um registro novo (vale o último), então a data pode mudar e o histórico fica.
type Ctx = { params: Promise<{ id: string }> }
const TABELA = 'fluxo_saldo_lancamentos'

// owner ou administrador do projeto sem módulo e com todos os centros
async function autorizar({ params }: Ctx) {
  const g = await sessaoGestor()
  if ('erro' in g) return g
  const projetoId = Number((await params).id)
  const s = g.session
  if (!Number.isInteger(projetoId) || !podeGerenciarMembros(s, projetoId) || (!ehOwner(s) && s.restrito)) return { erro: negado() }
  return { session: s, projetoId }
}

export async function GET(_req: NextRequest, ctx: Ctx) {
  const a = await autorizar(ctx)
  if ('erro' in a) return a.erro
  const { data, error } = await supabaseServer.from(TABELA).select('valor, data, usuario, criado_em')
    .eq('projeto_id', a.projetoId).eq('tipo', 'saldo_inicial').order('id', { ascending: false }).limit(1).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ saldo: data })
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const a = await autorizar(ctx)
  if ('erro' in a) return a.erro
  const { valor, data } = await req.json().catch(() => ({}))
  if (typeof valor !== 'number' || !Number.isFinite(valor) || !/^\d{4}-\d{2}-\d{2}$/.test(String(data)) || Number.isNaN(Date.parse(data))) {
    return NextResponse.json({ error: 'Informe o valor e a data' }, { status: 400 })
  }
  const { error } = await supabaseServer.from(TABELA).insert({
    projeto_id: a.projetoId, tipo: 'saldo_inicial', data, valor: Math.round(valor * 100) / 100, usuario: a.session.username,
  })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
