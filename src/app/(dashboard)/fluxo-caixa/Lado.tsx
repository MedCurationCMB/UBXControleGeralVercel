'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import { BarChart, ComposedChart, Bar, Scatter, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import {
  ESTADOS, atrasadas, estadosPorMes, mesesEntre, pedidosAntigos, vencimentosPorDia,
  type Conta, type Estado, type LinhaOrcamento, type LinhaPedido, type MesEstados,
} from '@/lib/fluxoCaixa'
import { brl, curto, dataBr, TOM } from './formato'

interface Props {
  lado: 'pagar' | 'receber'
  semPedido: boolean // fluxo 3: a conta é lançada direto
  hoje: string
  contas: Conta[]
  linhas: LinhaPedido[]
  orcamento: LinhaOrcamento[]
  de: string
  ate: string
  empresa: string
  categoria: string
}

// Mesma estrutura para os dois lados; só os nomes mudam
const NOMES = {
  pagar: {
    total: 'A pagar', lancado: 'Lançado, a pagar', pago: 'Pago', exposicao: 'Mês de maior exposição', verba: 'Onde está a verba de cada mês',
    cobertura: 'Quanto do aprovado já virou conta a pagar', tabela: 'Do orçado ao pago', atraso: 'Pagamentos vencidos em aberto', quem: 'Fornecedor',
  },
  receber: {
    total: 'A receber', lancado: 'Lançado, a receber', pago: 'Recebido', exposicao: 'Mês de maior entrada prevista', verba: 'Onde está a previsão de vendas de cada mês',
    cobertura: 'Quanto do aprovado já virou conta a receber', tabela: 'Do orçado ao recebido', atraso: 'Recebimentos em atraso', quem: 'Cliente',
  },
}
const CAMPOS = ['orcado', ...ESTADOS, 'acima'] as const
const mesBr = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`
const mil = (v: number) => `R$ ${curto(v)}`
const total = (m: MesEstados) => m.aLancar + m.aPagar
// traço na altura do orçado, só nos meses em que o comprometido passa dele
function MarcaOrcado({ cx, cy, payload }: { cx?: number; cy?: number; payload?: { acima: number } }) {
  if (!payload?.acima || cx == null || cy == null) return null
  return <line x1={cx - 28} x2={cx + 28} y1={cy} y2={cy} stroke="#0A1938" strokeWidth={1.5} strokeDasharray="5 4" />
}
const pct = (m: MesEstados) => {
  const aprovado = m.aLancar + m.aPagar + m.pago
  return aprovado ? Math.round(((m.aPagar + m.pago) / aprovado) * 100) : 0
}

function Cartao({ titulo, valor, sub }: { titulo: string; valor: string; sub: string }) {
  return (
    <div className="card p-4 min-w-0">
      <p className="text-xs text-slate-500">{titulo}</p>
      <p className="text-2xl font-semibold text-slate-900 mt-1 break-words">{valor}</p>
      <p className="text-xs text-slate-500 mt-1">{sub}</p>
    </div>
  )
}

export default function Lado({ lado, semPedido, hoje, contas, linhas, orcamento, de, ate, empresa, categoria }: Props) {
  const t = NOMES[lado]
  const [acumulado, setAcumulado] = useState(false)
  const [escolhido, setEscolhido] = useState('')
  const [revisar, setRevisar] = useState(false)
  const [mais, setMais] = useState(false)
  useEffect(() => { setMais(false); setRevisar(false) }, [empresa, categoria])

  const recorte = useMemo(() => {
    const passa = (x: { empresa: string; categoria: string }) => (!empresa || x.empresa === empresa) && (!categoria || x.categoria === categoria)
    const doPedido = linhas.filter(passa)
    const ids = new Set(doPedido.map(l => l.pedido_id))
    // com filtro, a conta acompanha o centro/categoria dela ou o do pedido filtrado
    return { linhas: doPedido, contas: contas.filter(c => passa(c) || (c.pedido_id != null && ids.has(c.pedido_id))), orcamento: orcamento.filter(passa) }
  }, [contas, linhas, orcamento, empresa, categoria])

  const meses = useMemo(() => estadosPorMes(recorte.contas, recorte.linhas, recorte.orcamento, mesesEntre(de, ate)), [recorte, de, ate])
  const colunas = useMemo(() => {
    if (!acumulado) return meses
    const soma = Object.fromEntries(CAMPOS.map(c => [c, 0])) as Record<typeof CAMPOS[number], number>
    return meses.map(m => {
      const linha = { ...m }
      for (const c of CAMPOS) linha[c] = soma[c] = Math.round((soma[c] + m[c]) * 100) / 100
      return linha
    })
  }, [meses, acumulado])
  const antigos = useMemo(() => pedidosAntigos(recorte.contas, recorte.linhas, hoje), [recorte, hoje])
  const atraso = useMemo(() => atrasadas(recorte.contas, hoje), [recorte, hoje])

  if (!meses.length) return <p className="text-sm text-slate-400">Escolha um período válido.</p>

  const atual = hoje.slice(0, 7)
  const sel = meses.find(m => m.mes === escolhido) ?? meses.find(m => m.mes === atual) ?? meses[0]
  const soma = (k: typeof CAMPOS[number]) => meses.reduce((s, m) => s + m[k], 0)
  const maior = (f: (m: MesEstados) => number) => meses.reduce((a, m) => (f(m) > f(a) ? m : a))
  const exposto = maior(total)
  const falta = maior(m => m.aLancar)
  const dias = vencimentosPorDia(recorte.contas, sel.mes)
  const comData = dias.reduce((s, d) => s + d.valor, 0)
  const maiorDia = dias.reduce((a, d) => (d.valor > a.valor ? d : a))
  const totalAntigo = antigos.reduce((s, p) => s + p.valor, 0)
  const antigoAberto = antigos.reduce((s, p) => s + p.aberto, 0)
  // projeto sem pedido não tem "em aprovação" nem "a lançar" (só aparecem se sobrou valor de antes)
  const estados = ESTADOS.filter(e => !semPedido || (e !== 'emAprovacao' && e !== 'aLancar') || soma(e) > 0)
  const comPedido = !semPedido
  const totalAtraso = atraso.reduce((s, a) => s + a.valor, 0)

  const ROTULO: Record<Estado, string> = { livre: 'Saldo livre', emAprovacao: 'Em aprovação', aLancar: 'Aprovado, a lançar', aPagar: t.lancado, pago: t.pago }
  const linhasTabela: { nome: string; forte?: boolean; estado?: Estado; valor: (m: MesEstados) => number }[] = [
    { nome: 'Orçado', forte: true, valor: m => m.orcado },
    ...estados.map(e => ({ nome: ROTULO[e], estado: e, valor: (m: MesEstados) => m[e] })),
    { nome: `${t.total} total`, forte: true, valor: total },
    { nome: 'Acima do orçado', valor: m => m.acima },
  ]

  return (
    <div className="space-y-5">
      {totalAntigo > 0 && (
        <div className="card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-800 flex-1 min-w-60">
              <span className="font-semibold">Pedidos anteriores a {mesBr(atual)}: {brl(totalAntigo)} a lançar e {brl(antigoAberto)} lançados em aberto.</span> Ficam fora dos gráficos para não distorcer a escala.
            </p>
            <button className="btn-secondary text-sm" aria-expanded={revisar} onClick={() => setRevisar(v => !v)}>{revisar ? 'Fechar lista' : 'Revisar pedidos antigos'}</button>
          </div>
          {revisar && (
            <div className="overflow-auto max-h-96">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-100">
                    {['Pedido', 'Mês', t.quem, 'Centro de resultado'].map(c => <th key={c} className="table-cell font-medium">{c}</th>)}
                    <th className="table-cell font-medium text-right">Falta lançar</th>
                    <th className="table-cell font-medium text-right">Lançado em aberto</th>
                  </tr>
                </thead>
                <tbody>
                  {antigos.map(p => (
                    <tr key={p.pedido_id} className="table-row">
                      <td className="table-cell"><Link className="text-primary-700 underline" href={`/${lado === 'pagar' ? 'pagamentos' : 'recebimentos'}/acompanhar/${p.pedido_id}`}>#{p.pedido_id}</Link></td>
                      <td className="table-cell">{mesBr(p.mes)}</td>
                      <td className="table-cell">{p.parte}</td>
                      <td className="table-cell">{p.empresa}</td>
                      <td className="table-cell text-right whitespace-nowrap">{brl(p.valor)}</td>
                      <td className="table-cell text-right whitespace-nowrap">{brl(p.aberto)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${comPedido ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <Cartao titulo="Orçado no período" valor={brl(soma('orcado'))} sub={`${mil(soma('livre'))} ainda livre${soma('acima') > 0 ? ` · ${mil(soma('acima'))} acima do orçado` : ''}`} />
        <Cartao titulo={`${t.total} no período`} valor={brl(soma('aLancar') + soma('aPagar'))}
          sub={comPedido || soma('aLancar') > 0 ? `${mil(soma('aLancar'))} a lançar + ${mil(soma('aPagar'))} lançado` : 'Tudo já lançado, sem pedido'} />
        <Cartao titulo={t.exposicao} valor={total(exposto) > 0 ? mesBr(exposto.mes) : '—'} sub={`${mil(total(exposto))} ainda em aberto`} />
        {comPedido && <Cartao titulo="Mês com mais a lançar" valor={falta.aLancar > 0 ? mesBr(falta.mes) : '—'} sub={falta.aLancar > 0 ? `Faltam ${mil(falta.aLancar)}, ${pct(falta)}% lançado` : 'Nada a lançar'} />}
      </div>

      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-base font-semibold text-slate-800">{t.verba}</p>
            <p className="text-sm text-slate-500">Cada coluna soma o orçado e, quando houver, o que passa dele. Toque num mês para ver os vencimentos por dia.</p>
          </div>
          <div className="flex gap-1.5">
            {[false, true].map(a => (
              <button key={String(a)} aria-pressed={acumulado === a} onClick={() => setAcumulado(a)} className={acumulado === a ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
                {a ? 'Acumulado' : 'Do mês'}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-slate-600">
          {estados.map(e => (
            <span key={e} className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-3 rounded-sm" style={{ background: TOM[e].cor, border: `1px ${TOM[e].traco ? 'dashed' : 'solid'} ${TOM[e].contorno}` }} />
              {ROTULO[e]}
            </span>
          ))}
          {soma('acima') > 0 && <span className="flex items-center gap-1.5"><span className="inline-block w-4 border-t border-dashed border-slate-900" />Orçado, quando ultrapassado</span>}
        </div>
        <div className="mt-3" style={{ width: '100%', height: 260 }}>
          <ResponsiveContainer>
            <ComposedChart data={colunas.map(m => ({ ...m, marca: m.acima > 0 ? m.orcado : null }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} onClick={s => { if (s?.activeLabel) setEscolhido(String(s.activeLabel)) }}>
              <XAxis dataKey="mes" tickFormatter={mesBr} tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={64} axisLine={false} tickLine={false} />
              <Tooltip labelFormatter={m => mesBr(String(m))} formatter={v => brl(Number(v))} />
              {[...estados].reverse().map(e => (
                <Bar key={e} dataKey={e} name={ROTULO[e]} stackId="verba" fill={TOM[e].cor} stroke={TOM[e].contorno} strokeDasharray={TOM[e].traco} maxBarSize={44} isAnimationActive={false} />
              ))}
              <Scatter dataKey="marca" name="Orçado" shape={<MarcaOrcado />} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="flex gap-1 overflow-x-auto mt-2">
          {colunas.map(m => (
            <button key={m.mes} aria-pressed={m.mes === sel.mes} onClick={() => setEscolhido(m.mes)}
              className={`flex-1 min-w-16 min-h-11 py-1 text-center border-t-2 ${m.mes === sel.mes ? 'border-primary-700 font-semibold' : 'border-transparent'}`}>
              <span className="block text-xs text-slate-800">{mesBr(m.mes)}</span>
              <span className="block text-[11px] text-slate-500">{m.acima > 0 ? `acima ${curto(m.acima)}` : `exp. ${curto(total(m))}`}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={`grid grid-cols-1 gap-5 ${comPedido ? 'lg:grid-cols-2' : ''}`}>
        {comPedido &&<div className="card p-5 min-w-0">
          <p className="text-base font-semibold text-slate-800">{t.cobertura}</p>
          <p className="text-sm text-slate-500">O trecho claro é o que ainda falta lançar em cada mês.</p>
          <div className="space-y-3.5 mt-4">
            {meses.filter(m => m.aLancar + m.aPagar + m.pago > 0).map(m => (
              <div key={m.mes}>
                <div className="flex justify-between gap-2 text-sm">
                  <span className="font-semibold text-slate-800">
                    {mesBr(m.mes)}
                    {m.mes === falta.mes && falta.aLancar > 0 && <span className="ml-2 text-xs font-medium text-slate-700 border border-slate-400 rounded px-1.5">maior falta</span>}
                  </span>
                  <span className="text-slate-600">falta lançar {mil(m.aLancar)}</span>
                </div>
                <div className="flex gap-0.5 h-1.5 mt-1.5">
                  <span style={{ width: `${pct(m)}%`, background: TOM.aPagar.cor }} />
                  <span className="flex-1" style={{ background: '#c5cbdd' }} />
                </div>
                <p className="text-xs text-slate-500 mt-1">{pct(m)}% lançado de {mil(m.aLancar + m.aPagar + m.pago)} aprovado</p>
              </div>
            ))}
            {meses.every(m => m.aLancar + m.aPagar + m.pago === 0) && <p className="text-sm text-slate-400">Nada aprovado no período.</p>}
          </div>
        </div>}

        <div className="card p-5 min-w-0">
          <p className="text-base font-semibold text-slate-800">Vencimentos por dia em {mesBr(sel.mes)}</p>
          <p className="text-sm text-slate-500">
            Só o que já foi lançado tem dia.{maiorDia.valor > 0 && ` Maior dia: ${String(maiorDia.dia).padStart(2, '0')}/${sel.mes.slice(5)}, ${brl(maiorDia.valor)}.`}
          </p>
          <div className="mt-3" style={{ width: '100%', height: 150 }}>
            <ResponsiveContainer>
              <BarChart data={dias} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                <XAxis dataKey="dia" tick={{ fontSize: 11 }} interval={4} />
                <YAxis hide />
                <Tooltip labelFormatter={d => `${String(d).padStart(2, '0')}/${sel.mes.slice(5)}`} formatter={v => brl(Number(v))} />
                <Bar dataKey="valor" name={t.total} fill={TOM.aPagar.cor} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap gap-2.5 mt-3">
            <div className="flex-1 min-w-40 rounded-lg bg-slate-100 p-3">
              <p className="text-xs text-slate-500">Em aberto com vencimento no mês</p>
              <p className="text-lg font-semibold text-slate-900">{brl(comData)}</p>
            </div>
            {(comPedido || sel.aLancar > 0) && <div className="flex-1 min-w-40 rounded-lg border border-dashed border-slate-500 p-3">
              <p className="text-xs text-slate-700">A lançar no mês, ainda sem dia</p>
              <p className="text-lg font-semibold text-slate-900">{brl(sel.aLancar)}</p>
            </div>}
          </div>
        </div>
      </div>

      <div className="card p-5">
        <p className="text-base font-semibold text-slate-800">{t.tabela}</p>
        <p className="text-sm text-slate-500">{comPedido ? 'Os estados somam o orçado, pelo mês do pedido (ou da conta lançada direto).' : 'A conta consome o orçamento do mês em que vence.'} O que passa da verba aparece como acima do orçado{acumulado ? '. Acumulado' : ''}.</p>
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-300">
                <th className="table-cell font-medium">Em R$</th>
                {colunas.map(m => <th key={m.mes} className="table-cell font-medium text-right">{mesBr(m.mes)}</th>)}
              </tr>
            </thead>
            <tbody>
              {linhasTabela.map(r => (
                <tr key={r.nome} className={`table-row ${r.forte ? 'font-semibold' : ''}`}>
                  <td className="table-cell whitespace-nowrap">
                    <span className="inline-block w-2.5 h-2.5 rounded-sm mr-2" style={r.estado ? { background: TOM[r.estado].cor, border: `1px solid ${TOM[r.estado].contorno}` } : undefined} />
                    {r.nome}
                  </td>
                  {colunas.map(m => <td key={m.mes} className="table-cell text-right whitespace-nowrap">{r.valor(m).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card p-5">
        <p className="text-base font-semibold text-slate-800">{t.atraso}</p>
        <p className="text-sm text-slate-500">{atraso.length ? `${brl(totalAtraso)} em ${atraso.length} conta(s). Na projeção, entram hoje.` : 'Nenhuma conta vencida em aberto.'}</p>
        <div className="mt-2">
          {(mais ? atraso : atraso.slice(0, 10)).map((a, n) => (
            <div key={n} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 border-b border-slate-100 text-sm">
              <span className="font-semibold text-slate-800">{a.parte || '—'}{a.pedido_id ? ` · #${a.pedido_id}` : ''}</span>
              <span className="text-slate-500">{lado === 'pagar' ? 'venceu em' : 'em atraso desde'} {dataBr(a.data)}</span>
              <span className="font-semibold tabular-nums">{brl(a.valor)}</span>
            </div>
          ))}
        </div>
        {atraso.length > 10 && <button className="btn-secondary text-sm mt-3" onClick={() => setMais(v => !v)}>{mais ? 'Mostrar menos' : `Ver todas (${atraso.length})`}</button>}
      </div>
    </div>
  )
}
