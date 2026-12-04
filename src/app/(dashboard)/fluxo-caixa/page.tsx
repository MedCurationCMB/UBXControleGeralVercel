'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import Link from 'next/link'
import { type Ajuste, type Conta, type Item, type LinhaOrcamento, type LinhaPedido, type SaldoInicial } from '@/lib/fluxoCaixa'
import Conciliado, { type LinhaBanco } from './Conciliado'
import Lado from './Lado'
import Tudo from './Tudo'
import { brl, dataBr } from './formato'

interface Dados {
  hoje: string
  itens: Item[]
  saldoInicial: SaldoInicial | null
  semData: { qtd: number; valor: number }
  semPedido: Record<'pagar' | 'receber', boolean>
  antigos: { saida: number; entrada: number }
  completo: boolean
  orcamento: LinhaOrcamento[]
  orcamentoVendas: LinhaOrcamento[]
  saldoBanco: SaldoInicial | null
  ajustes: Ajuste[]
  periodos: { de: string; ate: string }[]
  linhasSemConta: LinhaBanco[]
  lados: Record<'pagar' | 'receber', { contas: Conta[]; linhas: LinhaPedido[] }>
}

const diaMes = (ano: number, mes: number, dia: number) => new Date(Date.UTC(ano, mes, dia)).toISOString().slice(0, 10)
const unicos = (v: string[]) => [...new Set(v.filter(Boolean))].sort((a, b) => a.localeCompare(b))

