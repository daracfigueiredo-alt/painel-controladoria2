-- =====================================================================
-- 0083 — Fotografia da base montada no banco, em chamadas curtas (27/12/2026)
--
-- Erro real depois da 0082 (27/12/2026): a advbox-sync parou por WallClockTime (150 s) na parte 7 de 13.
-- O lote 60 ficou em montagem (não virou base: a 0082 funcionou) e o 59, parcial, seguiu como base.
-- Tempos reais: leitura + retrato 75 s; importar_arquivo de 6 a 15 s por parte de 500; advbox_tarefas_gravar
-- de 9 a 14 s por 2.000 tarefas. O service_role não tem tempo limite próprio e herda os 8 s do authenticator.
--
-- 1) Vínculo sem remetente (0033) só quando há linha candidata. A consulta varre o histórico inteiro
--    (medido pela controladoria: 7,3 s sozinha) e só serve a linhas do Excel com método chave_estavel;
--    as do Atlas (atlas_id) e da API do ADVBOX (advbox_id) nunca são candidatas. Resultado igual.
-- 2) Comparação com a importação anterior (_gerar_eventos_importacao): as tarefas unificadas eram achadas
--    percorrendo a tabela de tarefas inteira para cada linha (local: 0,4 s com 11.700 tarefas, 2,3 s com
--    61.700). Agora pelos índices (unificada_em e id). Mesmo conjunto: coalesce(g.unificada_em, g.id) = P
--    <=> g.unificada_em = P, ou g.unificada_em nulo e g.id = P.
-- 3) Montagem no banco. A Edge Function abre o lote (0082), CARREGA as linhas numa área de espera
--    (importacao_lote_carregar, até 2.000 por chamada, sem processar) e chama importacao_lote_processar
--    quantas vezes precisar: cada chamada importa partes de 500 por no máximo alguns segundos e fecha o
--    lote quando a última entra. Se a função parar (tempo de parede), a rotina controladoria_lotes_montagem
--    (a cada minuto, no banco) continua de onde parou e fecha. Partes já importadas não se repetem
--    (nome e hash fixos por lote e parte). Até o fechamento, a base atual continua a anterior.
-- 4) service_role com tempo limite de 60 s (herdava 8 s). Recarrega a configuração do PostgREST.
-- Reaplicável.
-- =====================================================================
begin;

-- ---------------------------------------------------------------- 1) vínculo sem remetente só com candidata
do $$
declare d text;
  a text := 'if coalesce((select (valor #>> ''{}'')::boolean from parametros where chave = ''importacao_vinculo_sem_remetente''), true) then';
begin
  d := pg_get_functiondef('public._importar_arquivo_base(text,text,jsonb,bigint,timestamptz)'::regprocedure);
  if position('0083: só com candidata' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
    raise exception '0083: trecho esperado não encontrado (uma vez) em _importar_arquivo_base';
  end if;
  execute replace(d, a, '-- 0083: só com candidata (linha do Excel sem tarefa conhecida); Atlas e API do ADVBOX nunca são' || chr(10) ||
    '  if coalesce((select (valor #>> ''{}'')::boolean from parametros where chave = ''importacao_vinculo_sem_remetente''), true)' || chr(10) ||
    '     and exists (select 1 from _vinc v where v.metodo = ''chave_estavel'' and not exists (select 1 from tarefas t where t.chave_identificacao = v.chave)) then');
end $$;

-- ---------------------------------------------------------------- 2) tarefas unificadas pelos índices
do $$
declare d text;
  a text := 'x.tarefa_id in (select g.id from tarefas g, tarefas me where me.id = l.tarefa_id /* 0033: principal */ and coalesce(g.unificada_em, g.id) = coalesce(me.unificada_em, me.id))';
begin
  d := pg_get_functiondef('public._gerar_eventos_importacao(bigint,timestamptz)'::regprocedure);
  if position('0083: pelos índices' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
    raise exception '0083: trecho esperado não encontrado (uma vez) em _gerar_eventos_importacao';
  end if;
  execute replace(d, a, 'x.tarefa_id in (/* 0083: pelos índices */ select g.id from tarefas me join tarefas g on g.unificada_em = coalesce(me.unificada_em, me.id) where me.id = l.tarefa_id'
    || ' union all select g.id from tarefas me join tarefas g on g.id = coalesce(me.unificada_em, me.id) and g.unificada_em is null where me.id = l.tarefa_id)');
end $$;

-- ---------------------------------------------------------------- 3) montagem no banco
alter table public.lotes_importacao add column if not exists montagem_total int;
alter table public.lotes_importacao add column if not exists montagem_erro text;
alter table public.lotes_importacao add column if not exists montagem_tentativas int not null default 0;

