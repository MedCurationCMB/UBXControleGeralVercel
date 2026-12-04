import { createServerClient } from '@/lib/supabase/server'
import { clienteDoUsuario } from '@/lib/supabase/usuario'
import { TAB_PEDIDO, type ModuloPedido } from '@/lib/ajuste'
import type { SessionPayload } from '@/types/database'

// Status do pedido (finalizar, reabrir, desautorizar), usado pela rota da tela e pelo MCP.
// As regras ficam no banco (docs/sql/2026-12-04-status-pedido.sql); aqui só o perfil e o acesso ao pedido.
export const ACOES = { finalizar: 'pedido_finalizar', reabrir: 'pedido_reabrir', desautorizar: 'pedido_desautorizar' } as const
export type AcaoStatus = keyof typeof ACOES

// Administrador do módulo (ou dos dois) e owner
export const podeMudarStatus = (s: SessionPayload, modulo: ModuloPedido) =>
  s.hierarquia === 'owner' || (s.hierarquia === 'admin' && (!s.modulo || s.modulo === modulo))

// O pedido precisa ser do projeto e dos centros que o usuário vê (RLS)
async function visiveis(s: SessionPayload, modulo: ModuloPedido, ids: number[]) {
  const db = await clienteDoUsuario(s)
  const { data, error } = await db.from(TAB_PEDIDO[modulo].pedido).select('id').eq('projeto_id', s.projetoId).in('id', ids)
  if (error) throw new Error(error.message)
  return new Set((data ?? []).map(p => p.id as number))
}

export interface ResultadoStatus { id: number; erro?: string }

// Um por um: o que falhar não impede os outros, e a mensagem do banco volta junto.
export async function mudarStatus(s: SessionPayload, modulo: ModuloPedido, ids: number[], acao: AcaoStatus, motivo: string): Promise<ResultadoStatus[]> {
  const pode = await visiveis(s, modulo, ids)
  const banco = createServerClient()
  const out: ResultadoStatus[] = []
  for (const id of ids) {
    if (!pode.has(id)) { out.push({ id, erro: 'Pedido não encontrado' }); continue }
    const { error } = await banco.rpc(ACOES[acao], { p_modulo: modulo, p_pedido: id, p_usuario: s.username, p_motivo: motivo })
    out.push(error ? { id, erro: error.message } : { id })
  }
  return out
}

export async function situacaoDoPedido(s: SessionPayload, modulo: ModuloPedido, id: number) {
  const db = await clienteDoUsuario(s)
  const { data: p, error } = await db.from(TAB_PEDIDO[modulo].pedido).select('status, cancelado, finalizado_em, finalizado_por')
    .eq('projeto_id', s.projetoId).eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!p) return null
  const { data: historico, error: e2 } = await createServerClient().from('pedido_status_historico')
    .select('de, para, usuario, motivo, criado_em').eq('projeto_id', s.projetoId).eq('modulo', modulo).eq('pedido_id', id).order('id', { ascending: false })
  if (e2) throw new Error(e2.message)
  return {
    status: p.status as string, cancelado: p.cancelado === true, finalizadoEm: p.finalizado_em as string | null,
    finalizadoPor: p.finalizado_por as string | null, historico: historico ?? [], pode: podeMudarStatus(s, modulo),
  }
}
