// node scripts/teste-fluxo-caixa.mts  (datas, sinais, pedido sem conta e saldo acumulado)
import assert from 'node:assert/strict'
import { itensDasContas, itensDosPedidos, itensDosAjustes, saldoDoSistema, mesesSemExtrato, serie, type Conta, type LinhaPedido } from '../src/lib/fluxoCaixa.ts'

const hoje = '2026-12-10'
const conta = (o: Partial<Conta>): Conta => ({
  pedido_id: 1, data_vencimento: '2026-12-20', data_pagamento: null, valor_pagar: 100, valor_pagamento: null,
  status: 1, parte: 'F', empresa: 'X', categoria: 'Y', pedido_encerrado: false, ...o,
})

const c = itensDasContas('saida', [
  conta({}),
  conta({ data_vencimento: '2026-12-01' }), // vencida em aberto: hoje
  conta({ status: 3, valor_pagamento: 90, data_pagamento: '2026-12-02' }),
  conta({ status: 3, valor_pagamento: 80, data_vencimento: '2026-12-03' }), // paga sem data: vencimento
  conta({ data_vencimento: null }),
  conta({ pedido_encerrado: true }), // aberta de pedido cancelado: fora
], hoje)
assert.deepEqual(c.itens.map(i => [i.data, i.valor, i.situacao]), [
  ['2026-12-20', -100, 'Previsto'], ['2026-12-10', -100, 'Atrasado'],
  ['2026-12-02', -90, 'Realizado'], ['2026-12-03', -80, 'Realizado'],
])
assert.equal(c.semData, 1)

const linha = (o: Partial<LinhaPedido>): LinhaPedido => ({
  pedido_id: 2, mes: 12, ano: 2026, valor: 500, status: 'Autorizado', parte: 'C', empresa: 'X', categoria: 'Y', ...o,
})
const p = itensDosPedidos('entrada', [
  linha({}),
  linha({ pedido_id: 3, status: 'Aguardando Autorização', mes: 2, ano: 2027, valor: 50 }),
  linha({ pedido_id: 1 }), // já tem conta: não soma de novo
  linha({ pedido_id: 4, mes: 11, valor: 70 }), // mês que já passou
], new Set([1]), hoje)
assert.deepEqual(p.itens.map(i => [i.data, i.valor, i.camada, i.antigo]), [
  ['2026-12-31', 500, 'autorizado', undefined], ['2027-02-28', 50, 'pendente', undefined],
  ['2026-12-10', 70, 'autorizado', '11/2026'], // antigo: marcado e datado de hoje
])
assert.equal(p.antigos, 70)

// padrão da tela: sem os antigos
const itens = [...c.itens, ...p.itens].filter(i => !i.antigo)
const s = serie(itens, null, '2026-12-01', '2026-12-31', false)
assert.equal(s.length, 31)
assert.deepEqual(s.at(-1), { data: '2026-12-31', lancado: -370, autorizado: 130, pendente: 130 })
// saldo informado: soma só a partir da data dele; o que veio entre a data do saldo e o início do período entra no ponto de partida
assert.equal(serie(itens, { valor: 1000, data: '2026-12-03' }, '2026-12-01', '2026-12-31', false)[0].data, '2026-12-03')
assert.equal(serie(itens, { valor: 1000, data: '2026-12-03' }, '2026-12-10', '2026-12-31', false)[0].lancado, 820)
const meses = serie(itens, null, '2026-12-01', '2027-02-28', true)
assert.deepEqual(meses.map(m => [m.data, m.pendente]), [['2026-12-31', 130], ['2027-01-31', 130], ['2027-02-28', 180]])

// conciliado: só conta realizada com linha do extrato; ajuste entra no saldo do sistema
const k = itensDasContas('saida', [
  conta({ status: 3, valor_pagamento: 90, data_pagamento: '2026-12-02', conciliado: '2026-12-03' }),
  conta({ status: 3, valor_pagamento: 10, data_pagamento: '2026-12-04' }),
  conta({ conciliado: '2026-12-03' }), // em aberto: não é conciliado
], hoje).itens
assert.deepEqual(k.map(i => i.conciliado), ['2026-12-03', undefined, undefined])
const comAjuste = [...k, ...itensDosAjustes([{ data: '2026-12-05', valor: -7.5, motivo: 'tarifa', usuario: 'a', criado_em: '' }])]
assert.equal(saldoDoSistema(comAjuste, { valor: 1000, data: '2026-12-01' }, '2026-12-31'), 892.5) // a conta em aberto fica fora
assert.equal(saldoDoSistema(comAjuste, { valor: 1000, data: '2026-12-03' }, '2026-12-04'), 990)
assert.equal(saldoDoSistema(comAjuste, null, '2026-12-04'), -100)

assert.deepEqual(mesesSemExtrato([{ de: '2026-08-01', ate: '2026-08-31' }, { de: '2026-10-01', ate: '2026-10-31' }], '2026-08-15', '2027-01-02'),
  ['2026-09', '2026-11', '2026-12', '2027-01'])

console.log('ok')
