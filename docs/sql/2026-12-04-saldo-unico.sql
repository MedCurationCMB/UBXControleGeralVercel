-- Saldo do orçamento com a mesma conta do Fluxo de Caixa (src/lib/fluxoCaixa.ts, consumoPorCelula).
-- Passa a consumir também: conta lançada sem pedido, pedido sem parcela e conta acima do valor do pedido.
-- Vale para a tela de Orçamento, a verificação de verba, o reabrir e a realocação, que leem valor_pedidos_solicitados.
-- ponytail: recalcula o módulo inteiro a cada comando (~70 ms hoje); restringir às células afetadas se pesar.
-- Conferência depois de rodar: node scripts/confere-fluxo.mjs "<owner>"
begin;

-- ---- pagamentos ----
create or replace function public.atualizar_valor_pedidos_solicitados() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  with ped as (
    select id, projeto_id, coalesce(empresa, '') as empresa, coalesce(categoria, '') as categoria, status::text as status,
           coalesce(cancelado, false) as cancelado, coalesce(valor_pedido, 0) as valor_pedido, data_solicitacao, finalizado_em
    from pedidos_solicitados
  ), aberto as (
    select * from ped where status in ('Autorizado', 'Aguardando Autorização', 'Aguardando Ajuste') and not cancelado
  ), parcela as ( -- parcelas dos pedidos em aberto, sem a sobra finalizada
    select f.pedido_id, a.projeto_id, coalesce(f.empresa, '') as empresa, coalesce(f.categoria, '') as categoria, f.ano, f.mes,
           f.valor_referente - coalesce(f.finalizado_sem_lancar, 0) as valor, f.id as ordem
    from pedidos_solicitados_fluxo f join aberto a on a.id = f.pedido_id
  ), conta as ( -- contas que valem: pagas, ou de pedido que não foi cancelado nem recusado
    select c.pedido_id, p.projeto_id, p.empresa, p.categoria, coalesce(c.valor_pagar, 0) as valor,
           coalesce(c.data_vencimento, p.data_solicitacao, c.data_pagamento) as quando
    from controle_pagamentos c join ped p on p.id = c.pedido_id
    where coalesce(c.status_pagamento, 0) = 3 or c.valor_pagamento is not null or not (p.cancelado or p.status in ('Não Autorizado', 'Cancelado'))
  ), direta as ( -- sem parcela: a própria conta consome o mês do vencimento
    select c.pedido_id, c.projeto_id, c.empresa, c.categoria, c.valor, c.quando
    from conta c where c.quando is not null and not exists (select 1 from parcela x where x.pedido_id = c.pedido_id)
  ), feito as (
    select pedido_id, sum(valor) as lancado, max(quando) as ultima from direta group by pedido_id
  ), resto as ( -- pedido sem parcela lançado em parte (ou ainda sem conta)
    select a.projeto_id, a.empresa, a.categoria, coalesce(d.ultima, a.data_solicitacao) as quando,
           round(a.valor_pedido - coalesce(d.lancado, 0), 2) as valor
    from aberto a left join feito d on d.pedido_id = a.id
    where a.finalizado_em is null and not exists (select 1 from pedidos_solicitados_fluxo f where f.pedido_id = a.id)
  ), excesso as ( -- contas acima do total das parcelas: no mês da última
    select u.projeto_id, u.empresa, u.categoria, u.ano, u.mes, l.lancado - t.total as valor
    from (select distinct on (pedido_id) pedido_id, projeto_id, empresa, categoria, ano, mes
          from parcela order by pedido_id, ano desc, mes desc, ordem desc) u
    join (select pedido_id, sum(valor) as total from parcela group by pedido_id) t using (pedido_id)
    join (select pedido_id, sum(valor) as lancado from conta group by pedido_id) l using (pedido_id)
    where round(l.lancado - t.total, 2) > 0
  ), uso as (
    select projeto_id, empresa, categoria, ano, mes, sum(valor) as valor
    from (
      select projeto_id, empresa, categoria, ano, mes, valor from parcela
      union all
      select projeto_id, empresa, categoria, extract(year from quando)::int, extract(month from quando)::int, valor from direta
      union all
      select projeto_id, empresa, categoria, extract(year from quando)::int, extract(month from quando)::int, valor from resto
      where valor > 0 and quando is not null
      union all
      select projeto_id, empresa, categoria, ano, mes, valor from excesso
    ) x
    group by projeto_id, empresa, categoria, ano, mes
  ), total as (
    select c.id, coalesce(u.valor, 0) + coalesce(r.valor, 0) as total
    from controle_orcamento c
    left join uso u on u.projeto_id = c.projeto_id and u.empresa = c.empresa and u.categoria = c.categoria and u.mes = c.mes and u.ano = c.ano
    left join realocacao_reservas r on r.modulo = 'pagamentos' and r.projeto_id = c.projeto_id and r.empresa = c.empresa
      and r.categoria = c.categoria and r.mes = c.mes and r.ano = c.ano
  )
  update controle_orcamento co set valor_pedidos_solicitados = t.total
  from total t
  where co.id = t.id and co.valor_pedidos_solicitados is distinct from t.total;
  return null;
