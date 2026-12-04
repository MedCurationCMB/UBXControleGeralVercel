-- Status do pedido: Finalizado, reabrir e desautorizar (segunda etapa, item 1.3).
-- Rodar inteiro no editor SQL do Supabase. É uma transação só: se algo falhar, nada muda.
-- "Finalizado" não é um valor novo do status: o pedido continua 'Autorizado' no banco e ganha finalizado_em.
begin;

-- 1) Campos
alter table public.pedidos_solicitados add column finalizado_em timestamptz, add column finalizado_por text;
alter table public.pedidos_solicitados_receita add column finalizado_em timestamptz, add column finalizado_por text;
alter table public.pedidos_solicitados_fluxo add column finalizado_sem_lancar numeric(14,2) not null default 0;
alter table public.pedidos_solicitados_fluxo_receita add column finalizado_sem_lancar numeric(14,2) not null default 0;

-- Histórico das mudanças de status. RLS sem policy: só o servidor lê.
create table public.pedido_status_historico (
  id bigint generated always as identity primary key,
  projeto_id integer not null references public.projetos(id),
  modulo text not null check (modulo in ('pagamentos', 'recebimentos')),
  pedido_id bigint not null,
  de text not null,
  para text not null,
  usuario text not null,
  motivo text not null,
  criado_em timestamptz not null default now()
);
create index on public.pedido_status_historico (modulo, pedido_id);
alter table public.pedido_status_historico enable row level security;

-- 2) A sobra finalizada deixa de consumir o orçamento
create or replace function public.atualizar_valor_pedidos_solicitados() returns trigger language plpgsql as $$
begin
  update controle_orcamento co set valor_pedidos_solicitados = t.total
  from (
    select c.id, coalesce(sum(psf.valor_referente - psf.finalizado_sem_lancar), 0) + coalesce(max(r.valor), 0) as total
    from controle_orcamento c
    left join pedidos_solicitados_fluxo psf on psf.projeto_id = c.projeto_id and psf.empresa = c.empresa and psf.categoria = c.categoria
      and psf.mes = c.mes and psf.ano = c.ano and psf.status not in ('Não Autorizado', 'Cancelado')
    left join realocacao_reservas r on r.modulo = 'pagamentos' and r.projeto_id = c.projeto_id and r.empresa = c.empresa
      and r.categoria = c.categoria and r.mes = c.mes and r.ano = c.ano
    group by c.id
  ) t
  where co.id = t.id and co.valor_pedidos_solicitados is distinct from t.total;
  return null;
end $$;

create or replace function public.atualizar_valor_pedidos_solicitados_receita() returns trigger language plpgsql as $$
begin
  update controle_orcamento_receita co set valor_pedidos_solicitados = t.total
  from (
    select c.id, coalesce(sum(psf.valor_referente - psf.finalizado_sem_lancar), 0) + coalesce(max(r.valor), 0) as total
    from controle_orcamento_receita c
    left join pedidos_solicitados_fluxo_receita psf on psf.projeto_id = c.projeto_id and psf.empresa = c.empresa and psf.categoria = c.categoria
      and psf.mes = c.mes and psf.ano = c.ano and psf.status not in ('Não Autorizado', 'Cancelado')
    left join realocacao_reservas r on r.modulo = 'recebimentos' and r.projeto_id = c.projeto_id and r.empresa = c.empresa
      and r.categoria = c.categoria and r.mes = c.mes and r.ano = c.ano
    group by c.id
  ) t
  where co.id = t.id and co.valor_pedidos_solicitados is distinct from t.total;
  return null;
end $$;

