'use client'

import { useState, useEffect, useCallback } from 'react'

type Acao = 'finalizar' | 'reabrir' | 'desautorizar'
interface Situacao {
  status: string; cancelado: boolean; finalizadoEm: string | null; finalizadoPor: string | null; pode: boolean
  historico: { de: string; para: string; usuario: string; motivo: string; criado_em: string }[]
}

const ROTULO: Record<Acao, string> = { finalizar: 'Finalizar', reabrir: 'Reabrir', desautorizar: 'Desautorizar' }
const EXPLICA: Record<Acao, string> = {
  finalizar: 'O que ainda não foi lançado deixa de ser esperado e sai do orçamento. O valor do pedido não muda.',
  reabrir: 'O pedido volta a Autorizado e a sobra volta a ser "a lançar".',
  desautorizar: 'O pedido volta para Aguardando Autorização e as contas em aberto são EXCLUÍDAS. Não é possível se houver conta paga ou enviada ao banco.',
}
const quando = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

// Status do pedido no detalhe: Finalizado, ações do administrador (com motivo) e histórico
export default function StatusPedido({ modulo, pedidoId, aoMudar }: { modulo: 'pagamentos' | 'recebimentos'; pedidoId: number; aoMudar: () => void }) {
  const [s, setS] = useState<Situacao | null>(null)
  const [acao, setAcao] = useState<Acao | null>(null)
  const [motivo, setMotivo] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  const carregar = useCallback(async () => {
    const r = await fetch(`/api/pedidos-status?modulo=${modulo}&id=${pedidoId}`)
    if (r.ok) setS(await r.json())
  }, [modulo, pedidoId])
  useEffect(() => { carregar() }, [carregar])

  const confirmar = async () => {
    if (!acao) return
    setSalvando(true)
    setErro('')
    const r = await fetch('/api/pedidos-status', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modulo, ids: [pedidoId], acao, motivo }),
    })
    const d = await r.json().catch(() => ({}))
    setSalvando(false)
    const falha = d.error ?? d.resultados?.[0]?.erro
    if (!r.ok || falha) return setErro(falha ?? 'Erro ao alterar o status')
    setAcao(null)
    setMotivo('')
    await carregar()
    aoMudar()
  }

  if (!s || s.cancelado || (s.status !== 'Autorizado' && !s.historico.length)) return null
  const acoes: Acao[] = !s.pode || s.status !== 'Autorizado' ? [] : s.finalizadoEm ? ['reabrir'] : ['finalizar', 'desautorizar']

  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-700">
          Situação do pedido: {s.finalizadoEm ? 'Finalizado' : s.status}
          {s.finalizadoEm && <span className="ml-2 font-normal text-slate-500">em {quando(s.finalizadoEm)} {s.finalizadoPor === 'sistema' ? '(automático)' : `por ${s.finalizadoPor}`}</span>}
        </h2>
        <div className="flex flex-wrap gap-2">
          {acoes.map(a => (
            <button key={a} className={acao === a ? 'btn-primary text-sm' : 'btn-secondary text-sm'} onClick={() => { setAcao(acao === a ? null : a); setErro('') }}>{ROTULO[a]}</button>
          ))}
        </div>
      </div>
      {s.finalizadoEm && <p className="text-sm text-slate-500">Pedido finalizado não aceita conta nova até ser reaberto.</p>}
      {acao && (
        <div className="space-y-2">
          <p className="text-sm text-slate-700">{EXPLICA[acao]}</p>
          <div className="flex flex-wrap gap-2">
            <input className="input flex-1 min-w-60" placeholder="Motivo (obrigatório)" value={motivo} onChange={e => setMotivo(e.target.value)} />
            <button className="btn-primary text-sm" disabled={salvando || motivo.trim().length < 5} onClick={confirmar}>
              {salvando ? 'Salvando...' : `Confirmar ${ROTULO[acao].toLowerCase()}`}
            </button>
          </div>
        </div>
      )}
      {erro && <p className="text-sm text-red-600">{erro}</p>}
      {s.historico.length > 0 && (
        <ul className="text-xs text-slate-500 space-y-1">
          {s.historico.map((h, n) => <li key={n}>{quando(h.criado_em)} · {h.de} → {h.para} · {h.usuario} · {h.motivo}</li>)}
        </ul>
      )}
    </div>
  )
}
