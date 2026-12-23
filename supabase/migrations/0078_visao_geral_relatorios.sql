-- =====================================================================
-- 0078 — Visão geral com os 4 relatórios diários (23/12/2026)
-- Pedido da controladoria (23/12/2026): o menu "Visão geral" passa a mostrar, com relatório de cada ponto,
-- sempre separado por equipe e por colaborador:
--   1. Produtividade diária: tarefas concluídas no dia;
--   2. Prazos em aberto: quantos ficaram em aberto, cada um com responsável e data;
--   3. Prazos fatais do dia seguinte (próximo dia útil; se o dia escolhido é sexta, inclui sábado, domingo e segunda);
--   4. Cumprimento dos prazos fatais do dia: cumpridos, cumpridos com atraso e em aberto, com justificativa e responsável.
-- "Importante obter esses dados do ADVBOX e do Atlas": as tarefas vêm da base atual (Atlas pela atlas-sync e,
-- com advbox_tarefas_na_base ligado, ADVBOX) e TAMBÉM do retrato do ADVBOX lido pela API (advbox_tarefas_cache)
-- que ainda não está na base. Uma tarefa nunca é contada duas vezes (o ID do ADVBOX é a chave).
--
-- Prazo fatal = PF Judicial (anotação "PF: dd/mm" das Observações; no Atlas, o prazo fatal dele) ou, sem essa
-- anotação, o "Prazo fatal" da própria tarefa. Concluída no dia = Data Conclusão no dia (horário de Brasília).
-- O retrato é o de agora: para um dia passado, "em aberto" = sem conclusão até o fim daquele dia.
--
-- Justificativa do prazo em aberto (mais recente vale): registrada nesta tela (prazo_justificativas, imutável;
-- pela controladoria, pela diretoria, pelo líder da equipe ou pelo próprio responsável), pedido de
-- reagendamento (solicitações) ou exceção de D-4 / pedido de reagendamento registrados como evento.
-- Visibilidade: a mesma das tarefas (controladoria e diretoria veem tudo; líder, a equipe; peticionador, as suas).
-- =====================================================================

-- ---------------------------------------------------------------- justificativas registradas nesta tela
create table if not exists public.prazo_justificativas (
  id            bigint generated always as identity primary key,
  chave         text not null check (chave ~ '^(AT|AB|T|L):[0-9a-z-]{1,64}$'),   -- AT:<uuid do Atlas>, AB:<id do ADVBOX>, T:<tarefa>, L:<linha>
  prazo         date not null,
  justificativa text not null check (length(btrim(justificativa)) between 5 and 2000),
  por           uuid not null,
  por_nome      text,
  em            timestamptz not null default now()
);
create index if not exists prazo_justificativas_chave on public.prazo_justificativas (chave, prazo, em desc);
alter table public.prazo_justificativas enable row level security;   -- sem política: só pelas funções abaixo
drop trigger if exists prazo_justificativas_imutavel on public.prazo_justificativas;
create trigger prazo_justificativas_imutavel before update or delete on public.prazo_justificativas
  for each row execute function public.tg_bloqueia_alteracao();
drop trigger if exists prazo_justificativas_sem_truncate on public.prazo_justificativas;
create trigger prazo_justificativas_sem_truncate before truncate on public.prazo_justificativas
  for each statement execute function public.tg_bloqueia_alteracao();
revoke all on public.prazo_justificativas from public, anon, authenticated;

-- ---------------------------------------------------------------- leituras seguras de texto do ADVBOX
create or replace function public._vg_data_br(p text) returns date
language plpgsql immutable set search_path = public as $$
begin
  return parse_data_br(nullif(btrim(p), ''));
exception when others then return null;
end $$;

create or replace function public._vg_instante_br(p text) returns timestamptz
language plpgsql stable set search_path = public as $$
begin
  if coalesce(btrim(p), '') !~ '^\d{2}/\d{2}/\d{4}( \d{2}:\d{2})?$' then return null; end if;
  return (to_timestamp(btrim(p), case when length(btrim(p)) > 10 then 'DD/MM/YYYY HH24:MI' else 'DD/MM/YYYY' end)::timestamp)
         at time zone 'America/Sao_Paulo';
