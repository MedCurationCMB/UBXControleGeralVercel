// Regras do status do pedido (docs/sql/2026-12-04-status-pedido.sql) no PROJETO DEV (id 2) do banco de produção.
// Grava de verdade só no DEV e apaga tudo no fim. Uso: node scripts/teste-status-pedido.mjs ["<usuário>" [url]]  (com usuário, testa também as ferramentas do MCP no servidor rodando)
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { SignJWT } from 'jose'

const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split(/\r?\n/)
  .filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
const DEV = 2
const { data: proj } = await db.from('projetos').select('nome').eq('id', DEV).single()
assert.equal(proj?.nome, 'PROJETO DEV', 'o projeto 2 não é o PROJETO DEV: abortando')

const LADOS = {
  pagamentos: { pedido: 'pedidos_solicitados', fluxo: 'pedidos_solicitados_fluxo', contas: 'controle_pagamentos', status: 'status_pagamento', parte: 'fornecedor', partes: 'fornecedores' },
  recebimentos: { pedido: 'pedidos_solicitados_receita', fluxo: 'pedidos_solicitados_fluxo_receita', contas: 'controle_recebimento', status: 'status_recebimento', parte: 'cliente', partes: 'clientes' },
}
const ok = async q => { const { data, error } = await q; assert.ifError(error); return data }
const falha = async (q, trecho) => { const { error } = await q; assert.ok(error && trecho.test(error.message), `esperava erro ${trecho}, veio: ${error?.message ?? 'sem erro'}`) }
let passos = 0
const passo = m => console.log(`ok ${++passos} - ${m}`)
const criados = []
const orcamentos = [] // linhas de orçamento temporárias

async function criar(modulo, valor, mes, ano, comParcela = true) {
  const t = LADOS[modulo]
  const [{ nome: parte }] = await ok(db.from(t.partes).select('nome').eq('projeto_id', DEV).limit(1))
  const base = { projeto_id: DEV, empresa: 'Rhuan Financeiro', categoria: 'Financeiro', [t.parte]: parte }
  const p = await ok(db.from(t.pedido).insert({ ...base, valor_pedido: valor, status: 'Aguardando Autorização', observacao: 'TESTE STATUS', data_solicitacao: '2026-12-04' }).select('id').single())
  criados.push([modulo, p.id])
  if (comParcela) await ok(db.from(t.fluxo).insert({ ...base, pedido_id: p.id, mes, ano, valor_referente: valor, status: 'Aguardando Autorização' }))
  await ok(db.from(t.pedido).update({ status: 'Autorizado' }).eq('id', p.id))
  return p.id
}
const ler = async (modulo, id) => {
  const t = LADOS[modulo]
  const p = await ok(db.from(t.pedido).select('status, cancelado, finalizado_em, finalizado_por').eq('id', id).single())
  const f = await ok(db.from(t.fluxo).select('finalizado_sem_lancar').eq('pedido_id', id))
  return { ...p, sobra: f.reduce((s, x) => s + Number(x.finalizado_sem_lancar), 0) }
}
const conta = (modulo, id, valor) => db.from(LADOS[modulo].contas).insert({ pedido_id: id, valor_pagar: valor, [LADOS[modulo].status]: 1 }).select('id').single()
const pagar = (modulo, cid, valor) => ok(db.from(LADOS[modulo].contas).update({ [LADOS[modulo].status]: 3, valor_pagamento: valor, data_pagamento: '2026-12-04' }).eq('id', cid))
const desfazer = (modulo, cid) => ok(db.from(LADOS[modulo].contas).update({ [LADOS[modulo].status]: 1, valor_pagamento: null, data_pagamento: null }).eq('id', cid))
const acao = (nome, modulo, id, motivo = 'teste automatizado') => db.rpc(nome, { p_modulo: modulo, p_pedido: id, p_usuario: 'teste', p_motivo: motivo })