-- 3) Peças comuns. p_modulo: 'pagamentos' ou 'recebimentos'.
create or replace function public.pedido_nomes(p_modulo text, out pedido text, out fluxo text, out contas text,
  out col_status text, out orcamento text, out cfg text) language sql immutable as $$
  select case p_modulo when 'pagamentos' then 'pedidos_solicitados' when 'recebimentos' then 'pedidos_solicitados_receita' end,
         case p_modulo when 'pagamentos' then 'pedidos_solicitados_fluxo' when 'recebimentos' then 'pedidos_solicitados_fluxo_receita' end,
         case p_modulo when 'pagamentos' then 'controle_pagamentos' when 'recebimentos' then 'controle_recebimento' end,
         case p_modulo when 'pagamentos' then 'status_pagamento' else 'status_recebimento' end,
         case p_modulo when 'pagamentos' then 'controle_orcamento' else 'controle_orcamento_receita' end,
         case p_modulo when 'pagamentos' then 'fluxo_sistema' else 'fluxo_sistema_receita' end
$$;

-- Marca como finalizado: a sobra (o que não foi lançado) fica gravada por parcela; as contas cobrem as parcelas mais antigas.
create or replace function public.pedido_marcar_finalizado(p_modulo text, p_pedido bigint, p_usuario text, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare n record; v_projeto integer; v_lancado numeric;
begin
  select * into n from pedido_nomes(p_modulo);
  execute format('select projeto_id from %I where id = $1', n.pedido) into v_projeto using p_pedido;
  execute format('select coalesce(sum(valor_pagar), 0) from %I where pedido_id = $1', n.contas) into v_lancado using p_pedido;
  execute format($f$
    with p as (
      select id, valor_referente as v, sum(valor_referente) over (order by ano, mes, id) - valor_referente as antes
      from %1$I where pedido_id = $1
    )
    update %1$I f set finalizado_sem_lancar = greatest(p.v - greatest($2 - p.antes, 0), 0) from p where f.id = p.id
  $f$, n.fluxo) using p_pedido, v_lancado;
  execute format('update %I set finalizado_em = now(), finalizado_por = $2 where id = $1', n.pedido) using p_pedido, p_usuario;
  insert into pedido_status_historico (projeto_id, modulo, pedido_id, de, para, usuario, motivo)
  values (v_projeto, p_modulo, p_pedido, 'Autorizado', 'Finalizado', p_usuario, p_motivo);
end $$;

create or replace function public.pedido_marcar_reaberto(p_modulo text, p_pedido bigint, p_usuario text, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare n record; v_projeto integer;
begin
  select * into n from pedido_nomes(p_modulo);
  execute format('select projeto_id from %I where id = $1', n.pedido) into v_projeto using p_pedido;
  execute format('update %I set finalizado_sem_lancar = 0 where pedido_id = $1 and finalizado_sem_lancar <> 0', n.fluxo) using p_pedido;
  execute format('update %I set finalizado_em = null, finalizado_por = null where id = $1', n.pedido) using p_pedido;
  insert into pedido_status_historico (projeto_id, modulo, pedido_id, de, para, usuario, motivo)
  values (v_projeto, p_modulo, p_pedido, 'Finalizado', 'Autorizado', p_usuario, p_motivo);
end $$;

-- Finalização automática: autorizado, total lançado atinge o valor E todas as contas pagas.
create or replace function public.pedido_avaliar(p_modulo text, p_pedido bigint, p_motivo text default 'Tudo lançado e pago')
returns boolean language plpgsql security definer set search_path = public as $$
declare n record; ped record; c record;
begin
  select * into n from pedido_nomes(p_modulo);
  execute format('select status::text as status, coalesce(cancelado, false) as cancelado, valor_pedido, finalizado_em from %I where id = $1', n.pedido)
    into ped using p_pedido;
  if ped.status is distinct from 'Autorizado' or ped.cancelado or ped.finalizado_em is not null or coalesce(ped.valor_pedido, 0) <= 0 then
    return false;
  end if;
  execute format('select count(*) as n, coalesce(sum(valor_pagar), 0) as lancado,
      count(*) filter (where not (%I = 3 or valor_pagamento is not null) or %I is null and valor_pagamento is null) as abertas
    from %I where pedido_id = $1', n.col_status, n.col_status, n.contas) into c using p_pedido;
  if c.n = 0 or c.abertas > 0 or c.lancado < ped.valor_pedido - 0.005 then return false; end if;
  perform pedido_marcar_finalizado(p_modulo, p_pedido, 'sistema', p_motivo);
  return true;
end $$;

-- 4) Ações do administrador (o servidor confere o perfil antes de chamar)
create or replace function public.pedido_finalizar(p_modulo text, p_pedido bigint, p_usuario text, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare n record; ped record;
begin
  select * into n from pedido_nomes(p_modulo);
  if length(btrim(coalesce(p_motivo, ''))) < 5 then raise exception 'Informe o motivo (mínimo 5 letras).'; end if;
  execute format('select status::text as status, coalesce(cancelado, false) as cancelado, finalizado_em from %I where id = $1 for update', n.pedido)
    into ped using p_pedido;
  if ped.status is distinct from 'Autorizado' or ped.cancelado then raise exception 'Só pedido autorizado pode ser finalizado.'; end if;
  if ped.finalizado_em is not null then raise exception 'O pedido já está finalizado.'; end if;
  if exists (select 1 from realocacoes where modulo = p_modulo and pedido_id = p_pedido and status = 'Aguardando Autorização') then
    raise exception 'Há uma realocação aguardando autorização para este pedido.';
  end if;
  perform pedido_marcar_finalizado(p_modulo, p_pedido, p_usuario, btrim(p_motivo));
end $$;

create or replace function public.pedido_reabrir(p_modulo text, p_pedido bigint, p_usuario text, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare n record; ped record; v_trava boolean; v_falta text;
begin
  select * into n from pedido_nomes(p_modulo);
  if length(btrim(coalesce(p_motivo, ''))) < 5 then raise exception 'Informe o motivo (mínimo 5 letras).'; end if;
  execute format('select projeto_id, finalizado_em, coalesce(cancelado, false) as cancelado from %I where id = $1 for update', n.pedido)
    into ped using p_pedido;
  if ped.finalizado_em is null or ped.cancelado then raise exception 'Só pedido finalizado pode ser reaberto.'; end if;
  -- projeto com trava (fluxos 1 e 4): o saldo do mês atual ou futuro precisa comportar a sobra de volta
  select valor in ('1', '4') into v_trava from config where chave = n.cfg and projeto_id = ped.projeto_id;
  if v_trava then
    execute format($f$
      select string_agg(format('%%s / %%s %%s/%%s', s.empresa, s.categoria, s.mes, s.ano), '; ')
      from (select empresa, categoria, mes, ano, sum(finalizado_sem_lancar) as volta from %I
            where pedido_id = $1 and finalizado_sem_lancar > 0 group by 1, 2, 3, 4) s
      left join %I o on o.projeto_id = $2 and o.empresa = s.empresa and o.categoria = s.categoria and o.mes = s.mes and o.ano = s.ano
      where make_date(s.ano, s.mes, 1) >= date_trunc('month', now() at time zone 'America/Sao_Paulo')::date
        and coalesce(o.saldo, 0) < s.volta
    $f$, n.fluxo, n.orcamento) into v_falta using p_pedido, ped.projeto_id;
    if v_falta is not null then raise exception 'Sem saldo de orçamento para reabrir: %', v_falta; end if;
  end if;
  perform pedido_marcar_reaberto(p_modulo, p_pedido, p_usuario, btrim(p_motivo));
end $$;

-- Autorizado -> Aguardando Autorização: só sem conta paga ou enviada ao banco. As contas em aberto são excluídas.
create or replace function public.pedido_desautorizar(p_modulo text, p_pedido bigint, p_usuario text, p_motivo text)
returns integer language plpgsql security definer set search_path = public as $$
declare n record; ped record; v_presas integer; v_apagadas integer;
begin
  select * into n from pedido_nomes(p_modulo);
  if length(btrim(coalesce(p_motivo, ''))) < 5 then raise exception 'Informe o motivo (mínimo 5 letras).'; end if;
  execute format('select projeto_id, status::text as status, coalesce(cancelado, false) as cancelado, finalizado_em from %I where id = $1 for update', n.pedido)
    into ped using p_pedido;
  if ped.status is distinct from 'Autorizado' or ped.cancelado then raise exception 'Só pedido autorizado pode ser desautorizado.'; end if;
  if ped.finalizado_em is not null then raise exception 'Pedido finalizado: reabra antes de desautorizar.'; end if;
  if exists (select 1 from realocacoes where modulo = p_modulo and pedido_id = p_pedido and status = 'Aguardando Autorização') then
    raise exception 'Há uma realocação aguardando autorização para este pedido.';
  end if;
  -- 2 = enviado para o banco (só pagamentos), 3 = pago/recebido
  execute format('select count(*) from %I where pedido_id = $1 and (%I in (2, 3) or valor_pagamento is not null)', n.contas, n.col_status)
    into v_presas using p_pedido;
  if v_presas > 0 then raise exception 'Há % conta(s) paga(s) ou enviada(s) ao banco: não dá para desautorizar.', v_presas; end if;
  execute format('delete from %I where pedido_id = $1', n.contas) using p_pedido;
  get diagnostics v_apagadas = row_count;
  execute format('update %I set status = ''Aguardando Autorização'', data_autorizacao = null, usuario_autorizador = null where id = $1', n.pedido) using p_pedido;
  execute format('update %I set status = ''Aguardando Autorização'' where pedido_id = $1', n.fluxo) using p_pedido;
  insert into pedido_status_historico (projeto_id, modulo, pedido_id, de, para, usuario, motivo)
  values (ped.projeto_id, p_modulo, p_pedido, 'Autorizado', 'Aguardando Autorização', p_usuario, btrim(p_motivo));
  return v_apagadas;
end $$;

-- 5) Gatilhos
-- Antes: pedido finalizado não aceita conta nova nem aumento de valor.
create or replace function public.conta_bloqueia_finalizado() returns trigger language plpgsql security definer set search_path = public as $$
declare n record; v_finalizado timestamptz;
begin
  if new.pedido_id is null then return new; end if;
  -- OLD só existe no UPDATE
  if tg_op = 'UPDATE' then
    if new.pedido_id is not distinct from old.pedido_id and coalesce(new.valor_pagar, 0) <= coalesce(old.valor_pagar, 0) then
      return new;
    end if;
  end if;
  select * into n from pedido_nomes(tg_argv[0]);
  execute format('select finalizado_em from %I where id = $1', n.pedido) into v_finalizado using new.pedido_id;
  if v_finalizado is not null then
    raise exception 'Pedido #% está finalizado: reabra o pedido para lançar conta.', new.pedido_id;
  end if;
  return new;
end $$;

-- Depois: conta excluída ou reduzida reabre; pagamento desfeito reabre o que o sistema finalizou; e reavalia.
create or replace function public.conta_avalia_pedido() returns trigger language plpgsql security definer set search_path = public as $$
declare n record; v_pedido bigint; ped record; c record; v_reabre boolean;
begin
  select * into n from pedido_nomes(tg_argv[0]);
  if tg_op = 'DELETE' then v_pedido := old.pedido_id; else v_pedido := new.pedido_id; end if;
  if v_pedido is null then return null; end if;
  execute format('select finalizado_em, finalizado_por, valor_pedido, coalesce(cancelado, false) as cancelado from %I where id = $1', n.pedido)
    into ped using v_pedido;
  if ped.finalizado_em is not null and not ped.cancelado then
    v_reabre := tg_op = 'DELETE';
    if tg_op = 'UPDATE' then v_reabre := coalesce(new.valor_pagar, 0) < coalesce(old.valor_pagar, 0); end if;
    if not v_reabre and ped.finalizado_por = 'sistema' then
      execute format('select exists (select 1 from %I where pedido_id = $1 and not (coalesce(%I, 0) = 3 or valor_pagamento is not null))', n.contas, n.col_status)
        into v_reabre using v_pedido;
    end if;
    if v_reabre then
      perform pedido_marcar_reaberto(tg_argv[0], v_pedido, 'sistema',
        case when tg_op = 'DELETE' then 'Conta excluída' else 'Conta alterada (valor reduzido ou pagamento desfeito)' end);
    end if;
  end if;
  perform pedido_avaliar(tg_argv[0], v_pedido);
  return null;
end $$;

create trigger trigger_bloqueia_finalizado before insert or update of valor_pagar, pedido_id on public.controle_pagamentos
  for each row execute function conta_bloqueia_finalizado('pagamentos');
create trigger trigger_bloqueia_finalizado before insert or update of valor_pagar, pedido_id on public.controle_recebimento
  for each row execute function conta_bloqueia_finalizado('recebimentos');
create trigger trigger_avalia_pedido after insert or delete or update of valor_pagar, valor_pagamento, status_pagamento, pedido_id on public.controle_pagamentos
  for each row execute function conta_avalia_pedido('pagamentos');
create trigger trigger_avalia_pedido after insert or delete or update of valor_pagar, valor_pagamento, status_recebimento, pedido_id on public.controle_recebimento
  for each row execute function conta_avalia_pedido('recebimentos');

-- Autorizar um pedido que já tem tudo pago finaliza; cancelar limpa a finalização.
create or replace function public.pedido_apos_status() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status::text = 'Autorizado' and old.status is distinct from new.status then
    perform pedido_avaliar(tg_argv[0], new.id);
  end if;
  return null;
end $$;
create or replace function public.pedido_cancelado_limpa() returns trigger language plpgsql as $$
begin
  if new.cancelado then new.finalizado_em := null; new.finalizado_por := null; end if;
  return new;
end $$;
create trigger trigger_avalia_status after update of status on public.pedidos_solicitados for each row execute function pedido_apos_status('pagamentos');
create trigger trigger_avalia_status after update of status on public.pedidos_solicitados_receita for each row execute function pedido_apos_status('recebimentos');
create trigger trigger_limpa_finalizado before update on public.pedidos_solicitados for each row execute function pedido_cancelado_limpa();
create trigger trigger_limpa_finalizado before update on public.pedidos_solicitados_receita for each row execute function pedido_cancelado_limpa();

-- Realocação de centro não vale para pedido finalizado (reabrir antes)
create or replace function public.realocacao_bloqueia_finalizado() returns trigger language plpgsql security definer set search_path = public as $$
declare n record; v_finalizado timestamptz;
begin
  select * into n from pedido_nomes(new.modulo);
  execute format('select finalizado_em from %I where id = $1', n.pedido) into v_finalizado using new.pedido_id;
  if v_finalizado is not null then raise exception 'Pedido finalizado: reabra antes de realocar.'; end if;
  return new;
end $$;
create trigger trigger_bloqueia_finalizado before insert on public.realocacoes for each row execute function realocacao_bloqueia_finalizado();

-- 6) Só o servidor chama as funções
revoke execute on function public.pedido_marcar_finalizado(text, bigint, text, text), public.pedido_marcar_reaberto(text, bigint, text, text),
  public.pedido_avaliar(text, bigint, text), public.pedido_finalizar(text, bigint, text, text), public.pedido_reabrir(text, bigint, text, text),
  public.pedido_desautorizar(text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.pedido_finalizar(text, bigint, text, text), public.pedido_reabrir(text, bigint, text, text),
  public.pedido_desautorizar(text, bigint, text, text), public.pedido_avaliar(text, bigint, text) to service_role;

-- 7) Pedidos que já existem: finaliza só os que têm tudo lançado e pago. Os com sobra continuam Autorizado.
select count(*) filter (where pedido_avaliar('pagamentos', id, 'Migração: tudo lançado e pago')) as compras_finalizadas
from public.pedidos_solicitados where status::text = 'Autorizado' and coalesce(cancelado, false) = false;
select count(*) filter (where pedido_avaliar('recebimentos', id, 'Migração: tudo lançado e pago')) as vendas_finalizadas
from public.pedidos_solicitados_receita where status::text = 'Autorizado' and coalesce(cancelado, false) = false;

commit;

-- Conferência (rodar depois):
-- select modulo, count(*) from pedido_status_historico group by modulo;
