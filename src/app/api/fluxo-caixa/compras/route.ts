import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { carregarVisao, podeFluxo } from '@/lib/fluxoCaixaDados'

// ?lado=vendas devolve a mesma visão para os recebimentos
export async function GET(req: NextRequest) {
  const s = await getSession()
  if (!s || !podeFluxo(s)) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  try {
    return NextResponse.json(await carregarVisao(s, req.nextUrl.searchParams.get('lado') === 'vendas' ? 'receber' : 'pagar'))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
