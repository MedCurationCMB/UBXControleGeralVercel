'use client'

import { useState, useEffect, useCallback } from 'react'

interface Saldo { valor: number; data: string; usuario: string; criado_em: string }

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

// Configuração do Fluxo de Caixa do projeto selecionado. Some para quem não pode configurar.
export default function SaldoInicial({ projetoId, nome }: { projetoId: number; nome: string }) {
  const [saldo, setSaldo] = useState<Saldo | null>(null)
  const [permitido, setPermitido] = useState(false)
  const [valor, setValor] = useState('')
  const [data, setData] = useState('')
  const [aviso, setAviso] = useState('')
  const [salvando, setSalvando] = useState(false)
  const url = `/api/admin/projetos/${projetoId}/saldo-inicial`

  const carregar = useCallback(async () => {
    const r = await fetch(url)
    setPermitido(r.status !== 403)
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return setAviso(d.error ?? 'Erro ao carregar o saldo inicial')
    setSaldo(d.saldo)
    setValor(d.saldo ? String(d.saldo.valor) : '')
    setData(d.saldo?.data ?? '')
  }, [url])

  useEffect(() => { setPermitido(false); setSaldo(null); setValor(''); setData(''); setAviso(''); carregar() }, [carregar])

  const salvar = async () => {
    setSalvando(true)
    setAviso('')
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valor: valor === '' ? 0 : Number(valor), data }) })
    const d = await r.json().catch(() => ({}))
    if (r.ok) await carregar()
    setSalvando(false)
    setAviso(r.ok ? 'Saldo inicial salvo.' : d.error ?? 'Erro ao salvar')
  }

  if (!permitido) return null
  return (
    <div className="card">
      <h2 className="text-sm font-semibold text-slate-700 mb-3">Fluxo de Caixa — {nome}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-500">Saldo inicial (R$)
          <input type="number" step="0.01" className="input mt-1 w-44" placeholder="0,00" value={valor} onChange={e => setValor(e.target.value)} />
        </label>
        <label className="text-xs text-slate-500">A partir de (início do dia)
          <input type="date" className="input mt-1 w-44" value={data} onChange={e => setData(e.target.value)} />
        </label>
        <button onClick={salvar} disabled={salvando || !data} className="btn-primary text-sm">Salvar</button>
      </div>
      <p className="text-xs text-slate-500 mt-2">
        {saldo
          ? `Em uso: ${brl(Number(saldo.valor))} a partir de ${dataBr(saldo.data)}, informado por ${saldo.usuario} em ${new Date(saldo.criado_em).toLocaleDateString('pt-BR')}.`
          : 'Ainda não informado.'}
        {' '}O Fluxo de Caixa mostra os lançamentos a partir dessa data. Pode ser alterado depois.
      </p>
      {aviso && <p className="text-sm text-slate-600 mt-2">{aviso}</p>}
    </div>
  )
}
