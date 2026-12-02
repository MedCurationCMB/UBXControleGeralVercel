import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { carregarFluxo, gravarSaldo, podeFluxo, veTudo } from '@/lib/fluxoCaixaDados'

export async function GET() {
  const s = await getSession()
  if (!s || !podeFluxo(s)) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  try {
    return NextResponse.json(await carregarFluxo(s))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

// Grava saldo do banco ou ajuste (o saldo inicial é configurado em Projetos e Acessos).
export async function POST(req: NextRequest) {
  const s = await getSession()
  if (!s || !podeFluxo(s) || !veTudo(s)) return NextResponse.json({ error: 'Acesso restrito a administradores com todos os centros' }, { status: 403 })
  const corpo = await req.json().catch(() => ({}))
  if (corpo.tipo === 'saldo_inicial') return NextResponse.json({ error: 'Tipo inválido' }, { status: 400 })
  const e = await gravarSaldo(s.projetoId, s.username, corpo)
  return e ? NextResponse.json({ error: e.erro }, { status: e.status }) : NextResponse.json({ ok: true })
}