-- área de espera: linhas da fotografia ainda não importadas (apagadas no fechamento; não é histórico)
create table if not exists public.lotes_montagem_linhas (
  lote_id  bigint not null references public.lotes_importacao(id),
  n        int not null check (n >= 1),
  linha    jsonb not null,
  primary key (lote_id, n)
);
alter table public.lotes_montagem_linhas enable row level security;
revoke all on public.lotes_montagem_linhas from anon, authenticated;

create or replace function public.importacao_lote_carregar(p_lote bigint, p_inicio int, p_linhas jsonb, p_total int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_lote lotes_importacao; v_n int;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  if jsonb_typeof(p_linhas) <> 'array' or jsonb_array_length(p_linhas) = 0 then raise exception 'Lista de linhas inválida'; end if;
  if jsonb_array_length(p_linhas) > 2000 then raise exception 'No máximo 2.000 linhas por chamada'; end if;
  if p_inicio < 1 or p_total < 1 or p_inicio + jsonb_array_length(p_linhas) - 1 > p_total then raise exception 'Posição inválida'; end if;
  select * into v_lote from lotes_importacao where id = p_lote for update;
  if not found or not v_lote.em_montagem then raise exception 'Lote % não está em montagem', p_lote; end if;
  if v_lote.montagem_total is not null and v_lote.montagem_total <> p_total then
    raise exception 'Lote % foi aberto para % linhas, não %', p_lote, v_lote.montagem_total, p_total;
  end if;
  update lotes_importacao set montagem_total = p_total where id = p_lote and montagem_total is null;
  insert into lotes_montagem_linhas (lote_id, n, linha)
  select p_lote, p_inicio + (o - 1)::int, e from jsonb_array_elements(p_linhas) with ordinality t(e, o)
  on conflict (lote_id, n) do nothing;
  select count(*) into v_n from lotes_montagem_linhas where lote_id = p_lote;
  return jsonb_build_object('lote_id', p_lote, 'carregadas', v_n, 'total', p_total);
end $$;

-- importa as partes que faltam, por no máximo p_segundos (a parte em curso termina), e fecha no fim
create or replace function public.importacao_lote_processar(p_lote bigint, p_segundos numeric default 4)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_lote lotes_importacao; v_ini timestamptz := clock_timestamp(); v_tam int := 500;
  v_partes int; v_feitas int := 0; v_agora int := 0; k int; v_hash text; v_lin jsonb; v_res jsonb; v_fech jsonb;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  if not pg_try_advisory_xact_lock(hashtext('controladoria_lote_montagem'), p_lote::int) then
    return jsonb_build_object('lote_id', p_lote, 'ocupado', true, 'final', false);   -- outra chamada está processando este lote
  end if;
  select * into v_lote from lotes_importacao where id = p_lote;
  if not found then raise exception 'Lote % inexistente', p_lote; end if;
  if not v_lote.em_montagem then return jsonb_build_object('lote_id', p_lote, 'final', true, 'ja_fechado', true); end if;
  if v_lote.montagem_total is null or (select count(*) from lotes_montagem_linhas where lote_id = p_lote) <> v_lote.montagem_total then
    raise exception 'Lote %: linhas ainda não carregadas por inteiro', p_lote;
  end if;
  v_partes := ceil(v_lote.montagem_total / v_tam::numeric);
  for k in 0 .. v_partes - 1 loop
    v_hash := encode(sha256(convert_to('controladoria|lote|' || p_lote || '|parte|' || k, 'UTF8')), 'hex');
    if exists (select 1 from importacoes where hash_arquivo = v_hash and status = 'concluida') then v_feitas := v_feitas + 1; continue; end if;
    exit when v_agora > 0 and clock_timestamp() - v_ini > make_interval(secs => p_segundos);   -- ao menos uma parte por chamada
    select jsonb_agg(linha order by n) into v_lin from lotes_montagem_linhas
     where lote_id = p_lote and n between k * v_tam + 1 and (k + 1) * v_tam;
    v_res := importar_arquivo(coalesce(v_lote.descricao, 'Fotografia ' || p_lote) || ' (parte ' || (k + 1) || ' de ' || v_partes || ')',
                              v_hash, v_lin, p_lote, v_lote.data_exportacao, true);
    if v_res->>'status' <> 'concluida' then
      raise exception 'Lote %, parte % de %: %', p_lote, k + 1, v_partes, coalesce(v_res->>'mensagem', v_res->>'status');
    end if;
    -- as tabelas temporárias da importação só somem no fim da transação; aqui vêm várias partes seguidas
    if to_regclass('pg_temp._vinc') is not null then drop table pg_temp._vinc; end if;
    if to_regclass('pg_temp._fb')   is not null then drop table pg_temp._fb;   end if;
    if to_regclass('pg_temp._l')    is not null then drop table pg_temp._l;    end if;
    if to_regclass('pg_temp._cmp')  is not null then drop table pg_temp._cmp;  end if;
    v_feitas := v_feitas + 1; v_agora := v_agora + 1;
  end loop;
  if v_feitas = v_partes then
    v_fech := importacao_lote_fechar(p_lote, v_lote.montagem_total);
    delete from lotes_montagem_linhas where lote_id = p_lote;
    update lotes_importacao set montagem_erro = null where id = p_lote and montagem_erro is not null;
  end if;
  return jsonb_build_object('lote_id', p_lote, 'partes', v_partes, 'feitas', v_feitas, 'nesta_chamada', v_agora,
    'novas', (select coalesce(sum(tarefas_novas), 0) from importacoes where lote_id = p_lote and status = 'concluida'),
    'ja_conhecidas', (select coalesce(sum(tarefas_vinculadas), 0) from importacoes where lote_id = p_lote and status = 'concluida'),
    'rejeitadas', (select coalesce(sum(linhas_rejeitadas), 0) from importacoes where lote_id = p_lote and status = 'concluida'),
    'final', v_feitas = v_partes, 'fechamento', v_fech, 'segundos', round(extract(epoch from clock_timestamp() - v_ini)::numeric, 1));
end $$;

revoke execute on function public.importacao_lote_carregar(bigint, int, jsonb, int), public.importacao_lote_processar(bigint, numeric) from public, anon;
grant execute on function public.importacao_lote_carregar(bigint, int, jsonb, int), public.importacao_lote_processar(bigint, numeric) to authenticated;

-- rotina (pg_cron, a cada minuto): termina as montagens que a Edge Function não terminou
create or replace function public._importacao_lotes_continuar() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; v jsonb; saida jsonb := '[]';
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);   -- importar_arquivo confere is_admin()
  for r in select l.id from lotes_importacao l
            where l.em_montagem and l.montagem_total is not null and l.montagem_tentativas < 5
              and l.criado_em > now() - interval '6 hours'
              and (select count(*) from lotes_montagem_linhas m where m.lote_id = l.id) = l.montagem_total
            order by l.id loop
    begin
      v := importacao_lote_processar(r.id, 50);
      -- sincronização do Atlas terminada aqui: "em andamento" no Atlas = início da tratativa (o que a atlas-sync faria)
      if (v->>'final')::boolean and (select descricao from lotes_importacao where id = r.id) like 'Atlas — sincronização%' then
        v := v || jsonb_build_object('em_andamento', atlas_registrar_em_andamento(r.id));
      end if;
      saida := saida || v;
    exception when others then
      update lotes_importacao set montagem_erro = left(sqlerrm, 500), montagem_tentativas = montagem_tentativas + 1 where id = r.id;
      perform registrar_log_integracao('sistema', 'erro', 'montagem_fotografia', 'Lote ' || r.id || ': ' || left(sqlerrm, 300),
                                       jsonb_build_object('lote_id', r.id));
      saida := saida || jsonb_build_object('lote_id', r.id, 'erro', left(sqlerrm, 300));
    end;
  end loop;
  return saida;
