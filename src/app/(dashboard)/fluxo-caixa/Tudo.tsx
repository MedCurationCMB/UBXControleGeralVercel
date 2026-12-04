'use client'

import { useState, useEffect, useMemo } from 'react'
import { ComposedChart, BarChart, Area, Bar, Line, XAxis, YAxis, Tooltip, ReferenceLine, ReferenceDot, ResponsiveContainer } from 'recharts'
import {
  ESTADOS, estadosPorMes, faixaConciliacao, itensDoOrcamento, mesesEntre, pedidosAntigos, resumoCaixa,
  type Camada, type Conta, type Item, type LinhaOrcamento, type LinhaPedido, type SaldoInicial,
} from '@/lib/fluxoCaixa'
import { brl, curto, dataBr, TOM, NOME_ESTADO, NOME_ACIMA, SEM_ORCAMENTO } from './formato'

interface Props {
  dados: {
    hoje: string; itens: Item[]; saldoInicial: SaldoInicial | null; saldoBanco: SaldoInicial | null; completo: boolean; semData: { qtd: number; valor: number }
    semPedido: Record<'pagar' | 'receber', boolean>
    orcamento: LinhaOrcamento[]; orcamentoVendas: LinhaOrcamento[]
    lados: Record<'pagar' | 'receber', { contas: Conta[]; linhas: LinhaPedido[] }>
  }
  de: string
  ate: string
  empresa: string
  categoria: string
  verDetalhe: (lado: 'pagar' | 'receber') => void
  abrirConciliacao: () => void
}

const ORIGEM: Record<Camada, string> = { lancado: 'Conta lançada', autorizado: 'Pedido aprovado, a lançar', pendente: 'Pedido em aprovação' }
const POR_PAGINA = 100
const mesCurto = (m: string) => (m === 'hoje' ? 'Hoje' : `${m.slice(5, 7)}/${m.slice(2, 4)}`)
const mil = (v: number) => `${v < 0 ? '-' : ''}R$ ${curto(Math.abs(v))}`
const EIXO = 64 // mesma largura nos dois gráficos para os meses alinharem

const BARRAS = [
  { chave: 'pago', nome: 'Saída paga', ...TOM.pago },
  { chave: 'lancado', nome: 'Lançada', ...TOM.aPagar },
  { chave: 'aLancar', nome: 'A lançar', ...TOM.aLancar },
  { chave: 'emAprovacao', nome: 'Em aprovação', ...TOM.emAprovacao },
]

function Cartao({ titulo, valor, sub }: { titulo: string; valor: string; sub: string }) {
  return (
    <div className="card p-4 min-w-0">
      <p className="text-xs text-slate-500">{titulo}</p>
      <p className="text-2xl font-semibold text-slate-900 mt-1 break-words">{valor}</p>
      <p className="text-xs text-slate-500 mt-1">{sub}</p>
    </div>
  )
}

const Quadro = ({ cor, contorno, traco }: { cor: string; contorno: string; traco?: string }) => (
  <span className="inline-block w-3 h-3 rounded-sm shrink-0" style={{ background: cor, border: `1px ${traco ? 'dashed' : 'solid'} ${contorno}` }} />
)

