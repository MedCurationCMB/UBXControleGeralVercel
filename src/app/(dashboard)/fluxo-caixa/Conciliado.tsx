'use client'

import { useState, useEffect, useMemo } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, ResponsiveContainer } from 'recharts'
import { serie, saldoDoSistema, type Ajuste, type Item, type SaldoInicial } from '@/lib/fluxoCaixa'
import { brl, curto, dataBr } from './formato'

export interface LinhaBanco { id: number; data: string; descricao: string; valor: number }

interface Props {
  hoje: string
  itens: Item[] // todos do projeto (saldo do sistema)
  filtrados: Item[] // já com centro, categoria e tipo (gráfico e tabela)
  linhasSemConta: LinhaBanco[]
  periodos: { de: string; ate: string }[]
  saldoInicial: SaldoInicial | null
  saldoBanco: SaldoInicial | null
  ajustes: Ajuste[]
  de: string
  ate: string
  porMes: boolean
  salvar: (corpo: { tipo: string; data: string; valor: number; motivo?: string }) => Promise<string | null>
}

const LINHAS = [
  { chave: 'realizado', nome: 'Realizado no sistema', cor: '#2a78d6' },
  { chave: 'conciliado', nome: 'Conciliado', cor: '#008300' },
]
const ordem = (dataKey: unknown) => LINHAS.findIndex(l => l.chave === dataKey)
const POR_PAGINA = 100
const mesesEntre = (de: string, ate: string) => {
  const out: string[] = []
  for (let m = de.slice(0, 7); m <= ate.slice(0, 7);) {
    out.push(m)
    const [a, n] = m.split('-').map(Number)
    m = new Date(Date.UTC(a, n, 1)).toISOString().slice(0, 7)
  }
  return out
}

