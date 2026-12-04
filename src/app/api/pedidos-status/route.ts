import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth'
import { ACOES, mudarStatus, podeMudarStatus, situacaoDoPedido, type AcaoStatus } from '@/lib/pedidoStatus'
import { veModulo } from '@/lib/modulos'

const modulos = ['pagamentos', 'recebimentos'] as const
const lerModulo = (v: unknown) => modulos.find(m => m === v)

// GET ?modulo=&id= : situação e histórico do pedido
export async function GET(req: NextRequest) {
  const s = await getSession()
  if (!s) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  const modulo = lerModulo(req.nextUrl.searchParams.get('modulo'))
  const id = Number(req.nextUrl.searchParams.get('id'))
  if (!modulo || !Number.isInteger(id) || !veModulo(s.modulo ?? null, modulo)) return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })
  try {
    const r = await situacaoDoPedido(s, modulo, id)
    return r ? NextResponse.json(r) : NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

// POST {modulo, ids, acao, motivo} : finalizar, reabrir ou desautorizar (até 500 de uma vez)
export async function POST(req: NextRequest) {
  const s = await getSession()
  if (!s) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  const corpo = await req.json().catch(() => ({}))
  const modulo = lerModulo(corpo.modulo)
  const ids: unknown[] = Array.isArray(corpo.ids) ? corpo.ids : []
  const motivo = String(corpo.motivo ?? '').trim()
  if (!modulo || !(corpo.acao in ACOES) || !ids.length || ids.length > 500 || !ids.every(Number.isInteger)) {
    return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })
  }
  if (!podeMudarStatus(s, modulo)) return NextResponse.json({ error: 'Só o administrador pode alterar o status' }, { status: 403 })
  if (motivo.length < 5) return NextResponse.json({ error: 'Informe o motivo (mínimo 5 letras)' }, { status: 400 })
  try {
    return NextResponse.json({ resultados: await mudarStatus(s, modulo, ids as number[], corpo.acao as AcaoStatus, motivo) })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
