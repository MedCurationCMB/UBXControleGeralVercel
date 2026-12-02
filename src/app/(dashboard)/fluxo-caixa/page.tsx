'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, ResponsiveContainer } from 'recharts'
import { serie, type Ajuste, type Camada, type Item, type SaldoInicial } from '@/lib/fluxoCaixa'
import Conciliado, { type LinhaBanco } from './Conciliado'
import { brl, curto, dataBr } from './formato'

interface Dados {
  hoje: string
  itens: Item[]
  saldoInicial: SaldoInicial | null
  semData: number
  antigos: { saida: number; entrada: number }
  completo: boolean
  saldoBanco: SaldoInicial | null
  ajustes: Ajuste[]
  periodos: { de: string; ate: string }[]
  linhasSemConta: LinhaBanco[]
}

const LINHAS: { chave: Camada; nome: string; cor: string }[] = [
  { chave: 'lancado', nome: 'Lançado', cor: '#2a78d6' },
  { chave: 'autorizado', nome: '+ pedidos autorizados', cor: '#008300' },
  { chave: 'pendente', nome: '+ pendentes de autorização', cor: '#e87ba4' },
]
const ORIGEM: Record<Camada, string> = { lancado: 'Conta lançada', autorizado: 'Pedido autorizado', pendente: 'Pedido pendente' }
const ordem = (dataKey: unknown) => LINHAS.findIndex(l => l.chave === dataKey)
const POR_PAGINA = 100

const diaMes = (ano: number, mes: number, dia: number) => new Date(Date.UTC(ano, mes, dia)).toISOString().slice(0, 10)
const unicos = (v: string[]) => [...new Set(v.filter(Boolean))].sort((a, b) => a.localeCompare(b))