exception when others then return null;
end $$;

-- ---------------------------------------------------------------- todas as tarefas visíveis (Atlas + ADVBOX)
create or replace function public._vg_tarefas()
returns table (chave text, origem text, tarefa_id bigint, compromisso text, processo_cnj text, partes text,
               responsavel_id bigint, responsavel text, equipe_id bigint, equipe text, data_tarefa date,
               prazo_fatal date, prazo_origem text, concluida_em timestamptz, link text)
language sql stable security definer set search_path = public as $$
  with vis as materialized (select pode_ler_tudo() as tudo, meus_colaboradores() as meus),   -- uma vez, não por linha
  base as (
    select l.* from linhas_importadas l
     where l.situacao = 'valida' and l.lote_id = (select lote_id from v_lote_atual)
  ),
  na_base as (select dados_brutos->>'_advbox_id' as advbox_id from base where dados_brutos ? '_advbox_id'),
  b as (
    select case when l.dados_brutos ? '_atlas_id' then 'AT:' || lower(l.dados_brutos->>'_atlas_id')
                when l.dados_brutos ? '_advbox_id' then 'AB:' || (l.dados_brutos->>'_advbox_id')
                when l.tarefa_id is not null then 'T:' || l.tarefa_id else 'L:' || l.id end as chave,
           case when l.dados_brutos ? '_atlas_id' then 'Atlas' else 'ADVBOX' end as origem,
           l.tarefa_id, l.compromisso, l.processo_cnj, l.partes, l.responsavel_id, null::text as resp_txt, l.data_agenda,
           coalesce(l.pf_judicial_anotado, l.pf_tarefa) as pf,
           case when l.pf_judicial_anotado is not null then 'PF Judicial' when l.pf_tarefa is not null then 'Prazo fatal da tarefa' end as pf_origem,
           l.data_conclusao, l.dados_brutos->>'_atlas_url' as link
      from base l
  ),
  -- ADVBOX lido pela API que ainda não está na base (opção "Tarefas do ADVBOX na base" desligada)
  c0 as (
    select c.advbox_id, c.linha, _vg_data_br(c.linha->>'Prazo fatal') as pf_t, _vg_data_br(c.linha->>'Data') as dt,
           nullif(btrim(c.linha->>'Destinatário'), '') as dest,
           case when (c.linha->'_advbox_responsaveis'->0->>'id') ~ '^\d{1,15}$' then (c.linha->'_advbox_responsaveis'->0->>'id')::bigint end as uid
      from advbox_tarefas_cache c
     where not exists (select 1 from na_base n where n.advbox_id = c.advbox_id)
  ),
  c as (
    select 'AB:' || c0.advbox_id as chave, 'ADVBOX' as origem, null::bigint as tarefa_id,
           nullif(btrim(c0.linha->>'Compromisso'), '') as compromisso, nullif(btrim(c0.linha->>'Processo (CNJ)'), '') as processo_cnj,
           nullif(btrim(c0.linha->>'Partes'), '') as partes,
           coalesce(cu.id, cn.id, cz.id) as responsavel_id, c0.dest as resp_txt, c0.dt as data_agenda,
           coalesce(pj.pfj, c0.pf_t) as pf,
           case when pj.pfj is not null then 'PF Judicial' when c0.pf_t is not null then 'Prazo fatal da tarefa' end as pf_origem,
           _vg_instante_br(c0.linha->>'Data Conclusão') as data_conclusao, null::text as link
      from c0
      left join colaboradores cu on cu.advbox_user_id = c0.uid
      left join colaboradores cn on cu.id is null and cn.nome_advbox = c0.dest
      left join lateral (select z.id from colaboradores z where cu.id is null and cn.id is null and c0.dest is not null
                            and _nome_normalizado(z.nome_advbox) = _nome_normalizado(c0.dest) order by z.id limit 1) cz on true
      left join lateral (select data_anotada(ultima_captura(c0.linha->>'Observações',
                                  '(?:^|[^a-z])(?:PF|Prazo[ \t]+Fatal)[ \t]*:?[ \t]*(\d{1,2}/\d{1,2}(?:/\d{2,4})?)'),
                                  coalesce(c0.pf_t, c0.dt)) as pfj) pj on true
  ),
  todas as (select * from b union all select * from c)
  select t.chave, t.origem, t.tarefa_id, t.compromisso, t.processo_cnj, t.partes, t.responsavel_id,
         coalesce(col.nome_advbox, t.resp_txt, 'SEM RESPONSÁVEL'), col.equipe_id, coalesce(e.nome, 'Sem equipe'),
         t.data_agenda, t.pf, t.pf_origem, t.data_conclusao, t.link
    from todas t
    cross join vis
    left join colaboradores col on col.id = t.responsavel_id
    left join equipes e on e.id = col.equipe_id
   where vis.tudo or t.responsavel_id = any(vis.meus)
