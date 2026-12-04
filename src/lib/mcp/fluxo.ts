import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { estadosPorMes, faixaConciliacao, itensDoOrcamento, mesesEntre, mesesSemExtrato, pedidosAntigos, saldoDoSistema, serie, type Item } from '@/lib/fluxoCaixa'
import { carregarFluxo, carregarVisao, conferirSaldo, gravarSaldo, podeFluxo, veTudo, hojeBrasilia, type NovoSaldo } from '@/lib/fluxoCaixaDados'
import { brl, falha, ok } from '@/lib/mcp/pedidos'
import type { SessionPayload } from '@/types/database'
import { mudarStatus, podeMudarStatus, situacaoDoPedido } from '@/lib/pedidoStatus'

// Fluxo de Caixa (as duas abas), saldo da conta, ajuste e saldo inicial, com as mesmas regras das telas.
// Só owner e administrador sem módulo; conciliação, saldo e gravação exigem ver todos os centros.
const dia = (d: string) => d.split('-').reverse().join('/')
const nega = () => falha('O Fluxo de Caixa é do administrador do projeto (sem módulo).')
const negaCompleto = () => falha('Conciliação, saldo e ajuste são do administrador que vê todos os centros de resultado.')
const soma = (v: { valor: number }[]) => Math.round(v.reduce((s, i) => s + i.valor, 0) * 100) / 100
const LIMITE = 100
const listar = <T>(v: T[], linha: (i: T) => string) =>
  v.length === 0 ? 'Nada no período.' : v.slice(0, LIMITE).map(linha).join('\n') + (v.length > LIMITE ? `\n… e mais ${v.length - LIMITE} (reduza o período para ver).` : '')
const linhaItem = (i: Item) =>
  `${dia(i.data)} | ${i.parte || '-'} | ${i.empresa || '-'} | ${i.pedido_id ? `pedido ${i.pedido_id}` : '-'} | ${i.situacao}${i.antigo ? ` (antigo de ${i.antigo})` : ''}` +
  `${i.camada === 'lancado' ? '' : ` | pedido ${i.camada}`}${i.conciliado ? ` | conciliado em ${dia(i.conciliado)}` : ''} | ${brl(i.valor)}`

const filtros = {
  de: z.string().optional().describe('AAAA-MM-DD; nada anterior à data do saldo inicial aparece'),
  ate: z.string().optional().describe('AAAA-MM-DD'),
  tipo: z.enum(['entrada', 'saida']).optional(),
  centro: z.string().optional().describe('nome exato do centro de resultado (buscar_cadastro)'),
  categoria: z.string().optional(),
}
type Filtros = { de?: string; ate?: string; tipo?: 'entrada' | 'saida'; centro?: string; categoria?: string }

const dataOk = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
const filtrar = (itens: Item[], f: Filtros) =>
  itens.filter(i => (!f.tipo || i.tipo === f.tipo) && (!f.centro || i.empresa === f.centro) && (!f.categoria || i.categoria === f.categoria))

// período efetivo: nunca antes da data do saldo inicial, no máximo 3 anos
function periodo(f: Filtros, inicio: string | undefined, dePadrao: string, atePadrao: string) {
  if ((f.de && !dataOk(f.de)) || (f.ate && !dataOk(f.ate))) return { erro: 'Datas no formato AAAA-MM-DD.' }
  let de = f.de ?? inicio ?? dePadrao
  if (inicio && de < inicio) de = inicio
  const ate = f.ate ?? atePadrao
  if (de > ate || Date.parse(ate) - Date.parse(de) > 1100 * 864e5) return { erro: `Período inválido: de ${dia(de)} até ${dia(ate)} (máximo 3 anos).` }
  return { de, ate }
}