export default function FluxoCaixaPage() {
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState('')
  const [aba, setAba] = useState<'fluxo' | 'conciliado'>('fluxo')
  const [deC, setDeC] = useState('')
  const [ateC, setAteC] = useState('')
  const [porMes, setPorMes] = useState(false)
  const [comAntigos, setComAntigos] = useState(false)
  const [de, setDe] = useState('')
  const [ate, setAte] = useState('')
  const [tipo, setTipo] = useState('')
  const [empresa, setEmpresa] = useState('')
  const [categoria, setCategoria] = useState('')
  const [situacao, setSituacao] = useState('')
  const [busca, setBusca] = useState('')
  const [pagina, setPagina] = useState(0)
  const [saldoValor, setSaldoValor] = useState('')
  const [saldoData, setSaldoData] = useState('')
  const [aviso, setAviso] = useState('')

  const carregar = useCallback(async () => {
    setErro('')
    const r = await fetch('/api/fluxo-caixa')
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return setErro(d.error ?? 'Erro ao carregar o fluxo de caixa')
    setDados(d)
    // período padrão: mês atual e os três seguintes
    const [ano, mes] = (d.hoje as string).split('-').map(Number)
    setDe(v => v || diaMes(ano, mes - 1, 1))
    setAte(v => v || diaMes(ano, mes + 3, 0))
    // aba conciliada: do primeiro extrato (ou 3 meses atrás) até hoje
    setDeC(v => v || (d.periodos[0]?.de ?? diaMes(ano, mes - 4, 1)))
    setAteC(v => v || d.hoje)
    setSaldoValor(d.saldoInicial ? String(d.saldoInicial.valor) : '')
    setSaldoData(d.saldoInicial?.data ?? d.hoje)
  }, [])

  useEffect(() => { carregar() }, [carregar])
  useEffect(() => { setPagina(0) }, [de, ate, tipo, empresa, categoria, situacao, busca, comAntigos])

  // Grava saldo inicial, saldo do banco ou ajuste; devolve a mensagem de erro, se houver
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

  const salvarSaldo = async () => {
    setAviso('')
    const erro = await salvar({ tipo: 'saldo_inicial', data: saldoData, valor: saldoValor === '' ? 0 : Number(saldoValor) })
    setAviso(erro ?? 'Saldo inicial salvo.')
  }

  // Antigos, centro, categoria e tipo valem para o gráfico e a tabela; situação e busca, só para a tabela.
  const filtrados = useMemo(() => (dados?.itens ?? []).filter(i =>
    (comAntigos || !i.antigo) && (!tipo || i.tipo === tipo) && (!empresa || i.empresa === empresa) && (!categoria || i.categoria === categoria)
  ), [dados, comAntigos, tipo, empresa, categoria])

  // Saldo inicial é do projeto inteiro: com recorte, o gráfico mostra só o movimento acumulado.
  const recorte = !!(tipo || empresa || categoria)
  const periodoOk = !!de && !!ate && de <= ate && Date.parse(ate) - Date.parse(de) <= 1100 * 864e5
  const pontos = useMemo(
    () => (periodoOk ? serie(filtrados, recorte ? null : dados?.saldoInicial ?? null, de, ate, porMes) : []),
    [filtrados, recorte, dados, de, ate, porMes, periodoOk]
  )

  const linhas = useMemo(() => {
    const termo = busca.trim().toLowerCase()
    return filtrados.filter(i => i.data >= de && i.data <= ate && (!situacao || i.situacao === situacao) &&
      (!termo || `${i.parte} ${i.pedido_id ?? ''}`.toLowerCase().includes(termo)))
  }, [filtrados, de, ate, situacao, busca])

  const entradas = linhas.reduce((s, i) => s + (i.valor > 0 ? i.valor : 0), 0)
  const saidas = linhas.reduce((s, i) => s + (i.valor < 0 ? i.valor : 0), 0)
  const paginas = Math.max(1, Math.ceil(linhas.length / POR_PAGINA))
  const rotulo = (d: string) => (porMes ? `${d.slice(5, 7)}/${d.slice(0, 4)}` : dataBr(d).slice(0, 5))

  if (erro) return <p className="text-sm text-red-600">{erro}</p>
  if (!dados) return <p className="text-sm text-slate-400">Carregando...</p>

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">Fluxo de Caixa</h1>
        <p className="page-subtitle">Recebimentos e pagamentos por dia, com o saldo acumulado.</p>
      </div>

      {dados.completo && (
        <div className="flex flex-wrap gap-1">
          {([['fluxo', 'Fluxo de Caixa'], ['conciliado', 'Fluxo Conciliado']] as const).map(([id, nome]) => (
            <button key={id} onClick={() => setAba(id)} className={aba === id ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>{nome}</button>
          ))}
        </div>
      )}

      {dados.completo && <div className="card p-5">
        <p className="text-sm font-medium text-slate-700 mb-2">Saldo inicial</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-slate-500">Valor (R$)
            <input type="number" step="0.01" className="input mt-1 w-44" placeholder="0,00" value={saldoValor} onChange={e => setSaldoValor(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">No início do dia
            <input type="date" className="input mt-1 w-44" value={saldoData} onChange={e => setSaldoData(e.target.value)} />
          </label>
          <button onClick={salvarSaldo} className="btn-primary">Salvar saldo</button>
          <span className="text-xs text-slate-500">
            {aviso || (dados.saldoInicial
              ? `Em uso: ${brl(dados.saldoInicial.valor)} em ${dataBr(dados.saldoInicial.data)}.`
              : 'Não informado: o saldo começa em 0 no início do período.')}
          </span>
        </div>
      </div>}

      <div className="card p-5">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <label className="text-xs text-slate-500">De
            <input type="date" className="input mt-1" value={aba === 'fluxo' ? de : deC} onChange={e => (aba === 'fluxo' ? setDe : setDeC)(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Até
            <input type="date" className="input mt-1" value={aba === 'fluxo' ? ate : ateC} onChange={e => (aba === 'fluxo' ? setAte : setAteC)(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Tipo
            <select className="input mt-1" value={tipo} onChange={e => setTipo(e.target.value)}>
              <option value="">Entradas e saídas</option>
              <option value="entrada">Só entradas</option>
              <option value="saida">Só saídas</option>
            </select>
          </label>
          <label className="text-xs text-slate-500">Centro de resultado
            <select className="input mt-1" value={empresa} onChange={e => { setEmpresa(e.target.value); setCategoria('') }}>
              <option value="">Todos</option>
              {unicos(dados.itens.map(i => i.empresa)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-500">Categoria
            <select className="input mt-1" value={categoria} onChange={e => setCategoria(e.target.value)}>
              <option value="">Todas</option>
              {unicos(dados.itens.filter(i => !empresa || i.empresa === empresa).map(i => i.categoria)).map(v => <option key={v}>{v}</option>)}
            </select>
          </label>
        </div>
        {aba === 'fluxo' ? (
          <label className="flex items-center gap-2 mt-3 text-sm text-slate-700">
            <input type="checkbox" checked={comAntigos} onChange={e => setComAntigos(e.target.checked)} />
            Considerar pedidos antigos sem conta lançada (entram hoje)
          </label>
        ) : (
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
          de={deC} ate={ateC} porMes={porMes} salvar={salvar}
        />
      ) : <>
      <div className="card p-5">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <p className="text-sm font-medium text-slate-700">{recorte ? 'Movimento acumulado (com filtro, sem saldo inicial)' : 'Saldo acumulado'}</p>
          <div className="flex gap-1">
            {[false, true].map(m => (
              <button key={String(m)} onClick={() => setPorMes(m)} className={porMes === m ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
                {m ? 'Por mês' : 'Por dia'}
              </button>
            ))}
          </div>
        </div>
        {!periodoOk ? (
          <p className="text-sm text-slate-400">Escolha um período válido (até 3 anos).</p>
        ) : (
          <div style={{ width: '100%', height: 320 }}>
            <ResponsiveContainer>
              <LineChart data={pontos} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="#e5e7eb" />
                <XAxis dataKey="data" tickFormatter={rotulo} tick={{ fontSize: 12 }} minTickGap={24} />
                <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={70} />
                <Tooltip itemSorter={i => ordem(i.dataKey)} labelFormatter={d => (porMes ? rotulo(String(d)) : dataBr(String(d)))} formatter={v => brl(Number(v))} />
                <Legend itemSorter={i => ordem(i.dataKey)} />
                <ReferenceLine y={0} stroke="#8793A6" />
                {LINHAS.map(l => (
                  <Line key={l.chave} dataKey={l.chave} name={l.nome} stroke={l.cor} strokeWidth={2} dot={porMes} isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        <ul className="mt-3 space-y-1 text-xs text-slate-500">
          <li>Contas vencidas em aberto entram hoje. Pedido sem conta lançada entra no último dia do mês dele.</li>
          {(dados.antigos.saida !== 0 || dados.antigos.entrada !== 0) && (
            <li className="text-amber-700">
              {comAntigos ? 'Incluídos no fluxo, em hoje' : 'Fora do fluxo'}: pedidos de meses anteriores sem conta lançada (a pagar {brl(Math.abs(dados.antigos.saida))}, a receber {brl(dados.antigos.entrada)}).
            </li>
          )}
          {dados.semData > 0 && <li className="text-amber-700">{dados.semData} conta(s) sem vencimento nem pagamento ficaram fora.</li>}
        </ul>
      </div>

      <div className="card p-5">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <select className="input w-auto" value={situacao} onChange={e => setSituacao(e.target.value)}>
            <option value="">Todas as situações</option>
            <option>Realizado</option>
            <option>Previsto</option>
            <option>Atrasado</option>
            <option>Ajuste</option>
          </select>
          <input className="input max-w-xs" placeholder="Fornecedor, cliente ou nº do pedido" value={busca} onChange={e => setBusca(e.target.value)} />
          <span className="text-sm text-slate-600 ml-auto">
            Entradas {brl(entradas)} · Saídas {brl(Math.abs(saidas))} · Resultado {brl(entradas + saidas)}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-100">
                <th className="table-cell font-medium">Data</th>
                <th className="table-cell font-medium">Fornecedor / Cliente</th>
                <th className="table-cell font-medium">Centro de resultado</th>
                <th className="table-cell font-medium">Categoria</th>
                <th className="table-cell font-medium">Pedido</th>
                <th className="table-cell font-medium">Origem</th>
                <th className="table-cell font-medium">Situação</th>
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
                  <td className="table-cell">{i.situacao === 'Ajuste' ? 'Ajuste de saldo' : ORIGEM[i.camada]}{i.antigo && ` de ${i.antigo}`}</td>
                  <td className="table-cell">{i.situacao}</td>
                  <td className={`table-cell text-right whitespace-nowrap ${i.valor < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(i.valor)}</td>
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
      </div>
      </>}
    </div>
  )
}
