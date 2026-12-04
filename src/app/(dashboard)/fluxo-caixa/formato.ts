export const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
export const curto = (v: number) => v.toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })
export const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

// Monocromático: os estados se diferenciam pelo tom, do mais escuro (pago) ao mais claro (saldo livre)
export const TOM: Record<'livre' | 'emAprovacao' | 'aLancar' | 'aPagar' | 'pago', { cor: string; contorno: string; traco?: string }> = {
  pago: { cor: '#0A1938', contorno: '#0A1938' },
  aPagar: { cor: '#3d4a75', contorno: '#3d4a75' },
  aLancar: { cor: '#8a94b5', contorno: '#8a94b5' },
  emAprovacao: { cor: '#dde0ea', contorno: '#5a6078', traco: '3 2' },
  livre: { cor: '#f1f2f7', contorno: '#b9bfd2' },
}
// nas vendas o orçamento é uma previsão
export const NOME_ACIMA = { pagar: 'Acima do orçado', receber: 'Acima do previsto' }
export const SEM_ORCAMENTO = 'Sem orçamento lançado'
export const NOME_ESTADO = {
  pagar: { pago: 'pago', aPagar: 'a pagar', aLancar: 'a lançar', emAprovacao: 'em aprovação', livre: 'livre' },
  receber: { pago: 'recebido', aPagar: 'a receber', aLancar: 'a lançar', emAprovacao: 'em aprovação', livre: 'livre' },
}
