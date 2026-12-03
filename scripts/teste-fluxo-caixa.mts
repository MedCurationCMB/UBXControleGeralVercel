// node scripts/teste-fluxo-caixa.mts  (datas, sinais, pedido sem conta e saldo acumulado)
import assert from 'node:assert/strict'
import { itensDasContas, itensDosPedidos, itensDosAjustes, saldoDoSistema, mesesSemExtrato, serie, aLancar, vencimentosPorDia, atrasadas, pedidosAntigos, itensDoOrcamento, linhasSemFluxo, estadosPorMes, faixaConciliacao, resumoCaixa, type Conta, type LinhaPedido } from '../src/lib/fluxoCaixa.ts'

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
  linha({ pedido_id: 1 }), // todo lançado: não soma de novo
  linha({ pedido_id: 4, mes: 11, valor: 70 }), // mês que já passou
], new Map([[1, 500]]), hoje)
assert.deepEqual(p.itens.map(i => [i.data, i.valor, i.camada, i.antigo]).sort((a, b) => Number(b[1]) - Number(a[1])), [
  ['2026-12-31', 500, 'autorizado', undefined],
  ['2026-12-10', 70, 'autorizado', '11/2026'], // antigo: marcado e datado de hoje
  ['2027-02-28', 50, 'pendente', undefined],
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

// lançado em parte: só o que falta, abatendo os meses mais antigos
assert.deepEqual(aLancar([linha({ mes: 12, valor: 100 }), linha({ mes: 11, valor: 100 })], new Map([[2, 130]])).map(l => [l.mes, l.valor]), [[12, 70]])

const orc = [{ mes: '2026-11', valor: 500, saldo: 400, empresa: 'X', categoria: 'Y' }, { mes: '2026-12', valor: 300, saldo: 60, empresa: 'X', categoria: 'Y' }]
// vencimentos por dia: só conta em aberto; atrasadas: vencida antes de hoje
const vc = [conta({ data_vencimento: '2026-12-05', valor_pagar: 30 }), conta({ data_vencimento: '2026-12-05', valor_pagar: 20 }),
  conta({ data_vencimento: '2026-12-20', valor_pagar: 70 }), conta({ data_vencimento: '2026-12-05', status: 3, valor_pagamento: 9 }),
  conta({ data_vencimento: '2026-12-05', pedido_encerrado: true })]
const vd = vencimentosPorDia(vc, '2026-12')
assert.deepEqual([vd.length, vd[4].valor, vd[19].valor, vd.reduce((s, d) => s + d.valor, 0)], [31, 50, 70, 120])
assert.deepEqual(atrasadas(vc, hoje).map(a => [a.data, a.valor]), [['2026-12-05', 30], ['2026-12-05', 20]])
// pedidos antigos: o que falta lançar de aprovado, só de meses anteriores ao atual
assert.deepEqual(pedidosAntigos([conta({ pedido_id: 2, valor_pagar: 40 })],
  [linha({ mes: 10, valor: 100 }), linha({ mes: 11, valor: 100 }), linha({ mes: 12, valor: 500 }), linha({ pedido_id: 8, mes: 11, status: 'Aguardando Autorização' })], hoje)
  .map(p => [p.pedido_id, p.mes, p.valor]), [[2, '2026-10', 160]])

assert.deepEqual(itensDoOrcamento(orc, hoje).map(i => [i.data, i.valor]), [['2026-12-31', -60]]) // saldo de novembro fica fora

assert.deepEqual(itensDoOrcamento(orc, hoje, 'entrada').map(i => i.valor), [60])
// pedido sem fluxo: mês do primeiro vencimento; sem conta, o da solicitação; com fluxo, não duplica
const semFluxo = (o: { pedido_id: number }) => ({ valor: 80, status: 'Autorizado', parte: 'C', empresa: 'X', categoria: 'Y', data: '2026-10-09', ...o })
assert.deepEqual(linhasSemFluxo([semFluxo({ pedido_id: 5 }), semFluxo({ pedido_id: 6 }), semFluxo({ pedido_id: 7 })], new Set([7]),
  [conta({ pedido_id: 5, data_vencimento: '2027-01-10' }), conta({ pedido_id: 5, data_vencimento: '2026-12-10' })]).map(l => [l.pedido_id, l.mes, l.ano, l.valor]),
  [[5, 12, 2026, 80], [6, 10, 2026, 80]])

// cinco estados somam o orçado; pedido lançado direto fica fora
const eo = [{ mes: '2026-12', valor: 1000, saldo: 460, empresa: 'X', categoria: 'Y' }, { mes: '2027-01', valor: 100, saldo: 100, empresa: 'X', categoria: 'Y' }]
const [ed] = estadosPorMes(
  [conta({ pedido_id: 2, status: 3, valor_pagar: 100, valor_pagamento: 105 }), conta({ pedido_id: 2, valor_pagar: 50 }),
    conta({ pedido_id: 9, valor_pagar: 40 }), conta({ pedido_id: 3, valor_pagar: 90 })],
  [linha({ pedido_id: 2, valor: 500 }), linha({ pedido_id: 9, valor: 40, status: 'Aguardando Autorização' }),
    linha({ pedido_id: 3, valor: 70, direto: true })],
  eo, ['2026-12'])
assert.deepEqual(ed, { mes: '2026-12', orcado: 1000, livre: 460, emAprovacao: 40, aLancar: 350, aPagar: 50, pago: 100, fora: 70, foraAberto: 70, excesso: 20 })
assert.equal(ed.livre + ed.emAprovacao + ed.aLancar + ed.aPagar + ed.pago, ed.orcado)

// recorte Tudo: saldo hoje é só o realizado; antigo fica fora da linha; menor saldo é procurado dia a dia
const base = { empresa: 'X', categoria: 'Y', parte: 'F', pedido_id: 1 }
const rit = [
  { ...base, data: '2026-12-02', tipo: 'saida' as const, valor: -100, camada: 'lancado' as const, situacao: 'Realizado' as const },
  { ...base, data: '2026-12-10', tipo: 'saida' as const, valor: -30, camada: 'lancado' as const, situacao: 'Atrasado' as const },
  { ...base, data: '2026-12-15', tipo: 'saida' as const, valor: -500, camada: 'lancado' as const, situacao: 'Previsto' as const },
  { ...base, data: '2026-12-20', tipo: 'entrada' as const, valor: 600, camada: 'lancado' as const, situacao: 'Previsto' as const },
  { ...base, data: '2026-12-31', tipo: 'saida' as const, valor: -50, camada: 'autorizado' as const, situacao: 'Previsto' as const },
  { ...base, data: '2026-12-31', tipo: 'saida' as const, valor: -20, camada: 'pendente' as const, situacao: 'Previsto' as const },
  { ...base, data: '2026-12-10', tipo: 'saida' as const, valor: -999, camada: 'autorizado' as const, situacao: 'Atrasado' as const, antigo: '10/2026' },
]
const rc = resumoCaixa(rit, { valor: 1000, data: '2026-12-01' }, [], hoje, '2026-12-01', '2027-01-31')
assert.equal(rc.saldoHoje, 900)
assert.deepEqual(rc.pontos.map(p => [p.chave, p.saldo, p.faixa]), [['hoje', 900, [900, 900]], ['2026-12', 920, [900, 970]], ['2027-01', 920, [900, 970]]])
assert.deepEqual(rc.menor, { data: '2026-12-15', valor: 370 })
assert.deepEqual(rc.barras[1], { chave: '2026-12', entradas: 600, pago: 100, lancado: 530, aLancar: 50, emAprovacao: 20, liquido: -80 })
assert.deepEqual([rc.pagar, rc.atrasoPagar.valor, rc.antigos.pagar], [{ lancado: 530, aLancar: 50 }, 30, 999])

// fora do orçamento já recebido não entra no "a receber"
assert.equal(estadosPorMes([conta({ pedido_id: 3, status: 3, valor_pagar: 30, valor_pagamento: 30 })], [linha({ pedido_id: 3, valor: 70, direto: true })], [], ['2026-12'])[0].foraAberto, 40)

// faixa de conciliação: % por valor; partir do banco troca o saldo inicial pela diferença
const fc = [{ ...base, data: '2026-12-02', tipo: 'saida' as const, valor: -300, camada: 'lancado' as const, situacao: 'Realizado' as const, conciliado: '2026-12-02' },
  { ...base, data: '2026-12-03', tipo: 'entrada' as const, valor: 100, camada: 'lancado' as const, situacao: 'Realizado' as const }]
assert.deepEqual(faixaConciliacao(fc, { valor: 1000, data: '2026-12-01' }, { valor: 750, data: '2026-12-05' }, hoje, '2026-12-01'),
  { pct: 75, sistema: 800, diferenca: -50, partida: { valor: 950, data: '2026-12-01' } })
assert.equal(faixaConciliacao(fc, { valor: 1000, data: '2026-12-01' }, null, hoje, '2026-12-01').partida, null)
assert.equal(faixaConciliacao(fc, { valor: 1000, data: '2026-12-01' }, { valor: 750, data: '2026-11-30' }, hoje, '2026-12-01').partida, null)

console.log('ok')