export function registrarFluxo(server: McpServer, s: SessionPayload) {
  const preview = (resumo: string) => ok(`${resumo}\nNada foi feito ainda. Para executar, chame de novo com confirmar=true.`)

  server.registerTool('consultar_fluxo_caixa', {
    description: 'Fluxo de Caixa do projeto (aba "Fluxo de Caixa"): saldo acumulado por dia ou mês com três previsões (lançado; + pedidos autorizados; + pendentes de autorização), totais de entradas e saídas e, com detalhar=true, os lançamentos. ' +
      'Começa na data do saldo inicial do projeto. Contas vencidas em aberto entram hoje; o que falta lançar de cada pedido entra no último dia do mês dele. Só administrador.',
    inputSchema: {
      ...filtros,
      agrupar: z.enum(['dia', 'mes']).default('mes'),
      incluir_antigos: z.boolean().default(false).describe('considerar o que falta lançar de pedidos de meses passados (entra hoje)'),
      detalhar: z.boolean().default(false),
      partir_do_saldo_banco: z.boolean().default(false).describe('trocar o saldo inicial para a projeção partir do saldo informado do banco'),
      incluir_saldo_orcamento: z.boolean().default(false).describe('coluna à parte: previsão completa mais o saldo do orçamento de vendas e menos o de compras sem pedido (mês atual em diante)'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ agrupar, incluir_antigos, detalhar, incluir_saldo_orcamento, partir_do_saldo_banco, ...f }) => {
    if (!podeFluxo(s)) return nega()
    const d = await carregarFluxo(s)
    const [ano, mes] = d.hoje.split('-').map(Number)
    const fimDoMes = (n: number) => new Date(Date.UTC(ano, mes - 1 + n, 0)).toISOString().slice(0, 10)
    const p = periodo(f, d.saldoInicial?.data, `${d.hoje.slice(0, 7)}-01`, fimDoMes(4))
    if ('erro' in p) return falha(p.erro!)
    const itens = filtrar(d.itens.filter(i => incluir_antigos || !i.antigo), f)
    const recorte = !!(f.tipo || f.centro || f.categoria)
    const faixa = d.completo && !recorte ? faixaConciliacao(d.itens, d.saldoInicial, d.saldoBanco, d.hoje, p.de) : null
    if (partir_do_saldo_banco && !faixa?.partida) return falha('Não dá para partir do saldo do banco: informe-o (informar_saldo_banco), sem filtro e com acesso a todos os centros.')
    const saldoDePartida = partir_do_saldo_banco ? faixa!.partida : d.saldoInicial
    let pontos = serie(itens, recorte ? null : saldoDePartida, p.de, p.ate, agrupar === 'mes')
    const orc = incluir_saldo_orcamento
      ? new Map(serie(filtrar([...itensDoOrcamento(d.orcamento, d.hoje, 'saida'), ...itensDoOrcamento(d.orcamentoVendas, d.hoje, 'entrada')], f), null, p.de, p.ate, agrupar === 'mes').map(x => [x.data, x.lancado]))
      : null
    // por dia: só os dias em que o saldo muda (e o último), para a resposta não virar uma lista de dias iguais
    if (agrupar === 'dia') {
      pontos = pontos.filter((x, n) => n === 0 || n === pontos.length - 1 || x.lancado !== pontos[n - 1].lancado || x.autorizado !== pontos[n - 1].autorizado || x.pendente !== pontos[n - 1].pendente)
    }
    const linhas = itens.filter(i => i.data >= p.de && i.data <= p.ate)
    const entradas = soma(linhas.filter(i => i.valor > 0)), saidas = soma(linhas.filter(i => i.valor < 0))
    const saldo = recorte ? 'Com filtro: movimento acumulado, sem saldo inicial.'
      : d.saldoInicial ? `Saldo inicial${d.completo ? ` de ${brl(d.saldoInicial.valor)}` : ''} em ${dia(d.saldoInicial.data)}.`
        : 'Saldo inicial não informado: começa em 0.'
    return ok([
      `Fluxo de Caixa — ${s.projetoNome}, de ${dia(p.de)} a ${dia(p.ate)}. ${saldo}`,
      ...(faixa ? [`Conciliação: ${faixa.pct == null ? 'nada realizado' : `${faixa.pct}% do realizado conciliado`} · sistema ${brl(faixa.sistema)}${faixa.diferenca == null ? ' · saldo do banco não informado' : ` · diferença para o banco ${brl(faixa.diferenca)}`}${partir_do_saldo_banco ? ' · PROJEÇÃO PARTINDO DO SALDO DO BANCO' : ''}`] : []),
      `Entradas ${brl(entradas)} · Saídas ${brl(Math.abs(saidas))} · Resultado ${brl(soma(linhas))}`,
      '',
      `Saldo ${agrupar === 'mes' ? 'no fim de cada mês' : 'nos dias com movimento'} (data | lançado | + autorizados | + pendentes${orc ? ' | + saldo dos orçamentos' : ''}):`,
      ...pontos.slice(0, 120).map(x => `${dia(x.data)} | ${brl(x.lancado)} | ${brl(x.autorizado)} | ${brl(x.pendente)}${orc ? ` | ${brl(x.pendente + (orc.get(x.data) ?? 0))}` : ''}`),
      ...(pontos.length > 120 ? [`… e mais ${pontos.length - 120} dias (use agrupar=mes ou um período menor).`] : []),
      ...(d.antigos.saida || d.antigos.entrada
        ? [`${incluir_antigos ? 'Incluídos em hoje' : 'Fora do fluxo'}: pedidos de meses anteriores ainda não lançados (a pagar ${brl(Math.abs(d.antigos.saida))}, a receber ${brl(d.antigos.entrada)}).`]
        : []),
      ...(d.semData.qtd ? [`${d.semData.qtd} conta(s), ${brl(d.semData.valor)}, ficaram fora por falta de data.`] : []),
      ...(detalhar ? ['', 'Lançamentos:', listar(linhas, linhaItem)] : []),
    ].join('\n'))
  })

  // Recortes Pagamentos e Recebimentos do Fluxo de Caixa: os mesmos cinco estados, mudam os nomes
  for (const v of [
    { nome: 'consultar_compras', titulo: 'Pagamentos', lado: 'pagar', aberto: 'a pagar', feito: 'pago' },
    { nome: 'consultar_vendas', titulo: 'Recebimentos', lado: 'receber', aberto: 'a receber', feito: 'recebido' },
  ] as const) {
    server.registerTool(v.nome, {
      description: `Recorte "${v.titulo}" do Fluxo de Caixa, por mês do pedido: orçado dividido em cinco estados que somam o orçado (saldo livre, em aprovação, aprovado a lançar, lançado ${v.aberto}, ${v.feito}), ` +
        `mais o que passa dele ("${v.lado === 'pagar' ? 'acima do orçado' : 'acima do previsto'}") e o que está onde o orçado é zero ("sem orçamento lançado"). Toda conta consome o orçamento do seu mês, centro e categoria, com ou sem pedido. Pedidos de meses anteriores aparecem à parte, com o que falta lançar e o que está em aberto. Só administrador.`,
      inputSchema: {
        de: z.string().optional().describe('AAAA-MM'),
        ate: z.string().optional().describe('AAAA-MM'),
        centro: filtros.centro,
        categoria: filtros.categoria,
      },
      annotations: { readOnlyHint: true },
    }, async ({ de, ate, centro, categoria }) => {
      if (!podeFluxo(s)) return nega()
      if ([de, ate].some(m => m && !/^\d{4}-(0[1-9]|1[0-2])$/.test(m))) return falha('Meses no formato AAAA-MM.')
      const d = await carregarVisao(s, v.lado)
      const [ano, mes] = d.hoje.split('-').map(Number)
      const inicio = d.inicio?.slice(0, 7)
      let desde = de ?? inicio ?? d.hoje.slice(0, 7)
      if (inicio && desde < inicio) desde = inicio
      const fim = ate ?? new Date(Date.UTC(ano, mes + 2, 1)).toISOString().slice(0, 7)
      if (desde > fim) return falha('Período inválido.')
      const passa = (x: { empresa: string; categoria: string }) => (!centro || x.empresa === centro) && (!categoria || x.categoria === categoria)
      const linhas = d.linhas.filter(passa)
      const ids = new Set(linhas.map(l => l.pedido_id))
      const contas = d.contas.filter(c => passa(c) || (c.pedido_id != null && ids.has(c.pedido_id)))
      const meses = estadosPorMes(contas, linhas, d.orcamento.filter(passa), mesesEntre(desde, fim))
      const antigos = pedidosAntigos(contas, linhas, d.hoje)
      const antigo = soma(antigos)
      const antigoAberto = soma(antigos.map(p => ({ valor: p.aberto })))
      return ok([
        `${v.titulo} — ${s.projetoNome}, de ${desde} a ${fim}.`,
        ...meses.flatMap(m => [
          '', `${m.mes.slice(5)}/${m.mes.slice(0, 4)}: ${m.orcado > 0 ? `orçado ${brl(m.orcado)}` : 'sem orçamento lançado'}`,
          `saldo livre ${brl(m.livre)} · em aprovação ${brl(m.emAprovacao)} · a lançar ${brl(m.aLancar)} · ${v.aberto} ${brl(m.aPagar)} · ${v.feito} ${brl(m.pago)}`,
          `Total ${v.aberto}: ${brl(m.aLancar + m.aPagar)}${m.acima ? ` · acima do ${v.lado === 'pagar' ? 'orçado' : 'previsto'} ${brl(m.acima)}` : ''}${m.semOrcamento ? ` · sem orçamento lançado ${brl(m.semOrcamento)}` : ''}${m.semLancar ? ` · finalizado sem lançar ${brl(m.semLancar)}` : ''}`,
        ]),
        ...(antigo || antigoAberto ? ['', `Pedidos de meses anteriores (fora dos meses acima): ${brl(antigo)} a lançar e ${brl(antigoAberto)} lançados em aberto.`] : []),
      ].join('\n'))
    })
  }

  // Status do pedido: as mesmas regras da tela (administrador; motivo obrigatório)
  for (const a of [
    { nome: 'finalizar_pedido', acao: 'finalizar', texto: 'Finaliza pedidos autorizados com saldo que não será lançado (até 50 de uma vez): a sobra sai do "a lançar" e do orçamento; o valor do pedido não muda.' },
    { nome: 'reabrir_pedido', acao: 'reabrir', texto: 'Reabre pedidos finalizados: voltam a Autorizado e a sobra volta a ser "a lançar" (com trava de orçamento o saldo é conferido).' },
    { nome: 'desautorizar_pedido', acao: 'desautorizar', texto: 'Volta pedidos autorizados para Aguardando Autorização e EXCLUI as contas em aberto. Recusado se houver conta paga ou enviada ao banco.' },
  ] as const) {
    server.registerTool(a.nome, {
      description: `${a.texto} Motivo obrigatório, gravado no histórico. Só administrador. Use confirmar=false antes e confirme com o usuário.`,
      inputSchema: {
        modulo: z.enum(['pagamentos', 'recebimentos']),
        pedido_ids: z.array(z.number().int()).min(1).max(50),
        motivo: z.string().describe('mínimo 5 letras'),
        confirmar: z.boolean().default(false),
      },
      annotations: { destructiveHint: true },
    }, async ({ modulo, pedido_ids, motivo, confirmar }) => {
      if (!podeMudarStatus(s, modulo)) return falha('Só o administrador do módulo altera o status do pedido.')
      if (motivo.trim().length < 5) return falha('Informe o motivo (mínimo 5 letras).')
      const ids = [...new Set(pedido_ids)]
      if (!confirmar) {
        const linhas = await Promise.all(ids.map(async id => {
          const p = await situacaoDoPedido(s, modulo, id)
          return `#${id}: ${p ? (p.cancelado ? 'Cancelado' : p.finalizadoEm ? 'Finalizado' : p.status) : 'não encontrado'}`
        }))
        return preview(`${a.acao[0].toUpperCase()}${a.acao.slice(1)} ${ids.length} pedido(s) de ${modulo} — motivo: ${motivo.trim()}\n${linhas.join('\n')}`)
      }
      const r = await mudarStatus(s, modulo, ids, a.acao, motivo.trim())
      const texto = r.map(x => `#${x.id}: ${x.erro ?? 'feito'}`).join('\n')
      return r.some(x => !x.erro) ? ok(texto) : falha(texto)
    })
  }

  server.registerTool('consultar_fluxo_conciliado', {
    description: 'Aba "Fluxo Conciliado": realizado no sistema x conciliado com o extrato, o que falta conciliar, meses sem extrato, saldo da conta (sistema x banco, diferença), ajustes lançados e a lista de contas ou de linhas do extrato sem conta. Só administrador com todos os centros.',
    inputSchema: {
      ...filtros,
      mostrar: z.enum(['nao_conciliadas', 'conciliadas', 'todas', 'linhas_sem_conta']).default('nao_conciliadas'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ mostrar, ...f }) => {
    if (!podeFluxo(s)) return nega()
    if (!veTudo(s)) return negaCompleto()
    const d = await carregarFluxo(s)
    const [ano, mes] = d.hoje.split('-').map(Number)
    const tresMesesAtras = new Date(Date.UTC(ano, mes - 4, 1)).toISOString().slice(0, 10)
    const ate = f.ate && f.ate < d.hoje ? f.ate : d.hoje // o futuro não tem o que conciliar
    const p = periodo({ ...f, ate }, d.saldoInicial?.data, d.periodos[0]?.de ?? tresMesesAtras, d.hoje)
    if ('erro' in p) return falha(p.erro!)
    const noPeriodo = (x: string) => x >= p.de && x <= p.ate
    const realizadas = filtrar(d.itens.filter(i => i.situacao === 'Realizado'), f).filter(i => noPeriodo(i.data))
    const conciliadas = realizadas.filter(i => i.conciliado && noPeriodo(i.conciliado))
    const contas = mostrar === 'todas' ? realizadas : realizadas.filter(i => !!i.conciliado === (mostrar === 'conciliadas'))
    const banco = d.linhasSemConta.filter(l => noPeriodo(l.data))
    const semExtrato = mesesSemExtrato(d.periodos, p.de, p.ate)

    const ref = d.saldoBanco
    let saldo = ['Saldo do banco ainda não informado (informar_saldo_banco).']
    if (ref) {
      const sistema = saldoDoSistema(d.itens, d.saldoInicial, ref.data)
      const diferenca = Math.round((ref.valor - sistema) * 100) / 100
      saldo = [
        `Saldo da conta em ${dia(ref.data)}: sistema ${brl(sistema)} · banco ${brl(ref.valor)} · diferença (banco − sistema) ${brl(diferenca)}.`,
        ...(d.saldoInicial && d.saldoInicial.data <= ref.data ? [] : ['Sem saldo inicial com data anterior a essa: não dá para ajustar.']),
      ]
    }
    return ok([
      `Fluxo Conciliado — ${s.projetoNome}, de ${dia(p.de)} a ${dia(p.ate)}.`,
      `Realizado ${brl(soma(realizadas))} · Conciliado ${brl(soma(conciliadas))} · Falta conciliar ${brl(soma(realizadas) - soma(conciliadas))}`,
      ...(semExtrato.length ? [`Sem extrato importado em ${semExtrato.map(m => `${m.slice(5)}/${m.slice(0, 4)}`).join(', ')}: nesses meses a diferença é falta de extrato.`] : []),
      ...saldo,
      ...(d.ajustes.length ? ['Ajustes lançados:', ...d.ajustes.map(a => `${dia(a.data)} | ${brl(a.valor)} | ${a.motivo} | por ${a.usuario}`)] : []),
      '',
      mostrar === 'linhas_sem_conta'
        ? `Linhas do extrato sem conta: ${banco.length} (${brl(soma(banco))})`
        : `Contas (${mostrar.replace('_', ' ')}): ${contas.length} (${brl(soma(contas))})`,
      mostrar === 'linhas_sem_conta'
        ? listar(banco, l => `${dia(l.data)} | ${l.descricao} | ${brl(l.valor)}`)
        : listar(contas, linhaItem),
    ].join('\n'))
  })

  // prévia roda as mesmas conferências da gravação
  const gravar = async (novo: NovoSaldo, confirmar: boolean, resumo: string, feito: string) => {
    if (!podeFluxo(s)) return nega()
    if (!veTudo(s)) return negaCompleto()
    const e = confirmar ? await gravarSaldo(s.projetoId, s.username, novo) : await conferirSaldo(s.projetoId, novo)
    if (e) return falha(e.erro)
    return confirmar ? ok(feito) : preview(resumo)
  }

  server.registerTool('definir_saldo_inicial', {
    description: 'Define o saldo inicial do Fluxo de Caixa do projeto e a data a partir da qual o fluxo aparece (o mesmo de Projetos e Acessos). Pode ser mudado depois: vale o último e o histórico fica. Só administrador. Use confirmar=false antes.',
    inputSchema: { valor: z.number().describe('saldo no início do dia'), data: z.string().describe('AAAA-MM-DD'), confirmar: z.boolean().default(false) },
  }, async ({ valor, data, confirmar }) =>
    gravar({ tipo: 'saldo_inicial', valor, data }, confirmar,
      `Saldo inicial de ${s.projetoNome}: ${brl(valor)} a partir de ${data}. O que for anterior sai da visão do fluxo.`,
      `Saldo inicial gravado: ${brl(valor)} a partir de ${data}.`))

  server.registerTool('informar_saldo_banco', {
    description: 'Informa o saldo da conta no banco no fim de um dia, para comparar com o sistema (consultar_fluxo_conciliado). Vale o último informado. Só administrador. Use confirmar=false antes.',
    inputSchema: { valor: z.number(), data: z.string().optional().describe('AAAA-MM-DD; sem isso, hoje'), confirmar: z.boolean().default(false) },
  }, async ({ valor, data, confirmar }) => {
    const em = data ?? hojeBrasilia()
    if (em > hojeBrasilia()) return falha('A data do saldo do banco não pode ser futura.')
    return gravar({ tipo: 'saldo_banco', valor, data: em }, confirmar, `Saldo do banco em ${em}: ${brl(valor)}.`, `Saldo do banco gravado: ${brl(valor)} em ${em}.`)
  })

  server.registerTool('lancar_ajuste_saldo', {
    description: 'Lança um ajuste de saldo com motivo (fica registrado quem lançou). NÃO PODE SER APAGADO: erro se corrige com outro ajuste contrário. Exige saldo inicial com data anterior. ' +
      'Se a diferença for uma conta que falta no sistema, lance a conta em vez de ajustar. O valor e a data normalmente são a diferença e a data de consultar_fluxo_conciliado. Só administrador. Use confirmar=false e confirme com o usuário.',
    inputSchema: {
      valor: z.number().describe('positivo aumenta o saldo do sistema, negativo diminui'),
      data: z.string().describe('AAAA-MM-DD, não futura'),
      motivo: z.string().describe('mínimo 5 letras'),
      confirmar: z.boolean().default(false),
    },
    annotations: { destructiveHint: true },
  }, async ({ valor, data, motivo, confirmar }) =>
    gravar({ tipo: 'ajuste', valor, data, motivo }, confirmar,
      `Ajuste de saldo em ${data}: ${brl(valor)} — ${motivo.trim()}. Depois de lançado não pode ser apagado.`,
      `Ajuste lançado: ${brl(valor)} em ${data}.`))
}