export default function FluxoCaixaPage() {
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState('')
  const [aba, setAba] = useState<'fluxo' | 'conciliado'>('fluxo')
  const [recorte, setRecorte] = useState<'tudo' | 'pagar' | 'receber'>('tudo')
  const [deC, setDeC] = useState('')
  const [ateC, setAteC] = useState('')
  const [porMes, setPorMes] = useState(false)
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [tipo, setTipo] = useState('')
  const [empresa, setEmpresa] = useState('')
  const [categoria, setCategoria] = useState('')

  const carregar = useCallback(async () => {
    setErro('')
    const r = await fetch('/api/fluxo-caixa')
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return setErro(d.error ?? 'Erro ao carregar o fluxo de caixa')
    setDados(d)
    // período padrão: da data do saldo inicial (ou do mês atual) até três meses à frente
    const [ano, mes] = (d.hoje as string).split('-').map(Number)
    const inicio: string | undefined = d.saldoInicial?.data
    setDe(v => v || (inicio ?? diaMes(ano, mes - 1, 1)))
    setAte(v => v || diaMes(ano, mes + 3, 0))
    // aba conciliada: da data do saldo inicial (sem ela, do primeiro extrato ou 3 meses atrás) até hoje
    setDeC(v => v || (inicio ?? d.periodos[0]?.de ?? diaMes(ano, mes - 4, 1)))
    setAteC(v => v || d.hoje)
  }, [])

  useEffect(() => { carregar() }, [carregar])

  // Grava saldo do banco ou ajuste; devolve a mensagem de erro, se houver
  const salvar = async (corpo: { tipo: string; data: string; valor: number; motivo?: string }) => {
    const r = await fetch('/api/fluxo-caixa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return (d.error ?? 'Erro ao salvar') as string
    await carregar()
    return null
  }

  // Aba conciliada: centro, categoria e tipo
  const filtrados = useMemo(() => (dados?.itens ?? []).filter(i =>
    !i.antigo && (!tipo || i.tipo === tipo) && (!empresa || i.empresa === empresa) && (!categoria || i.categoria === categoria)
  ), [dados, tipo, empresa, categoria])

  // Nada antes da data do saldo inicial aparece
  const inicio = dados?.saldoInicial?.data ?? ''
  const desde = de < inicio ? inicio : de
  const periodoOk = !!de && !!ate && desde <= ate && Date.parse(ate) - Date.parse(desde) <= 1100 * 864e5

  if (erro) return <p className="text-sm text-red-600">{erro}</p>
  if (!dados) return <p className="text-sm text-slate-400">Carregando...</p>
  const cadastros = [...dados.itens, ...dados.orcamento, ...dados.orcamentoVendas]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">Fluxo de Caixa</h1>
        <p className="page-subtitle">Saldo realizado e projetado, e onde está cada real do orçamento.</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {([['fluxo', 'Fluxo de Caixa'], ['conciliado', 'Fluxo Conciliado']] as const)
            .filter(([id]) => id !== 'conciliado' || dados.completo).map(([id, nome]) => (
              <button key={id} onClick={() => setAba(id)} className={aba === id ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>{nome}</button>
            ))}
        </div>
        {aba === 'fluxo' && (
          <div role="group" aria-label="Recorte" className="flex rounded-md border border-slate-300 overflow-hidden bg-white">
            {([['tudo', 'Tudo'], ['pagar', 'Pagamentos'], ['receber', 'Recebimentos']] as const).map(([id, nome]) => (
              <button key={id} aria-pressed={recorte === id} onClick={() => setRecorte(id)}
                className={`min-h-11 px-4 text-sm font-semibold border-l border-slate-300 first:border-l-0 ${recorte === id ? 'bg-primary-700 text-white' : 'text-slate-800'}`}>
                {nome}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="text-sm text-slate-600">
        {dados.saldoInicial
          ? `Fluxo a partir de ${dataBr(dados.saldoInicial.data)}${dados.completo ? `, com saldo inicial de ${brl(dados.saldoInicial.valor)}` : ''}.`
          : 'Saldo inicial não informado: o saldo começa em 0 no início do período.'}
        {dados.completo && <> <Link href="/projetos" className="text-primary-700 underline">Alterar em Projetos e Acessos</Link></>}
      </p>

      <div className="card p-5">
        <div className={`grid grid-cols-2 gap-3 ${aba === 'conciliado' ? 'md:grid-cols-5' : 'md:grid-cols-4'}`}>
          <label className="text-xs text-slate-500">De
            <input type="date" className="input mt-1" min={inicio || undefined} value={aba === 'fluxo' ? de : deC} onChange={e => (aba === 'fluxo' ? setDe : setDeC)(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Até
            <input type="date" className="input mt-1" value={aba === 'fluxo' ? ate : ateC} onChange={e => (aba === 'fluxo' ? setAte : setAteC)(e.target.value)} />
          </label>
          {aba === 'conciliado' && (
            <label className="text-xs text-slate-500">Tipo
              <select className="input mt-1" value={tipo} onChange={e => setTipo(e.target.value)}>
                <option value="">Entradas e saídas</option>
                <option value="entrada">Só entradas</option>
                <option value="saida">Só saídas</option>
              </select>
            </label>
          )}
          <label className="text-xs text-slate-500">Centro de resultado
            <select className="input mt-1" value={empresa} onChange={e => { setEmpresa(e.target.value); setCategoria('') }}>
              <option value="">Todos</option>
              {unicos(cadastros.map(i => i.empresa)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-500">Categoria
            <select className="input mt-1" value={categoria} onChange={e => setCategoria(e.target.value)}>
              <option value="">Todas</option>
              {unicos(cadastros.filter(i => !empresa || i.empresa === empresa).map(i => i.categoria)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
        </div>
        {aba === 'conciliado' && (
          <div className="flex gap-1 mt-3">
            {[false, true].map(m => (
              <button key={String(m)} onClick={() => setPorMes(m)} className={porMes === m ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
                {m ? 'Por mês' : 'Por dia'}
              </button>
            ))}
          </div>
        )}
      </div>

      {aba === 'conciliado' ? (
        <Conciliado
          hoje={dados.hoje} itens={dados.itens} filtrados={filtrados} linhasSemConta={dados.linhasSemConta}
          periodos={dados.periodos} saldoInicial={dados.saldoInicial} saldoBanco={dados.saldoBanco} ajustes={dados.ajustes}
          de={deC < inicio ? inicio : deC} ate={ateC} porMes={porMes} salvar={salvar}
        />
      ) : !periodoOk ? (
        <p className="text-sm text-slate-400">Escolha um período válido (até 3 anos).</p>
      ) : recorte === 'tudo' ? (
        <Tudo dados={dados} de={desde} ate={ate} empresa={empresa} categoria={categoria} verDetalhe={setRecorte} abrirConciliacao={() => setAba('conciliado')} />
      ) : (
        <Lado key={recorte} lado={recorte} aoMudar={carregar} semPedido={dados.semPedido[recorte]} hoje={dados.hoje} contas={dados.lados[recorte].contas} linhas={dados.lados[recorte].linhas}
          orcamento={recorte === 'pagar' ? dados.orcamento : dados.orcamentoVendas} de={desde} ate={ate} empresa={empresa} categoria={categoria} />
      )}
    </div>
  )
}