export default function Tudo({ dados, de, ate, empresa, categoria, verDetalhe, abrirConciliacao }: Props) {
  const [comOrcamento, setComOrcamento] = useState(false)
  const [doBanco, setDoBanco] = useState(false)
  const [situacao, setSituacao] = useState('')
  const [busca, setBusca] = useState('')
  const [pagina, setPagina] = useState(0)
  useEffect(() => { setPagina(0) }, [de, ate, empresa, categoria, situacao, busca])

  const recorte = !!(empresa || categoria)
  const passa = useMemo(() => (x: { empresa: string; categoria: string }) => (!empresa || x.empresa === empresa) && (!categoria || x.categoria === categoria), [empresa, categoria])
  const itens = useMemo(() => dados.itens.filter(passa), [dados, passa])

  // conciliação e saldo do banco são do projeto inteiro: somem com filtro e para quem vê só alguns centros
  const faixa = useMemo(() => (dados.completo && !recorte ? faixaConciliacao(dados.itens, dados.saldoInicial, dados.saldoBanco, dados.hoje, de) : null), [dados, recorte, de])
  const partida = doBanco ? faixa?.partida ?? null : null

  const r = useMemo(() => {
    const orc = [...itensDoOrcamento(dados.orcamento, dados.hoje, 'saida'), ...itensDoOrcamento(dados.orcamentoVendas, dados.hoje, 'entrada')].filter(passa)
    // saldo inicial é do projeto inteiro: com filtro, a linha mostra só o movimento acumulado
    return resumoCaixa(itens, recorte ? null : partida ?? dados.saldoInicial, orc, dados.hoje, de, ate)
  }, [dados, itens, passa, recorte, partida, de, ate])

  const resumo = useMemo(() => ([['pagar', 'Pagamentos', dados.orcamento], ['receber', 'Recebimentos', dados.orcamentoVendas]] as const).map(([lado, nome, orcamento]) => {
    const { contas, linhas } = dados.lados[lado]
    const doRecorte = linhas.filter(passa)
    const ids = new Set(doRecorte.map(l => l.pedido_id))
    const meses = estadosPorMes(contas.filter(c => passa(c) || (c.pedido_id != null && ids.has(c.pedido_id))), doRecorte, orcamento.filter(passa), mesesEntre(de, ate))
    const total = (k: 'orcado' | 'acima' | 'semOrcamento' | typeof ESTADOS[number]) => meses.reduce((s, m) => s + m[k], 0)
    const estados = ESTADOS.map(e => ({ e, v: total(e) })).filter(x => x.v > 0 || !dados.semPedido[lado] || (x.e !== 'emAprovacao' && x.e !== 'aLancar'))
    return { lado, nome, orcado: total('orcado'), acima: total('acima'), semOrcamento: total('semOrcamento'), estados }
  }), [dados, passa, de, ate])

  const linhas = useMemo(() => {
    const termo = busca.trim().toLowerCase()
    return itens.filter(i => !i.antigo && i.data >= de && i.data <= ate && (!situacao || i.situacao === situacao) &&
      (!termo || `${i.parte} ${i.pedido_id ?? ''}`.toLowerCase().includes(termo)))
  }, [itens, de, ate, situacao, busca])
  const entradas = linhas.reduce((s, i) => s + (i.valor > 0 ? i.valor : 0), 0)
  const saidas = linhas.reduce((s, i) => s + (i.valor < 0 ? i.valor : 0), 0)
  const paginas = Math.max(1, Math.ceil(linhas.length / POR_PAGINA))

  const menorMes = r.menor?.data.slice(0, 7)
  const semPedido = dados.semPedido.pagar && dados.semPedido.receber
  // pedidos de meses anteriores: o que falta lançar e o que já foi lançado e está em aberto
  const antigo = (lado: 'pagar' | 'receber') => {
    const lista = pedidosAntigos(dados.lados[lado].contas, dados.lados[lado].linhas.filter(passa), dados.hoje)
    return { aLancar: lista.reduce((s, p) => s + p.valor, 0), aberto: lista.reduce((s, p) => s + p.aberto, 0) }
  }
  const antigos = { pagar: antigo('pagar'), receber: antigo('receber') }
  const temAntigos = !semPedido || antigos.pagar.aLancar + antigos.receber.aLancar > 0

  return (
    <div className="space-y-5">
      {faixa && (
        <div className="card p-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-500 flex-1 min-w-60">
            <span><span className="font-semibold text-slate-900">{faixa.pct == null ? '—' : `${faixa.pct}%`}</span> do realizado conciliado</span>
            <span>Sistema <span className="font-semibold text-slate-900">{brl(faixa.sistema)}</span></span>
            {faixa.diferenca == null ? (
              <span>Saldo do banco não informado</span>
            ) : (
              <>
                <span>Banco <span className="font-semibold text-slate-900">{brl(dados.saldoBanco!.valor)}</span> em {dataBr(dados.saldoBanco!.data)}</span>
                <span>Diferença <span className="font-semibold text-slate-900">{brl(faixa.diferenca)}</span></span>
              </>
            )}
            <button onClick={abrirConciliacao} className="font-semibold text-primary-700 underline">Abrir conciliação</button>
          </div>
          <button aria-pressed={doBanco} disabled={!faixa.partida} onClick={() => setDoBanco(v => !v)}
            title={faixa.partida ? undefined : 'Informe o saldo do banco em Fluxo Conciliado'}
            className={`${partida ? 'btn-primary' : 'btn-secondary'} text-sm disabled:opacity-50`}>
            Partir do saldo do banco
          </button>
        </div>
      )}

      {dados.semData.qtd > 0 && (
        <p className="card p-4 text-sm text-slate-800 border-amber-300">
          <span className="font-semibold">{dados.semData.qtd} conta(s), {brl(dados.semData.valor)}, fora da projeção por falta de data.</span> Informe o vencimento para entrarem.
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Cartao titulo={recorte ? 'Movimento até hoje' : 'Saldo hoje'} valor={brl(r.saldoHoje)}
          sub={recorte ? 'Com filtro, sem saldo inicial' : partida ? 'Partindo do saldo do banco' : dados.saldoInicial ? `Pelo sistema, desde ${dataBr(dados.saldoInicial.data)}` : 'Sem saldo inicial informado'} />
        <Cartao titulo="Menor saldo projetado" valor={r.menor ? brl(r.menor.valor) : '—'} sub={r.menor ? `Em ${dataBr(r.menor.data)}` : ''} />
        <Cartao titulo="A pagar no período" valor={brl(r.pagar.lancado + r.pagar.aLancar)} sub={`${mil(r.pagar.lancado)} lançado + ${mil(r.pagar.aLancar)} a lançar`} />
        <Cartao titulo="A receber no período" valor={brl(r.receber.lancado + r.receber.aLancar)} sub={`${mil(r.receber.lancado)} lançado + ${mil(r.receber.aLancar)} a lançar`} />
      </div>

      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-base font-semibold text-slate-800">{recorte ? 'Movimento acumulado: realizado e projetado' : 'Saldo de caixa: realizado e projetado'}</p>
            {r.menor && <p className="text-sm text-slate-500">Menor saldo: {brl(r.menor.valor)} em {dataBr(r.menor.data)}. No pior caso, {brl(r.pior)}.</p>}
          </div>
          <button aria-pressed={comOrcamento} onClick={() => setComOrcamento(v => !v)} className={comOrcamento ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
            Incluir saldo do orçamento
          </button>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-slate-600">
          <span className="flex items-center gap-1.5"><span className="inline-block w-4 border-t" style={{ borderColor: '#0A1938' }} />Saldo: realizado até hoje, depois lançado + pedidos aprovados</span>
          {!semPedido && <span className="flex items-center gap-1.5"><span className="inline-block w-3.5 h-3 rounded-sm" style={{ background: '#e6e9f2' }} />Entre só o lançado e tudo, até o que espera aprovação</span>}
          {comOrcamento && <span className="flex items-center gap-1.5"><span className="inline-block w-4 border-t border-dashed border-slate-500" />Com o saldo do orçamento dos dois lados</span>}
        </div>

        <div className="mt-3" style={{ width: '100%', height: 260 }}>
          <ResponsiveContainer>
            <ComposedChart data={r.pontos} syncId="caixa" margin={{ top: 18, right: 8, bottom: 0, left: 0 }}>
              {/* band: cada ponto fica no meio do mês, alinhado com as barras de baixo */}
              <XAxis dataKey="chave" scale="band" tick={false} axisLine={false} height={2} />
              <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={EIXO} axisLine={false} tickLine={false} />
              <Tooltip labelFormatter={m => (m === 'hoje' ? 'Hoje' : `Fim de ${mesCurto(String(m))}`)}
                formatter={(v, nome) => [Array.isArray(v) ? `${brl(Number(v[0]))} a ${brl(Number(v[1]))}` : brl(Number(v)), nome]} />
              <Area dataKey="faixa" name="Faixa das previsões" stroke="none" fill="#e6e9f2" fillOpacity={1} isAnimationActive={false} activeDot={false} />
              <ReferenceLine y={0} stroke="#8a90a6" />
              <ReferenceLine x="hoje" stroke="#8a90a6" strokeDasharray="4 4" label={{ value: 'Hoje', position: 'top', fontSize: 12, fill: '#3a405a' }} />
              {comOrcamento && <Line dataKey="orcamento" name="Com saldo do orçamento" stroke="#6b7186" strokeWidth={1} strokeDasharray="6 5" dot={false} isAnimationActive={false} />}
              <Line dataKey="saldo" name="Saldo" stroke="#0A1938" strokeWidth={1.5} dot={{ r: 2 }} isAnimationActive={false} />
              {r.menor && menorMes && <ReferenceDot x={menorMes} y={r.menor.valor} r={4.5} fill="#ffffff" stroke="#0A1938" strokeWidth={1.5} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div style={{ width: '100%', height: 150 }}>
          <ResponsiveContainer>
            <BarChart data={r.barras} syncId="caixa" margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={3}>
              <XAxis dataKey="chave" tickFormatter={mesCurto} tick={{ fontSize: 11 }} interval={0} />
              <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={EIXO} axisLine={false} tickLine={false} />
              <Tooltip labelFormatter={m => mesCurto(String(m))} formatter={v => brl(Number(v))} />
              <Bar dataKey="entradas" name="Entradas" fill="#ffffff" stroke="#0A1938" maxBarSize={14} isAnimationActive={false} />
              {BARRAS.map(b => (
                <Bar key={b.chave} dataKey={b.chave} name={b.nome} stackId="saidas" fill={b.cor} stroke={b.contorno} strokeDasharray={b.traco} maxBarSize={14} isAnimationActive={false} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="flex overflow-x-auto mt-1" style={{ paddingLeft: EIXO, paddingRight: 8 }}>
          {r.barras.map(b => (
            <div key={b.chave} className="flex-1 min-w-0 text-center text-[10px] sm:text-[11px] whitespace-nowrap text-slate-500">{b.chave === 'hoje' ? '' : `${b.liquido > 0 ? '+' : ''}${curto(b.liquido)}`}</div>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-slate-600">
          <span className="flex items-center gap-1.5"><Quadro cor="#ffffff" contorno="#0A1938" />Entradas</span>
          {BARRAS.map(b => <span key={b.chave} className="flex items-center gap-1.5"><Quadro cor={b.cor} contorno={b.contorno} traco={b.traco} />{b.nome}</span>)}
        </div>
        <p className="text-xs text-slate-500 mt-2">
          Cada ponto é o saldo no fim do mês; o menor saldo é procurado dia a dia. O número sob o mês é o líquido (sem o que está em aprovação).
          Contas vencidas em aberto entram hoje; o que falta lançar entra no último dia do mês do pedido, e a conta sem vencimento no último dia do mês da parcela ou do lançamento.
        </p>
      </div>

      <div className="card p-5">
        <p className="text-base font-semibold text-slate-800">Onde está o orçado do período</p>
        <p className="text-sm text-slate-500">Pelo mês do pedido. O detalhe por mês fica no recorte.</p>
        <div className="space-y-5 mt-4">
          {resumo.map(x => {
            const soma = x.estados.reduce((s, e) => s + e.v, 0)
            const largura = (v: number) => `${(v / Math.max(x.orcado, soma, 1)) * 100}%`
            return (
              <div key={x.lado}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800">{x.nome} <span className="font-normal text-slate-500">{x.orcado > 0 ? `orçado ${brl(x.orcado)}` : SEM_ORCAMENTO.toLowerCase()}</span></p>
                  <button className="btn-secondary text-sm" onClick={() => verDetalhe(x.lado)}>Ver detalhe</button>
                </div>
                <div className="flex gap-0.5 h-2.5 mt-2">
                  {[...x.estados].reverse().map(e => e.v > 0 && (
                    <span key={e.e} style={{ width: largura(e.v), background: TOM[e.e].cor, outline: `1px ${TOM[e.e].traco ? 'dashed' : 'solid'} ${TOM[e.e].contorno}`, outlineOffset: -1 }} />
                  ))}
                </div>
                <p className="text-xs text-slate-500 mt-1.5">
                  {[...x.estados].reverse().map(e => `${NOME_ESTADO[x.lado][e.e]} ${mil(e.v)}`).join(' · ')}
                </p>
                {x.acima > 0 && <p className="text-xs font-semibold text-slate-800 mt-0.5">{NOME_ACIMA[x.lado]}: {brl(x.acima)}</p>}
                {x.semOrcamento > 0 && <p className="text-xs font-semibold text-slate-800 mt-0.5">{SEM_ORCAMENTO}: {brl(x.semOrcamento)}</p>}
              </div>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <Cartao titulo="Pagamentos vencidos em aberto" valor={brl(r.atrasoPagar.valor)} sub={`${r.atrasoPagar.qtd} conta(s). Entram hoje na projeção.`} />
        <Cartao titulo="Recebimentos em atraso" valor={brl(r.atrasoReceber.valor)} sub={`${r.atrasoReceber.partes} cliente(s). Entram hoje na projeção.`} />
        {temAntigos && (
          <Cartao titulo="Pedidos de meses anteriores" valor={brl(antigos.pagar.aLancar)}
            sub={`A lançar (a pagar), fora da projeção, e ${brl(antigos.pagar.aberto)} lançados em aberto. A receber: ${brl(antigos.receber.aLancar)} a lançar e ${brl(antigos.receber.aberto)} em aberto.`} />
        )}
      </div>

      <details className="card p-5">
        <summary className="text-sm font-medium text-slate-700 cursor-pointer">Ver lançamentos do período</summary>
        <div className="flex flex-wrap items-center gap-3 my-3">
          <select className="input w-auto" value={situacao} onChange={e => setSituacao(e.target.value)}>
            <option value="">Todas as situações</option>
            <option>Realizado</option>
            <option>Previsto</option>
            <option>Atrasado</option>
            <option>Ajuste</option>
          </select>
          <input className="input max-w-xs" placeholder="Fornecedor, cliente ou nº do pedido" value={busca} onChange={e => setBusca(e.target.value)} />
          <span className="text-sm text-slate-600 ml-auto">Entradas {brl(entradas)} · Saídas {brl(Math.abs(saidas))} · Resultado {brl(entradas + saidas)}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-100">
                {['Data', 'Fornecedor / Cliente', 'Centro de resultado', 'Categoria', 'Pedido', 'Origem', 'Situação'].map(t => <th key={t} className="table-cell font-medium">{t}</th>)}
                <th className="table-cell font-medium text-right">Valor</th>
              </tr>
            </thead>
            <tbody>
              {linhas.length === 0 && <tr><td colSpan={8} className="table-cell text-center text-slate-400 py-6">Nada no período.</td></tr>}
              {linhas.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA).map((i, n) => (
                <tr key={pagina * POR_PAGINA + n} className="table-row">
                  <td className="table-cell whitespace-nowrap">{dataBr(i.data)}</td>
                  <td className="table-cell">{i.parte}</td>
                  <td className="table-cell">{i.empresa}</td>
                  <td className="table-cell">{i.categoria}</td>
                  <td className="table-cell">{i.pedido_id ? `#${i.pedido_id}` : '—'}</td>
                  <td className="table-cell">{i.situacao === 'Ajuste' ? 'Ajuste de saldo' : ORIGEM[i.camada]}</td>
                  <td className="table-cell">{i.situacao}</td>
                  <td className="table-cell text-right whitespace-nowrap">{brl(i.valor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {paginas > 1 && (
          <div className="flex items-center justify-end gap-2 mt-3 text-sm text-slate-500">
            <button className="btn-secondary text-sm" disabled={pagina === 0} onClick={() => setPagina(p => p - 1)}>Anterior</button>
            Página {pagina + 1} de {paginas}
            <button className="btn-secondary text-sm" disabled={pagina >= paginas - 1} onClick={() => setPagina(p => p + 1)}>Próxima</button>
          </div>
        )}
      </details>
    </div>
  )
}