$$;

-- ---------------------------------------------------------------- justificativa mais recente de um prazo
create or replace function public._vg_justificativa(p_chave text, p_tarefa bigint, p_prazo date)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(x) from (
    select j.justificativa as texto, 'Registrada no painel' as origem, j.por_nome as por, j.em
      from prazo_justificativas j where j.chave = p_chave and j.prazo = p_prazo
    union all
    select s.justificativa, 'Pedido de reagendamento (' || replace(s.status, '_', ' ') || ')', null, s.criada_em
      from solicitacoes s
     where p_tarefa is not null and s.tipo = 'reagendamento' and nullif(btrim(s.justificativa), '') is not null
       and (s.dados->>'tarefa_id') ~ '^\d+$' and (s.dados->>'tarefa_id')::bigint = p_tarefa
    union all
    select e.justificativa, case e.tipo when 'excecao_d4' then 'Exceção de D-4' else 'Pedido de reagendamento' end,
           e.colaborador_txt, coalesce(e.ocorrido_em, e.observado_em)
      from eventos e
     where p_tarefa is not null and e.tarefa_id = p_tarefa and e.tipo in ('pedido_reagendamento', 'excecao_d4')
       and nullif(btrim(e.justificativa), '') is not null
     order by 4 desc nulls last limit 1) x
$$;