export default function Conciliado(p: Props) {
  const [filtro, setFiltro] = useState<'todas' | 'sim' | 'nao' | 'banco'>('nao')
  const [pagina, setPagina] = useState(0)
  const [bancoValor, setBancoValor] = useState('')
  const [bancoData, setBancoData] = useState(p.hoje)
  const [motivo, setMotivo] = useState('')
  const [aviso, setAviso] = useState('')
  const [salvando, setSalvando] = useState(false)

  useEffect(() => { setPagina(0) }, [filtro, p.de, p.ate, p.filtrados])
  useEffect(() => {
    setBancoValor(p.saldoBanco ? String(p.saldoBanco.valor) : '')
    setBancoData(p.saldoBanco?.data ?? p.hoje)
  }, [p.saldoBanco, p.hoje])

  const ate = p.ate > p.hoje ? p.hoje : p.ate // o futuro não tem o que conciliar
  const periodoOk = !!p.de && !!ate && p.de <= ate && Date.parse(ate) - Date.parse(p.de) <= 1100 * 864e5
  const realizadas = useMemo(() => p.filtrados.filter(i => i.situacao === 'Realizado'), [p.filtrados])

  const pontos = useMemo(() => {
    if (!periodoOk) return []
    const noBanco = realizadas.filter(i => i.conciliado && i.data >= p.de).map(i => ({ ...i, data: i.conciliado! }))
    const conc = serie(noBanco, null, p.de, ate, p.porMes)
    return serie(realizadas, null, p.de, ate, p.porMes).map((r, n) => ({ data: r.data, realizado: r.lancado, conciliado: conc[n].lancado }))
  }, [periodoOk, realizadas, p.de, ate, p.porMes])

  const noPeriodo = (d: string) => d >= p.de && d <= ate
  const contas = realizadas.filter(i => noPeriodo(i.data) && (filtro === 'todas' || !!i.conciliado === (filtro === 'sim')))
  const banco = p.linhasSemConta.filter(l => noPeriodo(l.data))
  const total = filtro === 'banco' ? banco.length : contas.length
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA))
  const faixa = <T,>(v: T[]) => v.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA)
  const fim = pontos.at(-1)
  const semExtrato = periodoOk
    ? mesesEntre(p.de, ate).filter(m => !p.periodos.some(x => x.de.slice(0, 7) <= m && x.ate.slice(0, 7) >= m))
    : []

  // Comparação com o banco: sempre o projeto inteiro, sem filtros
  const ref = p.saldoBanco
  const sistema = ref ? saldoDoSistema(p.itens, p.saldoInicial, ref.data) : 0
  const diferenca = ref ? Math.round((ref.valor - sistema) * 100) / 100 : 0
  const podeAjustar = !!ref && !!p.saldoInicial && p.saldoInicial.data <= ref.data // o ajuste não pode ser apagado
  const aberto = (d: string) => !!ref && d >= (p.saldoInicial?.data ?? '') && d <= ref.data
  const contasAbertas = p.itens.filter(i => i.situacao === 'Realizado' && !i.conciliado && aberto(i.data))
  const bancoAberto = p.linhasSemConta.filter(l => aberto(l.data))
  const soma = (v: { valor: number }[]) => v.reduce((s, i) => s + i.valor, 0)

  const gravar = async (corpo: Parameters<Props['salvar']>[0], ok: string) => {
    setSalvando(true)
    setAviso('')
    const erro = await p.salvar(corpo)
    setSalvando(false)
    setAviso(erro ?? ok)
    if (!erro) setMotivo('')
  }

  return (
    <div className="space-y-5">
      <div className="card p-5 space-y-4">
        <p className="text-sm font-medium text-slate-700">Saldo da conta</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-slate-500">Saldo no banco (R$)
            <input type="number" step="0.01" className="input mt-1 w-44" value={bancoValor} onChange={e => setBancoValor(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">No fim do dia
            <input type="date" className="input mt-1 w-44" max={p.hoje} value={bancoData} onChange={e => setBancoData(e.target.value)} />
          </label>
          <button className="btn-primary" disabled={salvando || bancoValor === ''}
            onClick={() => gravar({ tipo: 'saldo_banco', data: bancoData, valor: Number(bancoValor) }, 'Saldo do banco salvo.')}>
            Salvar saldo do banco
          </button>
        </div>

        {!ref ? (
          <p className="text-sm text-slate-500">Informe o saldo do banco para comparar com o sistema.</p>
        ) : (
          <>
            {!podeAjustar && <p className="text-sm text-amber-700">{p.saldoInicial ? 'O saldo inicial é de uma data posterior à do saldo do banco' : 'Sem saldo inicial informado: o sistema parte de 0'}. Informe em Projetos e Acessos um saldo inicial com data anterior para poder ajustar.</p>}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {([['Saldo no sistema', sistema], ['Saldo no banco', ref.valor], ['Diferença (banco − sistema)', diferenca]] as const).map(([nome, v]) => (
                <div key={nome} className="border border-slate-200 rounded-lg p-3">
                  <p className="text-xs text-slate-500">{nome} em {dataBr(ref.data)}</p>
                  <p className="text-lg font-semibold text-slate-800">{brl(v)}</p>
                </div>
              ))}
            </div>
            <p className="text-xs text-slate-500">
              Ainda sem conciliar até essa data: {contasAbertas.length} conta(s) paga(s)/recebida(s) no sistema ({brl(soma(contasAbertas))}) e {bancoAberto.length} linha(s) do extrato sem conta ({brl(soma(bancoAberto))}).
            </p>
            {podeAjustar && diferenca !== 0 && (
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-xs text-slate-500 flex-1 min-w-60">Motivo do ajuste
                  <input className="input mt-1" value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Ex.: tarifa bancária não lançada" />
                </label>
                <button className="btn-secondary" disabled={salvando || motivo.trim().length < 5}
                  onClick={() => {
                    if (window.confirm(`Lançar ajuste de ${brl(diferenca)} em ${dataBr(ref.data)}? Ele não pode ser apagado.`)) {
                      gravar({ tipo: 'ajuste', data: ref.data, valor: diferenca, motivo }, 'Ajuste lançado.')
                    }
                  }}>
                  Lançar ajuste de {brl(diferenca)}
                </button>
              </div>
            )}
            <p className="text-xs text-slate-500">Se a diferença for uma conta que falta no sistema, lance a conta em vez de ajustar.</p>
          </>
        )}
        {aviso && <p className="text-sm text-slate-600">{aviso}</p>}

        {p.ajustes.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-100">
                  <th className="table-cell font-medium">Data do ajuste</th>
                  <th className="table-cell font-medium">Motivo</th>
                  <th className="table-cell font-medium">Quem lançou</th>
                  <th className="table-cell font-medium text-right">Valor</th>
                </tr>
              </thead>
              <tbody>
                {p.ajustes.map(a => (
                  <tr key={a.criado_em} className="table-row">
                    <td className="table-cell">{dataBr(a.data)}</td>
                    <td className="table-cell">{a.motivo}</td>
                    <td className="table-cell">{a.usuario} em {new Date(a.criado_em).toLocaleDateString('pt-BR')}</td>
                    <td className="table-cell text-right whitespace-nowrap">{brl(a.valor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card p-5">
        <p className="text-sm font-medium text-slate-700 mb-1">Movimento acumulado: realizado x conciliado</p>
        {fim && (
          <p className="text-sm text-slate-600 mb-3">
            Realizado {brl(fim.realizado)} · Conciliado {brl(fim.conciliado)} · Falta conciliar {brl(fim.realizado - fim.conciliado)}
          </p>
        )}
        {!periodoOk ? (
          <p className="text-sm text-slate-400">Escolha um período válido, que comece até hoje (até 3 anos).</p>
        ) : (
          <div style={{ width: '100%', height: 320 }}>
            <ResponsiveContainer>
              <LineChart data={pontos} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="#e5e7eb" />
                <XAxis dataKey="data" tickFormatter={d => (p.porMes ? `${d.slice(5, 7)}/${d.slice(0, 4)}` : dataBr(d).slice(0, 5))} tick={{ fontSize: 12 }} minTickGap={24} />
                <YAxis tickFormatter={v => curto(Number(v))} tick={{ fontSize: 11 }} width={70} />
                <Tooltip itemSorter={i => ordem(i.dataKey)} labelFormatter={d => dataBr(String(d))} formatter={v => brl(Number(v))} />
                <Legend itemSorter={i => ordem(i.dataKey)} />
                <ReferenceLine y={0} stroke="#8793A6" />
                {LINHAS.map(l => (
                  <Line key={l.chave} dataKey={l.chave} name={l.nome} stroke={l.cor} strokeWidth={2} dot={p.porMes} isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        {semExtrato.length > 0 && (
          <p className="mt-3 text-xs text-amber-700">
            Sem extrato importado em {semExtrato.map(m => `${m.slice(5)}/${m.slice(0, 4)}`).join(', ')}: nesses meses a diferença é falta de extrato.
          </p>
        )}
      </div>

      <div className="card p-5">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <select className="input w-auto" value={filtro} onChange={e => setFiltro(e.target.value as typeof filtro)}>
            <option value="nao">Contas não conciliadas</option>
            <option value="sim">Contas conciliadas</option>
            <option value="todas">Todas as contas realizadas</option>
            <option value="banco">Linhas do extrato sem conta</option>
          </select>
          <span className="text-sm text-slate-600 ml-auto">{total} linha(s) · {brl(soma(filtro === 'banco' ? banco : contas))}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-100">
                <th className="table-cell font-medium">Data</th>
                <th className="table-cell font-medium">{filtro === 'banco' ? 'Descrição no banco' : 'Fornecedor / Cliente'}</th>
                {filtro !== 'banco' && <>
                  <th className="table-cell font-medium">Centro de resultado</th>
                  <th className="table-cell font-medium">Pedido</th>
                  <th className="table-cell font-medium">Conciliado no banco em</th>
                </>}
                <th className="table-cell font-medium text-right">Valor</th>
              </tr>
            </thead>
            <tbody>
              {total === 0 && <tr><td colSpan={6} className="table-cell text-center text-slate-400 py-6">Nada no período.</td></tr>}
              {filtro === 'banco'
                ? faixa(banco).map(l => (
                  <tr key={l.id} className="table-row">
                    <td className="table-cell whitespace-nowrap">{dataBr(l.data)}</td>
                    <td className="table-cell">{l.descricao}</td>
                    <td className={`table-cell text-right whitespace-nowrap ${l.valor < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(l.valor)}</td>
                  </tr>
                ))
                : faixa(contas).map((i, n) => (
                  <tr key={pagina * POR_PAGINA + n} className="table-row">
                    <td className="table-cell whitespace-nowrap">{dataBr(i.data)}</td>
                    <td className="table-cell">{i.parte}</td>
                    <td className="table-cell">{i.empresa}</td>
                    <td className="table-cell">{i.pedido_id ? `#${i.pedido_id}` : '—'}</td>
                    <td className="table-cell">{i.conciliado ? dataBr(i.conciliado) : 'Não'}</td>
                    <td className={`table-cell text-right whitespace-nowrap ${i.valor < 0 ? 'text-red-600' : 'text-green-700'}`}>{brl(i.valor)}</td>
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
