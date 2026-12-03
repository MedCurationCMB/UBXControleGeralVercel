// Ferramentas de Fluxo de Caixa do MCP contra o banco de produção (.env.local).
// UBX (projeto 1): só leitura e prévias. PROJETO DEV (projeto 2): grava saldo e ajuste de verdade e apaga o que criou.
// Uso: node scripts/teste-mcp-fluxo.mjs "<usuário>" [url do servidor já rodando, padrão http://localhost:3000]
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { SignJWT } from 'jose'
import { createClient } from '@supabase/supabase-js'

const [nome, B = 'http://localhost:3000'] = process.argv.slice(2)
if (!nome) throw new Error('uso: node scripts/teste-mcp-fluxo.mjs <usuário> [url]')
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split(/\r?\n/)
  .filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]))
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
const TABELA = 'fluxo_saldo_lancamentos'
const DEV = 2
const { data: proj } = await db.from('projetos').select('nome').eq('id', DEV).single()
assert.equal(proj?.nome, 'PROJETO DEV', 'o projeto 2 não é o PROJETO DEV: abortando')
const { data: us } = await db.from('usuarios').select('id, username').ilike('username', `%${nome}%`).eq('status_cadastro', 'Autorizado').limit(2)
assert.equal(us?.length, 1, 'usuário não encontrado ou ambíguo')
const u = us[0]

const key = new TextEncoder().encode(`${env.SESSION_SECRET}:mcp`)
const cliente = async pid => {
  const token = await new SignJWT({ uid: u.id, pid, cid: 'teste', typ: 'access' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('10m').sign(key)
  let id = 0
  return async (name, args) => {
    const r = await fetch(`${B}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
    })
    const txt = await r.text()
    assert.equal(r.status, 200, `${name} -> ${r.status} ${txt.slice(0, 200)}`)
    const res = JSON.parse(txt).result
    return { texto: res.content[0].text, erro: !!res.isError }
  }
}
const linhas = async pid => (await db.from(TABELA).select('id, tipo, data, valor, motivo, usuario').eq('projeto_id', pid).order('id')).data
let passos = 0
const passo = msg => console.log(`ok ${++passos} - ${msg}`)

// ---- UBX: só leitura e prévias ----
const ubx = await cliente(1)
const antesUbx = JSON.stringify(await linhas(1))
const fluxo = await ubx('consultar_fluxo_caixa', {})
assert.ok(!fluxo.erro, fluxo.texto); assert.match(fluxo.texto, /Entradas .* Saídas .* Resultado/)
console.log(fluxo.texto)
passo('UBX consultar_fluxo_caixa')
const compras = await ubx('consultar_compras', {})
assert.ok(!compras.erro, compras.texto); assert.match(compras.texto, /saldo livre .* a pagar/)
console.log(compras.texto.slice(0, 500))
assert.match((await ubx('consultar_fluxo_caixa', { incluir_saldo_orcamento: true })).texto, /saldo dos orçamentos/)
const vendas = await ubx('consultar_vendas', {})
assert.ok(!vendas.erro, vendas.texto); assert.match(vendas.texto, /saldo livre .* a receber/)
console.log(vendas.texto.slice(0, 500))
passo('UBX consultar_compras, consultar_vendas e linha do saldo dos orçamentos')
const conc = await ubx('consultar_fluxo_conciliado', {})
assert.ok(!conc.erro, conc.texto); assert.match(conc.texto, /Falta conciliar/)
console.log(conc.texto.slice(0, 900))
passo('UBX consultar_fluxo_conciliado')
assert.match((await ubx('informar_saldo_banco', { valor: 123 })).texto, /Nada foi feito/)
assert.match((await ubx('definir_saldo_inicial', { valor: 1, data: '2026-12-01' })).texto, /Nada foi feito/)
assert.equal(JSON.stringify(await linhas(1)), antesUbx, 'a UBX não pode mudar')
passo('UBX prévias não gravam')

// ---- PROJETO DEV: gravação real, apagada no fim ----
const dev = await cliente(DEV)
const antes = await linhas(DEV)
assert.equal(antes.length, 0, 'o DEV já tem saldo gravado: o teste não mexe, confira antes')
try {
  let r = await dev('lancar_ajuste_saldo', { valor: 10, data: '2026-12-01', motivo: 'teste sem saldo inicial', confirmar: true })
  assert.ok(r.erro && /saldo inicial/.test(r.texto), r.texto)
  passo('ajuste sem saldo inicial é recusado')
  r = await dev('definir_saldo_inicial', { valor: 1000.5, data: '2026-12-01', confirmar: true })
  assert.ok(!r.erro, r.texto)
  r = await dev('informar_saldo_banco', { valor: 1500, data: '2026-12-01', confirmar: true })
  assert.ok(!r.erro, r.texto)
  passo('saldo inicial e saldo do banco gravados')
  for (const ruim of [{ valor: 0 }, { motivo: 'x' }, { data: '2099-01-01' }, { data: '2026-11-30' }]) {
    r = await dev('lancar_ajuste_saldo', { valor: 5, data: '2026-12-01', motivo: 'teste do mcp', ...ruim })
    assert.ok(r.erro, `deveria recusar ${JSON.stringify(ruim)}: ${r.texto}`)
  }
  assert.match((await dev('lancar_ajuste_saldo', { valor: -12.34, data: '2026-12-01', motivo: 'teste do mcp' })).texto, /Nada foi feito/)
  assert.equal((await linhas(DEV)).length, 2, 'recusas e prévia não podem gravar')
  passo('recusas e prévia do ajuste não gravam')
  r = await dev('lancar_ajuste_saldo', { valor: -12.34, data: '2026-12-01', motivo: '  teste do mcp  ', confirmar: true })
  assert.ok(!r.erro, r.texto)
  const depois = await linhas(DEV)
  assert.deepEqual(depois.map(l => [l.tipo, l.data, Number(l.valor), l.motivo, l.usuario]), [
    ['saldo_inicial', '2026-12-01', 1000.5, null, u.username],
    ['saldo_banco', '2026-12-01', 1500, null, u.username],
    ['ajuste', '2026-12-01', -12.34, 'teste do mcp', u.username],
  ])
  passo('ajuste gravado com motivo e usuário')
  r = await dev('consultar_fluxo_conciliado', {})
  assert.match(r.texto, /Saldo da conta em 01\/12\/2026/); assert.match(r.texto, /teste do mcp/)
  assert.match((await dev('consultar_fluxo_caixa', { detalhar: true, agrupar: 'dia' })).texto, /Saldo inicial de R\$\s1\.000,50 em 01\/12\/2026/)
  console.log(r.texto.slice(0, 600))
  passo('consultas refletem saldo, banco e ajuste')
} finally {
  const criadas = (await linhas(DEV)).filter(l => !antes.some(a => a.id === l.id)).map(l => l.id)
  if (criadas.length) await db.from(TABELA).delete().eq('projeto_id', DEV).in('id', criadas)
  console.log(`limpeza DEV: ${criadas.length} linha(s) apagada(s); sobraram ${(await linhas(DEV)).length}`)
}
console.log(`${passos} passos ok`)