try {
  for (const modulo of ['pagamentos', 'recebimentos']) {
    // finalizar manual: sobra por parcela, bloqueios e reabertura
    const id = await criar(modulo, 100, 12, 2026)
    const c1 = await ok(conta(modulo, id, 40))
    await pagar(modulo, c1.id, 40)
    assert.equal((await ler(modulo, id)).finalizado_em, null)
    await falha(acao('pedido_finalizar', modulo, id, 'x'), /motivo/i)
    await ok(acao('pedido_finalizar', modulo, id))
    let p = await ler(modulo, id)
    assert.ok(p.finalizado_em); assert.equal(p.sobra, 60); assert.equal(p.status, 'Autorizado')
    await falha(conta(modulo, id, 10), /finalizado/i)
    await falha(db.from(LADOS[modulo].contas).update({ valor_pagar: 50 }).eq('id', c1.id), /finalizado/i)
    passo(`${modulo}: finaliza com sobra 60; não aceita conta nova nem aumento`)

    const { data: cfg } = await db.from('config').select('valor').eq('projeto_id', DEV).eq('chave', modulo === 'pagamentos' ? 'fluxo_sistema' : 'fluxo_sistema_receita').single()
    const { data: orc } = await db.from(modulo === 'pagamentos' ? 'controle_orcamento' : 'controle_orcamento_receita').select('saldo').eq('projeto_id', DEV).eq('empresa', 'Rhuan Financeiro').eq('categoria', 'Financeiro').eq('mes', 12).eq('ano', 2026).maybeSingle()
    if (['1', '4'].includes(cfg.valor) && Number(orc?.saldo ?? 0) < 60) {
      await falha(acao('pedido_reabrir', modulo, id), /saldo de orçamento/i)
      passo(`${modulo}: com trava e sem saldo no mês, não reabre`)
    } else {
      await ok(acao('pedido_reabrir', modulo, id))
      p = await ler(modulo, id); assert.equal(p.finalizado_em, null); assert.equal(p.sobra, 0)
      await ok(acao('pedido_finalizar', modulo, id))
      passo(`${modulo}: reabre (fluxo ${cfg.valor}) e a sobra volta`)
    }
    await ok(db.from(LADOS[modulo].contas).delete().eq('id', c1.id))
    p = await ler(modulo, id); assert.equal(p.finalizado_em, null); assert.equal(p.sobra, 0)
    passo(`${modulo}: excluir conta reabre sozinho`)

    // automático: tudo lançado e pago; desfazer pagamento reabre
    const a1 = await ok(conta(modulo, id, 60))
    const a2 = await ok(conta(modulo, id, 40))
    await pagar(modulo, a1.id, 60)
    assert.equal((await ler(modulo, id)).finalizado_em, null)
    await pagar(modulo, a2.id, 40)
    p = await ler(modulo, id); assert.ok(p.finalizado_em); assert.equal(p.finalizado_por, 'sistema'); assert.equal(p.sobra, 0)
    passo(`${modulo}: finaliza sozinho quando tudo está lançado e pago`)
    await desfazer(modulo, a2.id)
    assert.equal((await ler(modulo, id)).finalizado_em, null)
    passo(`${modulo}: desfazer pagamento reabre`)

    // desautorizar
    await falha(acao('pedido_desautorizar', modulo, id), /paga/i)
    await desfazer(modulo, a1.id)
    const apagadas = await ok(acao('pedido_desautorizar', modulo, id))
    assert.equal(apagadas, 2)
    p = await ler(modulo, id); assert.equal(p.status, 'Aguardando Autorização')
    assert.equal((await ok(db.from(LADOS[modulo].contas).select('id').eq('pedido_id', id))).length, 0)
    passo(`${modulo}: desautoriza (recusa com paga; apaga as abertas)`)

    // conta só em pedido autorizado; a que já existia continua podendo ser paga
    await falha(conta(modulo, id, 10), /não está autorizado/i)
    const antigo = await criar(modulo, 50, 10, 2026) // outro mês: segue em aberto e não pode pesar nas contas de 11 e 12
    const velha = await ok(conta(modulo, antigo, 50))
    await ok(db.from(LADOS[modulo].pedido).update({ status: 'Aguardando Autorização' }).eq('id', antigo))
    await pagar(modulo, velha.id, 50)
    await falha(conta(modulo, antigo, 1), /não está autorizado/i)
    passo(`${modulo}: pedido não autorizado não recebe conta; a antiga ainda é paga`)

    // cancelar um finalizado limpa a finalização
    await ok(db.from(LADOS[modulo].pedido).update({ status: 'Autorizado' }).eq('id', id))
    await ok(acao('pedido_finalizar', modulo, id))
    await ok(db.from(LADOS[modulo].pedido).update({ cancelado: true, status: 'Cancelado' }).eq('id', id))
    p = await ler(modulo, id); assert.equal(p.finalizado_em, null); assert.equal(p.cancelado, true)
    passo(`${modulo}: cancelar limpa a finalização`)

    const hist = await ok(db.from('pedido_status_historico').select('de, para').eq('modulo', modulo).eq('pedido_id', id))
    assert.ok(hist.length >= 5, `histórico: ${hist.length}`)
  }
  // reabrir dando certo: mês passado (não confere saldo) e mês atual com orçamento suficiente
  for (const [modulo, tabOrc] of [['pagamentos', 'controle_orcamento'], ['recebimentos', 'controle_orcamento_receita']]) {
    const chave = { projeto_id: DEV, empresa: 'Rhuan Financeiro', categoria: 'Financeiro', ano: 2026 }
    assert.equal((await ok(db.from(tabOrc).select('id').match({ ...chave, mes: 12 }))).length, 0, 'o DEV já tem orçamento em 12/2026: confira antes')
    const orc = await ok(db.from(tabOrc).insert({ ...chave, mes: 12, valor_orcamento: 1000 }).select('id').single())
    orcamentos.push([tabOrc, orc.id])
    const consumido = async () => Number((await ok(db.from(tabOrc).select('valor_pedidos_solicitados').eq('id', orc.id).single())).valor_pedidos_solicitados)
    for (const mes of [11, 12]) {
      const id = await criar(modulo, 100, mes, 2026)
      if (mes === 12) assert.equal(await consumido(), 100)
      await ok(acao('pedido_finalizar', modulo, id))
      assert.equal((await ler(modulo, id)).sobra, 100)
      if (mes === 12) assert.equal(await consumido(), 0)
      await ok(acao('pedido_reabrir', modulo, id))
      const p = await ler(modulo, id); assert.equal(p.finalizado_em, null); assert.equal(p.sobra, 0)
      if (mes === 12) assert.equal(await consumido(), 100)
      const hist = await ok(db.from('pedido_status_historico').select('para').eq('modulo', modulo).eq('pedido_id', id).order('id'))
      assert.deepEqual(hist.map(h => h.para), ['Finalizado', 'Autorizado'])
    }
    passo(`${modulo}: reabrir dá certo (mês passado e mês com saldo) e o orçamento acompanha`)

    // saldo único (docs/sql/2026-12-04-saldo-unico.sql): sem parcela consome pelo valor e a conta leva para o mês do vencimento
    const base = await consumido()
    const direto = await criar(modulo, 70, 12, 2026, false)
    assert.equal(await consumido(), base + 70)
    const cd = await ok(conta(modulo, direto, 30))
    assert.equal(await consumido(), base + 70)
    await ok(db.from(LADOS[modulo].contas).update({ data_vencimento: '2027-01-10' }).eq('id', cd.id))
    assert.equal(await consumido(), base)
    await ok(db.from(LADOS[modulo].contas).delete().eq('id', cd.id))
    assert.equal(await consumido(), base + 70)
    passo(`${modulo}: pedido sem parcela consome verba e acompanha o vencimento da conta`)
    // conta acima das parcelas consome a diferença
    const curto = await criar(modulo, 100, 12, 2026)
    await ok(db.from(LADOS[modulo].fluxo).update({ valor_referente: 60 }).eq('pedido_id', curto))
    const antes = await consumido()
    await ok(conta(modulo, curto, 80))
    assert.equal(await consumido(), antes + 20)
    passo(`${modulo}: conta acima da parcela consome o excesso`)
  }

  const [nome, url = 'http://localhost:3000'] = process.argv.slice(2)
  if (nome) {
    const us = await ok(db.from('usuarios').select('id').ilike('username', `%${nome}%`).eq('status_cadastro', 'Autorizado').limit(2))
    assert.equal(us.length, 1, 'usuário não encontrado ou ambíguo')
    const token = await new SignJWT({ uid: us[0].id, pid: DEV, cid: 'teste', typ: 'access' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('10m')
      .sign(new TextEncoder().encode(`${env.SESSION_SECRET}:mcp`))
    const mcp = async (name, args) => {
      const r = await fetch(`${url}/api/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
      const res = JSON.parse(await r.text()).result
      return { texto: res.content[0].text, erro: !!res.isError }
    }
    const id = await criar('pagamentos', 50, 12, 2026)
    const args = { modulo: 'pagamentos', pedido_ids: [id], motivo: 'teste do mcp' }
    assert.match((await mcp('finalizar_pedido', args)).texto, /Nada foi feito/)
    assert.equal((await ler('pagamentos', id)).finalizado_em, null)
    assert.ok((await mcp('finalizar_pedido', { ...args, motivo: 'x', confirmar: true })).erro)
    let r = await mcp('finalizar_pedido', { ...args, confirmar: true })
    assert.ok(!r.erro, r.texto); assert.equal((await ler('pagamentos', id)).sobra, 50)
    assert.match((await mcp('ver_pedido', { modulo: 'pagamentos', id })).texto, /Finalizado/)
    passo('MCP finalizar_pedido: prévia não grava, confirma e ver_pedido mostra Finalizado')
    r = await mcp('desautorizar_pedido', { ...args, confirmar: true })
    assert.ok(r.erro, `finalizado não pode ser desautorizado: ${r.texto}`)
    r = await mcp('reabrir_pedido', { ...args, confirmar: true })
    console.log(`reabrir pelo MCP: ${r.texto}`)
    if (r.erro) {
      assert.match(r.texto, /saldo de orçamento/i)
      await ok(db.from(LADOS.pagamentos.contas).delete().eq('pedido_id', id)) // sem conta: segue finalizado
      assert.match((await mcp('reabrir_pedido', { ...args, pedido_ids: [999999999], confirmar: true })).texto, /não encontrado/i)
    }
    passo('MCP desautorizar recusa finalizado; reabrir responde pela regra do banco')
    const outro = await criar('recebimentos', 30, 12, 2026)
    r = await mcp('desautorizar_pedido', { modulo: 'recebimentos', pedido_ids: [outro], motivo: 'teste do mcp', confirmar: true })
    assert.ok(!r.erro, r.texto); assert.equal((await ler('recebimentos', outro)).status, 'Aguardando Autorização')
    passo('MCP desautorizar_pedido volta para Aguardando Autorização')
  }

  // o navegador (chave pública) não executa as funções
  const publico = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  await falha(publico.rpc('pedido_finalizar', { p_modulo: 'pagamentos', p_pedido: 1, p_usuario: 'x', p_motivo: 'teste publico' }), /permission denied|not find/i)
  passo('funções não são executáveis com a chave pública')
} finally {
  for (const [modulo, id] of criados) {
    const t = LADOS[modulo]
    await db.from(t.pedido).update({ cancelado: false, status: 'Aguardando Autorização' }).eq('id', id)
    await db.from(t.contas).delete().eq('pedido_id', id)
    await db.from(t.fluxo).delete().eq('pedido_id', id)
    await db.from('pedido_status_historico').delete().eq('modulo', modulo).eq('pedido_id', id)
    const { error } = await db.from(t.pedido).delete().eq('id', id)
    console.log(`limpeza ${modulo} #${id}: ${error ? error.message : 'apagado'}`)
  }
  for (const [tab, id] of orcamentos) await db.from(tab).delete().eq('projeto_id', DEV).eq('id', id)
}
console.log(`${passos} passos ok`)