-- ---------------------------------------------------------------- os 4 relatórios do dia
create or replace function public.visao_geral_relatorio(p_dia date default null, p_equipe bigint default null, p_colaborador bigint default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_dia date := coalesce(p_dia, hoje_brasilia());
  v_ate date;
  v_r jsonb;
begin
  if meu_papel() is null then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  if v_dia > hoje_brasilia() + 366 or v_dia < date '2020-01-01' then raise exception 'Dia inválido'; end if;
  -- "dia seguinte" = próximo dia de semana; de sexta (ou fim de semana) vai até segunda, para não perder sábado e domingo
  v_ate := v_dia + case extract(isodow from v_dia)::int when 5 then 3 when 6 then 2 else 1 end;

  with t as materialized (
    select x.*, (x.concluida_em at time zone 'America/Sao_Paulo')::date as dia_conclusao
      from _vg_tarefas() x
     where (p_equipe is null or x.equipe_id = p_equipe) and (p_colaborador is null or x.responsavel_id = p_colaborador)
  ),
  item as (
    select t.*, jsonb_build_object('chave', t.chave, 'origem', t.origem, 'compromisso', t.compromisso, 'processo', t.processo_cnj,
             'partes', t.partes, 'responsavel_id', t.responsavel_id, 'responsavel', t.responsavel, 'equipe_id', t.equipe_id,
             'equipe', t.equipe, 'data_tarefa', t.data_tarefa, 'prazo_fatal', t.prazo_fatal, 'prazo_origem', t.prazo_origem,
             'concluida_em', t.concluida_em, 'link', t.link) as j
      from t
  )
  select jsonb_build_object(
    'dia', v_dia,
    'seguinte', jsonb_build_object('de', v_dia + 1, 'ate', v_ate),
    'gerado_em', now(),
    'hoje', hoje_brasilia(),
    'fontes', jsonb_build_object(
       'atlas', (select count(*) from t where origem = 'Atlas'),
       'advbox', (select count(*) from t where origem = 'ADVBOX'),
       'atlas_atualizado_em', (select ultima_importacao_em from v_lote_atual),
       'advbox_lido_em', (select max(visto_em) from advbox_tarefas_cache)),
    -- 1. concluídas no dia
    'produtividade', coalesce((select jsonb_agg(i.j order by i.equipe, i.responsavel, i.concluida_em) from item i
                                where i.dia_conclusao = v_dia), '[]'),
    -- 2. prazos que ficaram em aberto (sem conclusão até o fim do dia), com a situação em relação ao dia
    'em_aberto', coalesce((select jsonb_agg(i.j || jsonb_build_object('situacao',
                              case when i.prazo_fatal < v_dia then 'vencido' when i.prazo_fatal = v_dia then 'no_dia' else 'a_vencer' end)
                              order by i.equipe, i.responsavel, i.prazo_fatal) from item i
                            where i.prazo_fatal is not null and (i.dia_conclusao is null or i.dia_conclusao > v_dia)), '[]'),
    -- 3. prazos fatais do dia seguinte
    'pf_seguinte', coalesce((select jsonb_agg(i.j || jsonb_build_object('situacao', case when i.concluida_em is null then 'pendente' else 'concluido' end)
                              order by i.equipe, i.responsavel, i.prazo_fatal) from item i
                              where i.prazo_fatal > v_dia and i.prazo_fatal <= v_ate), '[]'),
    -- 4. cumprimento dos prazos fatais do dia
    'pf_do_dia', coalesce((select jsonb_agg(i.j || jsonb_build_object(
                              'situacao', case when i.dia_conclusao is null then 'em_aberto' when i.dia_conclusao <= v_dia then 'cumprido' else 'cumprido_atraso' end,
                              'justificativa', case when i.dia_conclusao is null or i.dia_conclusao > v_dia then _vg_justificativa(i.chave, i.tarefa_id, i.prazo_fatal) end)
                              order by i.equipe, i.responsavel) from item i
                            where i.prazo_fatal = v_dia), '[]'))
    into v_r;
  return v_r;
end $$;

-- ---------------------------------------------------------------- registrar a justificativa de um prazo em aberto
create or replace function public.prazo_justificar(p_chave text, p_prazo date, p_justificativa text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_t record; v_papel text := meu_papel(); v_id bigint; v_nome text;
begin
  if v_papel is null then raise exception 'Acesso restrito' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_justificativa, ''))) < 5 then raise exception 'Escreva a justificativa (pelo menos 5 caracteres)'; end if;
  if length(p_justificativa) > 2000 then raise exception 'Justificativa longa demais (máximo 2.000 caracteres)'; end if;
  -- só um prazo que a pessoa vê (a mesma regra das tarefas) e com esse prazo fatal
  select * into v_t from _vg_tarefas() x where x.chave = p_chave and x.prazo_fatal = p_prazo limit 1;
  if not found then raise exception 'Prazo não encontrado entre as tarefas que você pode ver' using errcode = '42501'; end if;
  if v_t.concluida_em is not null and (v_t.concluida_em at time zone 'America/Sao_Paulo')::date <= p_prazo then
    raise exception 'Este prazo foi cumprido: não precisa de justificativa';
  end if;
  select coalesce(c.nome_advbox, u.email) into v_nome
    from auth.users u left join perfis p on p.user_id = u.id left join colaboradores c on c.id = p.colaborador_id
   where u.id = auth.uid();
  insert into prazo_justificativas (chave, prazo, justificativa, por, por_nome)
  values (p_chave, p_prazo, btrim(p_justificativa), auth.uid(), v_nome) returning id into v_id;
  return jsonb_build_object('id', v_id, 'justificativa', _vg_justificativa(p_chave, v_t.tarefa_id, p_prazo));
end $$;

revoke execute on function public._vg_data_br(text), public._vg_instante_br(text), public._vg_tarefas(),
  public._vg_justificativa(text, bigint, date) from public, anon, authenticated;
revoke execute on function public.visao_geral_relatorio(date, bigint, bigint), public.prazo_justificar(text, date, text) from public, anon;
grant execute on function public.visao_geral_relatorio(date, bigint, bigint), public.prazo_justificar(text, date, text) to authenticated;