end $$;

drop trigger if exists trigger_consumo_contas on controle_pagamentos;
create trigger trigger_consumo_contas
  after insert or delete or update of pedido_id, valor_pagar, valor_pagamento, data_vencimento, data_pagamento, status_pagamento on controle_pagamentos
  for each statement execute function public.atualizar_valor_pedidos_solicitados();

drop trigger if exists trigger_consumo_pedidos on pedidos_solicitados;
create trigger trigger_consumo_pedidos
  after insert or delete or update of status, cancelado, finalizado_em, valor_pedido, empresa, categoria, data_solicitacao on pedidos_solicitados
  for each statement execute function public.atualizar_valor_pedidos_solicitados();

-- orçamento novo para um mês que já tem consumo
drop trigger if exists trigger_consumo_orcamento on controle_orcamento;
create trigger trigger_consumo_orcamento
  after insert on controle_orcamento
  for each statement execute function public.atualizar_valor_pedidos_solicitados();

-- recalcula tudo agora (gatilho de comando dispara mesmo sem linha alterada)
update pedidos_solicitados_fluxo set mes = mes where false;

-- ---- recebimentos ----
create or replace function public.atualizar_valor_pedidos_solicitados_receita() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  with ped as (
    select id, projeto_id, coalesce(empresa, '') as empresa, coalesce(categoria, '') as categoria, status::text as status,
           coalesce(cancelado, false) as cancelado, coalesce(valor_pedido, 0) as valor_pedido, data_solicitacao, finalizado_em
    from pedidos_solicitados_receita
  ), aberto as (
    select * from ped where status in ('Autorizado', 'Aguardando Autorização', 'Aguardando Ajuste') and not cancelado
  ), parcela as ( -- parcelas dos pedidos em aberto, sem a sobra finalizada
    select f.pedido_id, a.projeto_id, coalesce(f.empresa, '') as empresa, coalesce(f.categoria, '') as categoria, f.ano, f.mes,
           f.valor_referente - coalesce(f.finalizado_sem_lancar, 0) as valor, f.id as ordem
    from pedidos_solicitados_fluxo_receita f join aberto a on a.id = f.pedido_id
  ), conta as ( -- contas que valem: pagas, ou de pedido que não foi cancelado nem recusado
    select c.pedido_id, p.projeto_id, p.empresa, p.categoria, coalesce(c.valor_pagar, 0) as valor,
           coalesce(c.data_vencimento, p.data_solicitacao, c.data_pagamento) as quando
    from controle_recebimento c join ped p on p.id = c.pedido_id
    where coalesce(c.status_recebimento, 0) = 3 or c.valor_pagamento is not null or not (p.cancelado or p.status in ('Não Autorizado', 'Cancelado'))
  ), direta as ( -- sem parcela: a própria conta consome o mês do vencimento
    select c.pedido_id, c.projeto_id, c.empresa, c.categoria, c.valor, c.quando
    from conta c where c.quando is not null and not exists (select 1 from parcela x where x.pedido_id = c.pedido_id)
  ), feito as (
    select pedido_id, sum(valor) as lancado, max(quando) as ultima from direta group by pedido_id
  ), resto as ( -- pedido sem parcela lançado em parte (ou ainda sem conta)
    select a.projeto_id, a.empresa, a.categoria, coalesce(d.ultima, a.data_solicitacao) as quando,
           round(a.valor_pedido - coalesce(d.lancado, 0), 2) as valor
    from aberto a left join feito d on d.pedido_id = a.id
    where a.finalizado_em is null and not exists (select 1 from pedidos_solicitados_fluxo_receita f where f.pedido_id = a.id)
  ), excesso as ( -- contas acima do total das parcelas: no mês da última
    select u.projeto_id, u.empresa, u.categoria, u.ano, u.mes, l.lancado - t.total as valor
    from (select distinct on (pedido_id) pedido_id, projeto_id, empresa, categoria, ano, mes
          from parcela order by pedido_id, ano desc, mes desc, ordem desc) u
    join (select pedido_id, sum(valor) as total from parcela group by pedido_id) t using (pedido_id)
    join (select pedido_id, sum(valor) as lancado from conta group by pedido_id) l using (pedido_id)
    where round(l.lancado - t.total, 2) > 0
  ), uso as (
    select projeto_id, empresa, categoria, ano, mes, sum(valor) as valor
    from (
      select projeto_id, empresa, categoria, ano, mes, valor from parcela
      union all
      select projeto_id, empresa, categoria, extract(year from quando)::int, extract(month from quando)::int, valor from direta
      union all
      select projeto_id, empresa, categoria, extract(year from quando)::int, extract(month from quando)::int, valor from resto
      where valor > 0 and quando is not null
      union all
      select projeto_id, empresa, categoria, ano, mes, valor from excesso
    ) x
    group by projeto_id, empresa, categoria, ano, mes
  ), total as (
    select c.id, coalesce(u.valor, 0) + coalesce(r.valor, 0) as total
    from controle_orcamento_receita c
    left join uso u on u.projeto_id = c.projeto_id and u.empresa = c.empresa and u.categoria = c.categoria and u.mes = c.mes and u.ano = c.ano
    left join realocacao_reservas r on r.modulo = 'recebimentos' and r.projeto_id = c.projeto_id and r.empresa = c.empresa
      and r.categoria = c.categoria and r.mes = c.mes and r.ano = c.ano
  )
  update controle_orcamento_receita co set valor_pedidos_solicitados = t.total
  from total t
  where co.id = t.id and co.valor_pedidos_solicitados is distinct from t.total;
  return null;
