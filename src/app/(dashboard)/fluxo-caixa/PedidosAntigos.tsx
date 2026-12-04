'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { LinhaPedido, pedidosAntigos } from '@/lib/fluxoCaixa'
import { brl } from './formato'

type Antigo = ReturnType<typeof pedidosAntigos>[number]
type Filtro = 'todos' | 'sugeridos' | 'semConta' | 'finalizados'

// Sugerido finalizar: tem conta, todas pagas, e ainda há saldo a lançar. Sem nenhuma conta não é sugerido.
const sugerido = (p: Antigo) => p.valor > 0 && p.pago > 0 && p.aberto === 0
const semConta = (p: Antigo) => p.pago === 0 && p.aberto === 0
const mesBr = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`

export default function PedidosAntigos({ lado, antigos, linhas, aoMudar }: {
  lado: 'pagar' | 'receber'; antigos: Antigo[]; linhas: LinhaPedido[]; aoMudar: () => void
}) {
  const modulo = lado === 'pagar' ? 'pagamentos' : 'recebimentos'
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [marcados, setMarcados] = useState<number[]>([])
  const [motivo, setMotivo] = useState('')
  const [aviso, setAviso] = useState('')
  const [salvando, setSalvando] = useState(false)

  // finalizados com sobra (os pagos por inteiro não têm o que reabrir), um por pedido, a partir das parcelas
  const finalizados = [...linhas.filter(l => l.semLancar).reduce((m, l) => {
    const p = m.get(l.pedido_id) ?? { pedido_id: l.pedido_id, mes: `${l.ano}-${String(l.mes).padStart(2, '0')}`, parte: l.parte, empresa: l.empresa, valor: 0, aberto: 0, pago: 0 }
    p.valor += l.semLancar ?? 0
    return m.set(l.pedido_id, p)
  }, new Map<number, Antigo>()).values()].sort((a, b) => b.valor - a.valor)

  const lista = filtro === 'finalizados' ? finalizados
    : antigos.filter(p => filtro === 'todos' || (filtro === 'sugeridos' ? sugerido(p) : semConta(p)))
  const reabrindo = filtro === 'finalizados'
  const escolhidos = marcados.filter(id => lista.some(p => p.pedido_id === id))
  const todosMarcados = lista.length > 0 && escolhidos.length === Math.min(lista.length, 500)

  const aplicar = async () => {
    const acao = reabrindo ? 'reabrir' : 'finalizar'
    if (!window.confirm(`${reabrindo ? 'Reabrir' : 'Finalizar'} ${escolhidos.length} pedido(s)?`)) return
    setSalvando(true)
    setAviso('')
    // em lotes: cada pedido recalcula o orçamento, e um pedido só com centenas passaria do tempo do servidor
    const resultados: { id: number; erro?: string }[] = []
    let erro = ''
    for (let i = 0; i < escolhidos.length && !erro; i += 25) {
      const r = await fetch('/api/pedidos-status', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modulo, ids: escolhidos.slice(i, i + 25), acao, motivo }),
      }).catch(() => null)
      const d = await r?.json().catch(() => ({})) ?? {}
      if (r?.ok) resultados.push(...d.resultados)
      else erro = d.error ?? 'Erro ao alterar'
      setAviso(`${resultados.length} de ${escolhidos.length} processado(s)...`)
    }
    setSalvando(false)
    const falhas = resultados.filter(x => x.erro)
    setAviso(`${resultados.length - falhas.length} feito(s).${falhas.length ? ` ${falhas.length} recusado(s): ${falhas.slice(0, 3).map(f => `#${f.id} ${f.erro}`).join('; ')}` : ''}${erro ? ` Interrompido: ${erro}` : ''}`)
    setMarcados([])
    setMotivo('')
    aoMudar()
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className="input w-auto" value={filtro} onChange={e => { setFiltro(e.target.value as Filtro); setMarcados([]); setAviso('') }}>
          <option value="todos">Todos com saldo ({antigos.length})</option>
          <option value="sugeridos">Sugerido finalizar ({antigos.filter(sugerido).length})</option>
          <option value="semConta">Sem nenhuma conta ({antigos.filter(semConta).length})</option>
          <option value="finalizados">Finalizados com sobra ({finalizados.length})</option>
        </select>
        <input className="input flex-1 min-w-52" placeholder="Motivo (obrigatório)" value={motivo} onChange={e => setMotivo(e.target.value)} />
        <button className="btn-primary text-sm" disabled={salvando || !escolhidos.length || motivo.trim().length < 5} onClick={aplicar}>
          {salvando ? 'Aplicando...' : `${reabrindo ? 'Reabrir' : 'Finalizar'} ${escolhidos.length || ''}`}
        </button>
      </div>
      {aviso && <p className="text-sm text-slate-700">{aviso}</p>}
      <div className="overflow-auto max-h-96">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-slate-500 border-b border-slate-100">
              <th className="table-cell w-8">
                <input type="checkbox" aria-label="Marcar todos" checked={todosMarcados} onChange={e => setMarcados(e.target.checked ? lista.slice(0, 500).map(p => p.pedido_id) : [])} />
              </th>
              {['Pedido', 'Mês', lado === 'pagar' ? 'Fornecedor' : 'Cliente', 'Centro de resultado'].map(c => <th key={c} className="table-cell font-medium">{c}</th>)}
              <th className="table-cell font-medium text-right">{reabrindo ? 'Finalizado sem lançar' : 'Falta lançar'}</th>
              {!reabrindo && <th className="table-cell font-medium text-right">Lançado em aberto</th>}
            </tr>
          </thead>
          <tbody>
            {lista.length === 0 && <tr><td colSpan={7} className="table-cell text-center text-slate-400 py-6">Nenhum pedido.</td></tr>}
            {lista.map(p => (
              <tr key={p.pedido_id} className="table-row">
                <td className="table-cell">
                  <input type="checkbox" aria-label={`Marcar pedido ${p.pedido_id}`} checked={marcados.includes(p.pedido_id)}
                    onChange={e => setMarcados(m => (e.target.checked ? [...m, p.pedido_id] : m.filter(x => x !== p.pedido_id)))} />
                </td>
                <td className="table-cell whitespace-nowrap">
                  <Link className="text-primary-700 underline" href={`/${modulo}/acompanhar/${p.pedido_id}`}>#{p.pedido_id}</Link>
                  {!reabrindo && sugerido(p) && <span className="ml-1.5 text-xs border border-slate-400 rounded px-1">sugerido finalizar</span>}
                </td>
                <td className="table-cell">{mesBr(p.mes)}</td>
                <td className="table-cell">{p.parte}</td>
                <td className="table-cell">{p.empresa}</td>
                <td className="table-cell text-right whitespace-nowrap">{brl(p.valor)}</td>
                {!reabrindo && <td className="table-cell text-right whitespace-nowrap">{brl(p.aberto)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