end $$;
revoke execute on function public._importacao_lotes_continuar() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice '0083: pg_cron não instalado neste banco; rotina de montagem não criada.';
    return;
  end if;
  execute $x$select cron.unschedule(jobid) from cron.job where jobname = 'controladoria_lotes_montagem'$x$;
  execute $x$select cron.schedule('controladoria_lotes_montagem', '* * * * *',
    'set statement_timeout = ''5min''; select public._importacao_lotes_continuar() where exists (select 1 from public.lotes_importacao where em_montagem and montagem_total is not null and montagem_tentativas < 5 and criado_em > now() - interval ''6 hours'')')$x$;
end $$;

-- a advbox-sync ganha a ação "fotografia" (antes vinha junto com "tarefas")
do $$
declare d text; a text := '''criar_tarefa'',''conferir_criacao'',''agendada'')';
begin
  d := pg_get_functiondef('public.advbox_conferir_acesso(text)'::regprocedure);
  if position('''fotografia''' in d) > 0 then return; end if;
  if position(a in d) = 0 then raise exception '0083: lista de ações não encontrada em advbox_conferir_acesso'; end if;
  execute replace(d, a, '''criar_tarefa'',''conferir_criacao'',''agendada'',''fotografia'')');
end $$;

-- ---------------------------------------------------------------- 4) service_role: 60 s (herdava os 8 s do authenticator)
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'alter role service_role set statement_timeout = ''60s''';
  end if;
exception when insufficient_privilege then
  raise notice '0083: sem permissão para mudar o tempo limite do service_role (fica como está).';
end $$;

commit;

notify pgrst, 'reload config';   -- o PostgREST relê o tempo limite de cada papel
