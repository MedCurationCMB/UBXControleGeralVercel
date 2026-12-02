import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { carregarCompras, podeFluxo } from '@/lib/fluxoCaixaDados'

export async function GET() {
  const s = await getSession()
  if (!s || !podeFluxo(s)) return NextResponse.json({ error: 'Acesso restrito a administradores' }, { status: 403 })
  try {
    return NextResponse.json(await carregarCompras(s))
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
