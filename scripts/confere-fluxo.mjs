// Critério de aceite do Fluxo de Caixa nos dados reais (.env.local), SÓ LEITURA, em cada projeto:
// contas em aberto da lista = linha de saldo = Pagamentos/Recebimentos (todos os meses), e em cada mês
// livre + em aprovação + a lançar + a pagar + pago = orçado + acima + sem orçamento.
// Uso: node scripts/confere-fluxo.mjs "<usuário owner>"
import { readFileSync, existsSync } from 'node:fs'
import { register } from 'node:module'
import { createClient } from '@supabase/supabase-js'

for (const l of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  if (/^[A-Z_]+=/.test(l)) process.env[l.slice(0, l.indexOf('='))] = l.slice(l.indexOf('=') + 1).trim()
}
// resolve o alias @/ do projeto, para carregar o mesmo código das telas
const raiz = new URL('../src/', import.meta.url).href
register(`data:text/javascript,${encodeURIComponent(`
  import { existsSync } from 'node:fs'
  export async function resolve(spec, ctx, next) {
    if (spec.startsWith('@/')) {
      const url = new URL(spec.slice(2), ${JSON.stringify(raiz)})
      for (const f of [url.href + '.ts', url.href + '/index.ts']) if (existsSync(new URL(f))) return next(f, ctx)
    }
    return next(spec, ctx)
  }`)}`)

const { carregarFluxo } = await import('@/lib/fluxoCaixaDados')
const { estadosPorMes, consumoPorCelula, ESTADOS } = await import('@/lib/fluxoCaixa')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const [nome] = process.argv.slice(2)
const { data: us } = await db.from('usuarios').select('id, username').ilike('username', `%${nome}%`).eq('hierarquia', 'owner').limit(2)
if (us?.length !== 1) throw new Error('informe um usuário owner')
const { data: projetos } = await db.from('projetos').select('id, nome').eq('ativo', true).order('id')
const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const soma = v => Math.round(v.reduce((s, x) => s + x, 0) * 100) / 100
const paga = c => c.status === 3 || c.valor_pagamento != null

async function listaEmAberto(tabela, pid, status) {
  const out = []
  for (let de = 0; ; de += 1000) {
    const { data, error } = await db.from(tabela).select(`valor_pagar, valor_pagamento, ${status}`).eq('projeto_id', pid).order('id').range(de, de + 999)
    if (error) throw new Error(error.message)
    out.push(...data)
    if (data.length < 1000) return out.filter(c => !(c[status] === 3 || c.valor_pagamento != null))
  }
}

let falhas = 0
for (const p of projetos) {
  const d = await carregarFluxo({ userId: us[0].id, projetoId: p.id, hierarquia: 'owner', username: us[0].username })
  console.log(`\n== ${p.nome} (sem pedido: pagar ${d.semPedido.pagar}, receber ${d.semPedido.receber})`)
  for (const [lado, tabela, status, tipo] of [['pagar', 'controle_pagamentos', 'status_pagamento', 'saida'], ['receber', 'controle_recebimento', 'status_recebimento', 'entrada']]) {
    const lista = await listaEmAberto(tabela, p.id, status)
    const { contas, linhas } = d.lados[lado]
    const encerradas = soma(contas.filter(c => !paga(c) && c.pedido_encerrado).map(c => Number(c.valor_pagar)))
    const linhaSaldo = soma(d.itens.filter(i => i.tipo === tipo && i.camada === 'lancado' && (i.situacao === 'Previsto' || i.situacao === 'Atrasado')).map(i => Math.abs(i.valor)))
    const meses = linhas.map(l => `${l.ano}-${String(l.mes).padStart(2, '0')}`).concat((lado === 'pagar' ? d.orcamento : d.orcamentoVendas).map(o => o.mes)).sort()
    // todos os meses, em blocos de 60
    const todos = []
    for (let m = meses[0]; m && m <= meses.at(-1);) {
      const [a, n] = m.split('-').map(Number)
      const bloco = Array.from({ length: 60 }, (_, k) => new Date(Date.UTC(a, n - 1 + k, 1)).toISOString().slice(0, 7)).filter(x => x <= meses.at(-1))
      todos.push(...estadosPorMes(contas, linhas, lado === 'pagar' ? d.orcamento : d.orcamentoVendas, bloco))
      m = new Date(Date.UTC(a, n - 1 + 60, 1)).toISOString().slice(0, 7)
    }
    const recorte = soma(todos.map(m => m.aPagar))
    const total = soma(lista.map(c => Number(c.valor_pagar)))
    const furos = todos.filter(m => Math.abs(soma(ESTADOS.map(e => m[e])) - (m.orcado + m.acima + m.semOrcamento)) > 0.02)
    const okLinha = Math.abs(linhaSaldo + d.semData.valor * 0 - total) < 0.02
    console.log(`${lado}: lista em aberto ${brl(total)} (${lista.length}) | linha de saldo ${brl(linhaSaldo)} | recortes (a pagar de todos os meses) ${brl(recorte)}${encerradas ? ` | de pedido encerrado ${brl(encerradas)}` : ''}`)
    console.log(`  linha = lista: ${okLinha ? 'ok' : `DIFERE ${brl(linhaSaldo - total)}`} | recortes = lista: ${Math.abs(recorte - total) < 0.02 ? 'ok' : `DIFERE ${brl(recorte - total)}`} | identidade por mês: ${furos.length ? `FURA em ${furos.map(m => m.mes).join(', ')}` : `ok em ${todos.length} meses`}`)
    // pedido que entra pelas parcelas não pode ter a conta somada de novo
    const pelasParcelas = new Set(linhas.filter(l => !l.direto).map(l => l.pedido_id))
    const dobradas = linhas.filter(l => l.direto && pelasParcelas.has(l.pedido_id))
    if (dobradas.length) console.log(`  CONTADAS DUAS VEZES: ${dobradas.length} linha(s), ${brl(soma(dobradas.map(l => l.valor)))}`)
    if (!okLinha || furos.length || dobradas.length) falhas++
    // mesmo saldo na tela de Orçamento e na verificação de verba (docs/sql/2026-12-04-saldo-unico.sql)
    const uso = consumoPorCelula(contas, linhas)
    const reserva = new Map((lado === 'pagar' ? d.orcamento : d.orcamentoVendas).map(o => [`${o.empresa}|${o.categoria}|${o.mes}`, o.reserva ?? 0]))
    let diferem = 0
    for (let de = 0; ; de += 1000) {
      const { data, error } = await db.from(lado === 'pagar' ? 'controle_orcamento' : 'controle_orcamento_receita')
        .select('empresa, categoria, mes, ano, valor_pedidos_solicitados').eq('projeto_id', p.id).order('id').range(de, de + 999)
      if (error) throw new Error(error.message)
      for (const o of data) {
        const k = `${o.empresa}|${o.categoria}|${o.ano}-${String(o.mes).padStart(2, '0')}`
        if (Math.abs((uso.get(k)?.valor ?? 0) + (reserva.get(k) ?? 0) - Number(o.valor_pedidos_solicitados)) > 0.005) diferem++
      }
      if (data.length < 1000) break
    }
    console.log(`  saldo do banco = saldo do fluxo: ${diferem ? `DIFERE em ${diferem} célula(s)` : 'ok'}`)
    if (diferem) falhas++
  }
  if (d.semData.qtd) console.log(`fora por falta de data: ${d.semData.qtd} conta(s), ${brl(d.semData.valor)}`)
}
console.log(`\n${falhas ? `${falhas} falha(s)` : 'linha e identidade conferem'}`)
