'use client'

import { useState, useEffect, useMemo } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts'
import {
  SERIES_COMPRAS, aLancar, lancadoPorPedido, pedidosDeCompra, visaoCompras,
  type Conta, type LinhaOrcamento, type LinhaPedido, type SerieCompras,
} from '@/lib/fluxoCaixa'
import { brl, curto, dataBr } from './formato'

interface Dados { hoje: string; inicio: string | null; contas: Conta[]; linhas: LinhaPedido[]; orcamento: LinhaOrcamento[] }
type Chave = SerieCompras | 'pedido'

// A escadinha: nivel é o recuo na tabela. Cor fixa por linha; tracejado = parte que ainda não tem pedido/aprovação.
const LINHAS: { chave: Chave; nome: string; nivel: number; cor: string; traco?: string; largura?: number }[] = [
  { chave: 'orcado', nome: 'Orçado', nivel: 0, cor: '#4B5568' },
  { chave: 'saldoOrcamento', nome: 'Saldo do orçamento', nivel: 1, cor: '#8793A6', traco: '6 4' },
  { chave: 'pedido', nome: 'Pedido (total)', nivel: 1, cor: '#2a78d6' },
  { chave: 'naoAprovado', nome: 'Não aprovado', nivel: 2, cor: '#2a78d6', traco: '6 4' },
  { chave: 'aprovado', nome: 'Aprovado', nivel: 2, cor: '#2a78d6', traco: '2 3' },
  { chave: 'aLancar', nome: 'A lançar', nivel: 3, cor: '#eda100' },
  { chave: 'lancado', nome: 'Lançado', nivel: 3, cor: '#008300' },
  { chave: 'aPagarLancado', nome: 'A pagar lançado', nivel: 4, cor: '#e87ba4' },
  { chave: 'pago', nome: 'Pago', nivel: 4, cor: '#4a3aa7' },
  { chave: 'aPagarTotal', nome: 'A pagar total', nivel: 0, cor: '#1A2338', largura: 3 },
]
const ordem = (dataKey: unknown) => LINHAS.findIndex(l => l.chave === dataKey)
const POR_PAGINA = 100
const mesBr = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`
const somarMeses = (m: string, n: number) => {
  const [a, mes] = m.split('-').map(Number)
  return new Date(Date.UTC(a, mes - 1 + n, 1)).toISOString().slice(0, 7)
}
const unicos = (v: string[]) => [...new Set(v.filter(Boolean))].sort((a, b) => a.localeCompare(b))

// Mesma visão para os dois lados: Compras (pagamentos) e Vendas (recebimentos), só mudam os nomes
export default function Compras({ vendas = false }: { vendas?: boolean }) {
  const t = vendas
    ? { titulo: 'Vendas', aberto: 'A receber lançado', feito: 'Recebido', total: 'A receber total', parte: 'Cliente', filtro: 'Com algo a receber', data: 'do recebimento' }
    : { titulo: 'Compras', aberto: 'A pagar lançado', feito: 'Pago', total: 'A pagar total', parte: 'Fornecedor', filtro: 'Com algo a pagar', data: 'do pagamento' }
  const nomes: Partial<Record<Chave, string>> = { aPagarLancado: t.aberto, pago: t.feito, aPagarTotal: t.total }
  const series = LINHAS.map(l => ({ ...l, nome: nomes[l.chave] ?? l.nome }))
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState('')
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [empresa, setEmpresa] = useState('')
  const [categoria, setCategoria] = useState('')
  const [acumulado, setAcumulado] = useState(false)
  const [visiveis, setVisiveis] = useState<Chave[]>(['orcado', 'pedido', 'lancado', 'pago', 'aPagarTotal'])
  const [filtro, setFiltro] = useState<'pagar' | 'naoAprovado' | 'periodo'>('pagar')
  const [busca, setBusca] = useState('')
  const [pagina, setPagina] = useState(0)

  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/fluxo-caixa/compras${vendas ? '?lado=vendas' : ''}`)
      const d = await r.json().catch(() => ({}))
      if (!r.ok) return setErro(d.error ?? 'Erro ao carregar')
      setDados(d)
      const atual = (d.hoje as string).slice(0, 7)
      setDe((d.inicio ?? d.hoje).slice(0, 7))
      setAte(somarMeses(atual, 3))
    })()
  }, [vendas])
  useEffect(() => { setPagina(0) }, [empresa, categoria, filtro, busca, de, ate])

  const inicio = dados?.inicio?.slice(0, 7) ?? ''
  const desde = de < inicio ? inicio : de
  const periodoOk = !!de && !!ate && desde <= ate

  const recorte = useMemo(() => {
    const passa = (x: { empresa: string; categoria: string }) => (!empresa || x.empresa === empresa) && (!categoria || x.categoria === categoria)
    const linhas = (dados?.linhas ?? []).filter(passa)
    const ids = new Set(linhas.map(l => l.pedido_id))
    // com filtro, a conta acompanha o centro/categoria dela ou o do pedido filtrado
    const contas = (dados?.contas ?? []).filter(c => passa(c) || (c.pedido_id != null && ids.has(c.pedido_id)))
    return { contas, linhas, orcamento: (dados?.orcamento ?? []).filter(passa) }
  }, [dados, empresa, categoria])

  const meses = useMemo(() => {
    if (!dados || !periodoOk) return []
    const base = visaoCompras(recorte.contas, recorte.linhas, recorte.orcamento, dados.hoje, desde, ate)
      .map(m => ({ ...m, pedido: Math.round((m.aprovado + m.naoAprovado) * 100) / 100 }))
    if (!acumulado) return base
    const total: Partial<Record<Chave, number>> = {}
    return base.map(m => {
      const linha = { ...m }
      for (const s of [...SERIES_COMPRAS, 'pedido'] as Chave[]) linha[s] = total[s] = Math.round(((total[s] ?? 0) + m[s]) * 100) / 100
      return linha
    })
  }, [dados, recorte, periodoOk, desde, ate, acumulado])

  const pedidos = useMemo(() => {
    const termo = busca.trim().toLowerCase()
    return pedidosDeCompra(recorte.contas, recorte.linhas).filter(p =>
      (filtro === 'pagar' ? p.aPagarTotal > 0 : filtro === 'naoAprovado' ? !p.aprovado : p.meses.some(m => m >= desde && m <= ate)) &&
      (!termo || `${p.parte} ${p.pedido_id}`.toLowerCase().includes(termo)))
  }, [recorte, filtro, busca, desde, ate])

  if (erro) return <p className="text-sm text-red-600">{erro}</p>
  if (!dados) return <p className="text-sm text-slate-400">Carregando...</p>

  const atual = dados.hoje.slice(0, 7)
  const antigos = aLancar(recorte.linhas, lancadoPorPedido(recorte.contas))
    .filter(l => l.status === 'Autorizado' && `${l.ano}-${String(l.mes).padStart(2, '0')}` < atual)
    .reduce((s, l) => s + l.valor, 0)
  const paginas = Math.max(1, Math.ceil(pedidos.length / POR_PAGINA))
  const soma = (k: 'valor' | 'aLancar' | 'aPagarLancado' | 'aPagarTotal') => pedidos.reduce((s, p) => s + p[k], 0)

  return (
    <div className="space-y-5">
      <div className="card p-5">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <label className="text-xs text-slate-500">De (mês)
            <input type="month" className="input mt-1" min={inicio || undefined} value={de} onChange={e => setDe(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Até (mês)
            <input type="month" className="input mt-1" value={ate} onChange={e => setAte(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Centro de resultado
            <select className="input mt-1" value={empresa} onChange={e => { setEmpresa(e.target.value); setCategoria('') }}>
              <option value="">Todos</option>
              {unicos([...dados.linhas, ...dados.orcamento].map(i => i.empresa)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-500">Categoria
            <select className="input mt-1" value={categoria} onChange={e => setCategoria(e.target.value)}>
              <option value="">Todas</option>
              {unicos([...dados.linhas, ...dados.orcamento].filter(i => !empresa || i.empresa === empresa).map(i => i.categoria)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className="card p-5">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <p className="text-sm font-medium text-slate-700">{t.titulo} por mês{acumulado ? ' (acumulado)' : ''}</p>
          <div className="flex gap-1">
            {[false, true].map(a => (
              <button key={String(a)} onClick={() => setAcumulado(a)} className={acumulado === a ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
                {a ? 'Acumulado' : 'Do mês'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3">
          {series.map(l => (
            <label key={l.chave} className="flex items-center gap-1.5 text-xs text-slate-700">
              <input type="checkbox" checked={visiveis.includes(l.chave)}
                onChange={e => setVisiveis(v => (e.target.checked ? [...v, l.chave] : v.filter(x => x !== l.chave)))} />
              {l.nome}
            </label>
          ))}
        </div>
        {!periodoOk ? (
          <p className="text-sm text-slate-400">Escolha um período válido.</p>
        ) : (
          <div style={{ width: '100%', height: 320 }}>
            <ResponsiveContainer>
              <LineChart data={meses} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="#e5e7eb" />
                <XAxis dataKey="mes" tickFormatter={mesBr} tick={{ fontSize: 12 }} />
                <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={70} />
                <Tooltip itemSorter={i => ordem(i.dataKey)} labelFormatter={m => mesBr(String(m))} formatter={v => brl(Number(v))} />
                <Legend itemSorter={i => ordem(i.dataKey)} />
                {series.filter(l => visiveis.includes(l.chave)).map(l => (
                  <Line key={l.chave} dataKey={l.chave} name={l.nome} stroke={l.cor} strokeDasharray={l.traco} strokeWidth={l.largura ?? 2} dot isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}

        {periodoOk && (
          <div className="overflow-x-auto mt-4">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-100">
                  <th className="table-cell font-medium">Escadinha</th>
                  {meses.map(m => <th key={m.mes} className="table-cell font-medium text-right">{mesBr(m.mes)}</th>)}
                </tr>
              </thead>
              <tbody>
                {series.map(l => (
                  <tr key={l.chave} className={`table-row ${l.chave === 'aPagarTotal' ? 'font-semibold' : ''}`}>
                    <td className="table-cell whitespace-nowrap" style={{ paddingLeft: `${0.75 + l.nivel}rem` }}>{l.nome}</td>
                    {meses.map(m => <td key={m.mes} className="table-cell text-right whitespace-nowrap">{brl(m[l.chave])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ul className="mt-3 space-y-1 text-xs text-slate-500">
          <li>Orçado = Saldo do orçamento + Pedido. Pedido = Não aprovado + Aprovado. {t.total} = A lançar + {t.aberto}.</li>
          <li>Orçamento e pedido usam o mês informado; Lançado, o vencimento; {t.feito}, a data {t.data}. Por isso a conta nem sempre fecha dentro do mesmo mês.</li>
          {vendas && <li>Venda lançada direto, sem passar pelo orçamento, não consome o saldo: por isso Pedido pode ser maior que Orçado. Ela entra no mês do primeiro vencimento.</li>}
          <li>O saldo do orçamento considera do mês atual em diante. O que está em aberto de meses passados entra no mês atual.</li>
          {antigos > 0 && <li className="text-amber-700">Do “A lançar” de {mesBr(atual)}, {brl(antigos)} vem de pedidos de meses anteriores (até {dataBr(dados.hoje)}).</li>}
        </ul>
      </div>

      <div className="card p-5">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <select className="input w-auto" value={filtro} onChange={e => setFiltro(e.target.value as typeof filtro)}>
            <option value="pagar">{t.filtro}</option>
            <option value="naoAprovado">Não aprovados</option>
            <option value="periodo">Pedidos dos meses escolhidos</option>
          </select>
          <input className="input max-w-xs" placeholder={`${t.parte} ou nº do pedido`} value={busca} onChange={e => setBusca(e.target.value)} />
          <span className="text-sm text-slate-600 ml-auto">
            {pedidos.length} pedido(s) · Valor {brl(soma('valor'))} · A lançar {brl(soma('aLancar'))} · {t.aberto} {brl(soma('aPagarLancado'))} · {t.total} {brl(soma('aPagarTotal'))}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-100">
                <th className="table-cell font-medium">Pedido</th>
                <th className="table-cell font-medium">{t.parte}</th>
                <th className="table-cell font-medium">Centro de resultado</th>
                <th className="table-cell font-medium">Situação</th>
                {['Valor', 'Lançado', t.feito, 'A lançar', t.aberto, t.total].map(c => <th key={c} className="table-cell font-medium text-right">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {pedidos.length === 0 && <tr><td colSpan={10} className="table-cell text-center text-slate-400 py-6">Nenhum pedido.</td></tr>}
              {pedidos.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA).map(p => (
                <tr key={p.pedido_id} className="table-row">
                  <td className="table-cell">#{p.pedido_id}</td>
                  <td className="table-cell">{p.parte}</td>
                  <td className="table-cell">{p.empresa}</td>
                  <td className="table-cell">{p.aprovado ? 'Aprovado' : 'Não aprovado'}</td>
                  {[p.valor, p.lancado, p.pago, p.aLancar, p.aPagarLancado, p.aPagarTotal].map((v, n) => (
                    <td key={n} className="table-cell text-right whitespace-nowrap">{brl(v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {paginas > 1 && (
          <div className="flex items-center justify-end gap-2 mt-3 text-sm text-slate-500">
            <button className="btn-secondary text-sm" disabled={pagina === 0} onClick={() => setPagina(n => n - 1)}>Anterior</button>
            Página {pagina + 1} de {paginas}
            <button className="btn-secondary text-sm" disabled={pagina >= paginas - 1} onClick={() => setPagina(n => n + 1)}>Próxima</button>
          </div>
        )}
      </div>
    </div>
  )
}