end $$;

drop trigger if exists trigger_consumo_contas_receita on controle_recebimento;
create trigger trigger_consumo_contas_receita
  after insert or delete or update of pedido_id, valor_pagar, valor_pagamento, data_vencimento, data_pagamento, status_recebimento on controle_recebimento
  for each statement execute function public.atualizar_valor_pedidos_solicitados_receita();

drop trigger if exists trigger_consumo_pedidos_receita on pedidos_solicitados_receita;
create trigger trigger_consumo_pedidos_receita
  after insert or delete or update of status, cancelado, finalizado_em, valor_pedido, empresa, categoria, data_solicitacao on pedidos_solicitados_receita
  for each statement execute function public.atualizar_valor_pedidos_solicitados_receita();

-- orçamento novo para um mês que já tem consumo
drop trigger if exists trigger_consumo_orcamento_receita on controle_orcamento_receita;
create trigger trigger_consumo_orcamento_receita
  after insert on controle_orcamento_receita
  for each statement execute function public.atualizar_valor_pedidos_solicitados_receita();

-- recalcula tudo agora (gatilho de comando dispara mesmo sem linha alterada)
update pedidos_solicitados_fluxo_receita set mes = mes where false;

-- ---- Conta só em pedido autorizado ----
-- Mesmo gatilho que já bloqueia o finalizado (before insert ou update de valor_pagar/pedido_id).
-- Contas que já existem em pedido não autorizado continuam podendo ser editadas e pagas.
create or replace function public.conta_bloqueia_finalizado() returns trigger language plpgsql security definer set search_path = public as $$
declare n record; ped record; v_nova boolean;
begin
  if new.pedido_id is null then return new; end if;
  v_nova := tg_op = 'INSERT';
  -- OLD só existe no UPDATE
  if tg_op = 'UPDATE' then
    v_nova := new.pedido_id is distinct from old.pedido_id;
    if not v_nova and coalesce(new.valor_pagar, 0) <= coalesce(old.valor_pagar, 0) then return new; end if;
  end if;
  select * into n from pedido_nomes(tg_argv[0]);
  execute format('select status::text as status, coalesce(cancelado, false) as cancelado, finalizado_em from %I where id = $1', n.pedido)
    into ped using new.pedido_id;
  if v_nova and (ped.status is distinct from 'Autorizado' or ped.cancelado) then
    raise exception 'Pedido #% não está autorizado: autorize antes de lançar conta.', new.pedido_id;
  end if;
  if ped.finalizado_em is not null then
    raise exception 'Pedido #% está finalizado: reabra o pedido para lançar conta.', new.pedido_id;
  end if;
  return new;
end $$;

commit;
