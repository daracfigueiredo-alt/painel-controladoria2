-- =====================================================================
-- 0072 — API do ADVBOX ligada ao painel da controladoria (01/12/2026)
-- Pedido da controladoria (01/12/2026): o ADVBOX passou a ter API (https://app.advbox.com.br/api/v1,
-- token Bearer, GET 30/min, POST 500/dia por rota). O ADVBOX continua em uso em paralelo ao Atlas.
-- Decisões (01/12/2026): trazer tarefas (fim do Excel), publicações/intimações, processos e clientes e
-- andamentos; ler E criar tarefas (criação só com confirmação da controladoria no painel).
--
--  * Tarefas: a Edge Function advbox-sync lê GET /posts (pendentes desde advbox_tarefas_desde + concluídas
--    nos últimos advbox_concluidas_dias) e grava o retrato em advbox_tarefas_cache. O banco converte cada
--    tarefa para a linha das 17 colunas do Excel (_advbox_post_para_linha). A tarefa é identificada pelo ID
--    real do ADVBOX (chave 'AB:<id>', método 'advbox_id'); se a extensão já tinha ligado esse ID a uma
--    tarefa, a linha vai para essa tarefa.
--    A base atual (v_lote_atual) é UMA fotografia só: com advbox_tarefas_na_base = true, cada fotografia
--    passa a ter as tarefas do Atlas + as do ADVBOX (a atlas-sync junta o retrato do ADVBOX; a advbox-sync
--    junta as linhas do Atlas da base atual). Começa DESLIGADO: a controladoria vê os números antes.
--  * Publicações: GET /publications (recebidas no período) entram como uma varredura completa do ADVBOX
--    (ext_registrar_varredura, a mesma da extensão) e o double check Webjur × ADVBOX roda em seguida.
--  * Processos e clientes: GET /lawsuits -> advbox_processos; o botão do painel envia ao cadastro de
--    processos no Atlas (atlas_cadastro_importar, a mesma da planilha "Base de processos").
--  * Andamentos: GET /last_movements -> advbox_andamentos (histórico, sem apagar).
--  * Criação de tarefas: POST /posts, uma a uma, pedida e confirmada pela controladoria (advbox_criacoes).
-- O token do ADVBOX NÃO fica no banco: só no segredo ADVBOX_API_TOKEN da Edge Function advbox-sync.
-- =====================================================================

-- ---------------------------------------------------------------- domínios existentes que ganham o ADVBOX (API)
alter table public.tarefas drop constraint if exists tarefas_metodo_check;
alter table public.tarefas add constraint tarefas_metodo_check
  check (metodo in ('chave_estavel','chave_ocorrencia','advbox_id','atlas_id'));
alter table public.linhas_importadas drop constraint if exists linhas_importadas_metodo_vinculo_check;
alter table public.linhas_importadas add constraint linhas_importadas_metodo_vinculo_check
  check (metodo_vinculo in ('chave_estavel','chave_ocorrencia','ambigua','atlas_id','advbox_id'));
alter table public.lotes_importacao drop constraint if exists lotes_importacao_origem_check;
alter table public.lotes_importacao add constraint lotes_importacao_origem_check
  check (origem in ('excel_advbox','atlas','advbox_api','atlas_advbox'));
alter table public.log_integracao drop constraint if exists log_integracao_origem_check;
alter table public.log_integracao add constraint log_integracao_origem_check check (origem in
  ('advbox_extensao','webjur_portal','webjur_gmail','webjur_email','importacao_excel','sistema','atlas_api','advbox_api'));
alter table public.advbox_varreduras drop constraint if exists advbox_varreduras_origem_check;
alter table public.advbox_varreduras add constraint advbox_varreduras_origem_check check (origem in ('extensao','manual','api'));

alter table public.colaboradores add column if not exists advbox_user_id bigint unique;
create index if not exists tarefas_advbox_id_idx on public.tarefas (advbox_id);

insert into public.parametros (chave, valor, confirmado, descricao) values
 ('advbox_api_url', '"https://app.advbox.com.br/api/v1"', true,
  'Endereço da API do ADVBOX (documentação: api.softwareadvbox.com.br/docs). O token fica só no segredo ADVBOX_API_TOKEN da Edge Function advbox-sync.'),
 ('advbox_sync_url', '"https://impoejdocxuihficjvxm.supabase.co/functions/v1/advbox-sync"', true,
  'Endereço da Edge Function advbox-sync, chamada pelos agendamentos (0072).'),
 ('advbox_agendamentos_ativos', 'false', true,
  'Liga as rotinas automáticas da API do ADVBOX (tarefas 18:20 em dias úteis, publicações a cada 2 h, processos 23:30, andamentos 6:10). Começa desligado até o primeiro teste real.'),
 ('advbox_tarefas_desde', '"2026-10-01"', true,
  'Tarefas do ADVBOX lidas pela API: as com data a partir deste dia (AAAA-MM-DD), como a exportação diária de Atividades (pendentes a partir de 01/10/2026).'),
 ('advbox_concluidas_dias', '90', true,
  'Tarefas do ADVBOX concluídas nos últimos N dias também são lidas (para registrar as conclusões).'),
 ('advbox_tarefas_na_base', 'false', true,
  'Quando ligado, as tarefas do ADVBOX lidas pela API entram na base atual junto com as do Atlas (indicadores, D-4, prazos em risco). Começa desligado: a controladoria confere os números antes.'),
 ('advbox_publicacoes_dias', '3', true,
  'Publicações do ADVBOX: cada leitura cobre os últimos N dias de recebimento (máximo 31, limite da API).'),
 ('advbox_andamentos_dias', '7', true,
  'Andamentos do ADVBOX: cada leitura traz o último andamento dos processos com movimento nos últimos N dias.')
on conflict (chave) do nothing;

-- ---------------------------------------------------------------- tabelas
create table if not exists public.advbox_settings (
  id       int primary key default 1 check (id = 1),
  dados    jsonb not null,                     -- resposta de GET /settings (usuários, tipos de tarefa, etapas...)
  lido_em  timestamptz not null default now()
);

create table if not exists public.advbox_execucoes (
  id        bigint generated always as identity primary key,
  acao      text not null,
  origem    text not null check (origem in ('painel','agendamento')),
  ok        boolean not null,
  resumo    jsonb not null default '{}',
  erro      text,
  em        timestamptz not null default now(),
  por       uuid
);
create index if not exists advbox_execucoes_acao_em on public.advbox_execucoes (acao, em desc);
drop trigger if exists advbox_execucoes_imutavel on public.advbox_execucoes;
create trigger advbox_execucoes_imutavel before update or delete on public.advbox_execucoes
  for each row execute function public.tg_bloqueia_alteracao();

-- retrato das tarefas da última leitura (cache: é trocado a cada leitura completa)
create table if not exists public.advbox_tarefas_cache (
  advbox_id   text primary key check (advbox_id ~ '^\d{1,15}$'),
  post        jsonb not null,                  -- como veio da API
  linha       jsonb not null,                  -- 17 colunas do Excel + _advbox_*
  pendente    boolean not null,
  lawsuit_id  bigint,
  visto_em    timestamptz not null
);

create table if not exists public.advbox_processos (
  id               bigint primary key,           -- lawsuit id do ADVBOX
  cnj              text,                         -- normalizado
  process_number   text,
  protocol_number  text,
  folder           text,
  tipo             text,
  grupo            text,
  fase             text,                         -- stage
  etapa            text,                         -- step
  responsavel      text,
  data_processo    date,
  encerrado_em     date,                         -- status_closure
  clientes         jsonb not null default '[]',  -- [{customer_id, name, identification, origin}]
  dados            jsonb not null,
  primeira_vez     timestamptz not null default now(),
  atualizado_em    timestamptz not null default now()
);
create index if not exists advbox_processos_cnj on public.advbox_processos (cnj);

create table if not exists public.advbox_andamentos (
  id          bigint generated always as identity primary key,
  lawsuit_id  bigint not null,
  cnj         text,
  data        timestamptz,
  titulo      text,
  cabecalho   text,
  clientes    text,
  chave       text not null unique,               -- lawsuit + data + título (não duplica)
  visto_em    timestamptz not null default now()
);
create index if not exists advbox_andamentos_processo on public.advbox_andamentos (lawsuit_id, data desc);
drop trigger if exists advbox_andamentos_imutavel on public.advbox_andamentos;
create trigger advbox_andamentos_imutavel before update or delete on public.advbox_andamentos
  for each row execute function public.tg_bloqueia_alteracao();

create table if not exists public.advbox_criacoes (
  id             bigint generated always as identity primary key,
  lawsuit_id     bigint not null,
  cnj            text,
  tasks_id       bigint not null,
  tarefa_nome    text,
  de_usuario     bigint not null,               -- "from": quem cria (usuário do ADVBOX)
  responsaveis   bigint[] not null check (cardinality(responsaveis) between 1 and 20),
  data_inicio    date not null,
  hora_inicio    text check (hora_inicio is null or hora_inicio ~ '^\d{2}:\d{2}$'),
  prazo_fatal    date,
  local          text,
  comentarios    text,
  urgente        boolean not null default false,
  importante     boolean not null default false,
  motivo         text not null,                 -- por que a controladoria cria esta tarefa
  situacao       text not null default 'aprovada' check (situacao in ('aprovada','enviando','criada','erro','verificar','cancelada')),
  tentativas     int not null default 0,
  posts_id       bigint,
  ultimo_erro    text,
  criado_por     uuid,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create table if not exists public.advbox_criacoes_eventos (
  id          bigint generated always as identity primary key,
  criacao_id  bigint not null references public.advbox_criacoes(id),
  tipo        text not null,
  detalhe     jsonb not null default '{}',
  em          timestamptz not null default now(),
  por         uuid
);
drop trigger if exists advbox_criacoes_eventos_imutavel on public.advbox_criacoes_eventos;
create trigger advbox_criacoes_eventos_imutavel before update or delete on public.advbox_criacoes_eventos
  for each row execute function public.tg_bloqueia_alteracao();
drop trigger if exists advbox_criacoes_sem_apagar on public.advbox_criacoes;
create trigger advbox_criacoes_sem_apagar before delete on public.advbox_criacoes
  for each row execute function public.tg_bloqueia_alteracao();

do $$ declare t text;
begin
  foreach t in array array['advbox_settings','advbox_execucoes','advbox_tarefas_cache','advbox_processos','advbox_andamentos',
                           'advbox_criacoes','advbox_criacoes_eventos'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_admin())', t || '_admin', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- conversões (API -> formatos já usados)
-- '2026-12-01 14:30:00' -> data / hora / instante (horário de Brasília, como o ADVBOX mostra)
create or replace function public._advbox_data(p text) returns date
language sql immutable set search_path = public as $$
  select case when coalesce(p,'') ~ '^\d{4}-\d{2}-\d{2}' then substr(p, 1, 10)::date end
$$;
create or replace function public._advbox_instante(p text) returns timestamptz
language sql immutable set search_path = public as $$
  select case when coalesce(p,'') ~ '^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}' then (substr(replace(p, 'T', ' '), 1, 19))::timestamp at time zone 'America/Sao_Paulo'
              when coalesce(p,'') ~ '^\d{4}-\d{2}-\d{2}$' then p::date::timestamp at time zone 'America/Sao_Paulo' end
$$;
create or replace function public._br(p date) returns text
language sql immutable as $$ select to_char(p, 'DD/MM/YYYY') $$;

-- tarefa da API (GET /posts) -> linha das 17 colunas do Excel do ADVBOX (mesma importação de sempre)
-- Concluída = todos os responsáveis com "completed" preenchido (a API não tem status geral da tarefa).
create or replace function public._advbox_post_para_linha(p jsonb) returns jsonb
language plpgsql stable set search_path = public as $$
declare u jsonb := coalesce(p->'users', '[]'); v_concl timestamptz; v_hora text; v_tipo text; v_partes text; v_dest text;
begin
  if jsonb_array_length(u) > 0 and not exists (select 1 from jsonb_array_elements(u) x where nullif(x->>'completed','') is null) then
    select max(_advbox_instante(x->>'completed')) into v_concl from jsonb_array_elements(u) x;
  end if;
  v_hora := case when coalesce(p->>'date','') ~ ' \d{2}:\d{2}' and substr(p->>'date', 12, 5) <> '00:00' then substr(p->>'date', 12, 5) end;
  select tipo into v_tipo from advbox_processos where id = nullif(p->>'lawsuits_id','')::bigint;
  select string_agg(c->>'name', ', ') into v_partes from jsonb_array_elements(coalesce(p#>'{lawsuit,customers}', '[]')) c;
  v_dest := nullif(btrim(u->0->>'name'), '');
  return jsonb_build_object(
    'Prioridade', case when exists (select 1 from jsonb_array_elements(u) x where (x->>'urgent') in ('1','true')) then 'URGENTE' else 'NORMAL' end,
    'Data', coalesce(_br(_advbox_data(p->>'date')), _br(_advbox_data(p->>'created_at')), ''),
    'Hora', coalesce(v_hora, ''), 'Término', '', 'Hora Término', '',
    'Prazo fatal', coalesce(_br(_advbox_data(p->>'date_deadline')), ''),
    'Data Conclusão', coalesce(to_char(v_concl at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), ''),
    'Pontuação', coalesce(case when (p->>'reward') ~ '^\d+$' then p->>'reward' end, ''),
    'Compromisso', coalesce(p->>'task', ''),
    'Local', coalesce(p->>'local', ''),
    'Remetente', 'ADVBOX (API)',
    'Destinatário', coalesce(v_dest, 'SEM RESPONSÁVEL (ADVBOX)'),
    'Partes', coalesce(v_partes, ''),
    'Processo (CNJ)', coalesce(p#>>'{lawsuit,process_number}', ''),
    'Protocolo', coalesce(p#>>'{lawsuit,protocol_number}', ''),
    'Tipo de ação', coalesce(v_tipo, ''),
    'Observações', coalesce(p->>'notes', ''),
    '_advbox_id', p->>'id',
    '_advbox_lawsuit_id', p->>'lawsuits_id',
    '_advbox_criada_em', p->>'created_at',
    '_advbox_responsaveis', u);
end $$;

-- ---------------------------------------------------------------- importação: vínculo pelo ID do ADVBOX
do $$
declare d text; ancora text := 'update lotes_importacao set origem = ''atlas''
   where id = v_lote and exists (select 1 from _vinc where metodo = ''atlas_id'');';
begin
  d := pg_get_functiondef('public._importar_arquivo_base(text, text, jsonb, bigint, timestamptz)'::regprocedure);
  if position('0072: advbox' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, ancora, ''))) / length(ancora) <> 1 then
    raise exception '0072: trecho esperado não encontrado em _importar_arquivo_base';
  end if;
  d := replace(d, ancora, ancora || $blk$
  -- 0072: advbox. Linha vinda da API do ADVBOX: a tarefa é a do ID real do ADVBOX. Se a extensão já
  -- tinha ligado esse ID a uma tarefa (Excel antigo), a linha vai para ela.
  update _vinc v set metodo = 'advbox_id',
         chave = coalesce((select t2.chave_identificacao from tarefas t1 join tarefas t2 on t2.id = coalesce(t1.unificada_em, t1.id)
                            where t1.advbox_id = l.dados_brutos->>'_advbox_id' order by (t1.metodo = 'advbox_id') desc, t1.id limit 1),
                          'AB:' || (l.dados_brutos->>'_advbox_id'))
    from linhas_importadas l where l.id = v.id and l.dados_brutos ? '_advbox_id' and (l.dados_brutos->>'_advbox_id') ~ '^\d{1,15}$';
  update lotes_importacao lo set origem = case when exists (select 1 from linhas_importadas x where x.lote_id = v_lote and x.dados_brutos ? '_atlas_id')
                                               then 'atlas_advbox' else 'advbox_api' end
   where lo.id = v_lote and exists (select 1 from _vinc where metodo = 'advbox_id');
  update lotes_importacao lo set origem = 'atlas_advbox'
   where lo.id = v_lote and lo.origem = 'atlas'
     and exists (select 1 from linhas_importadas x where x.lote_id = v_lote and x.dados_brutos ? '_advbox_id');$blk$);
  -- ID do ADVBOX nas tarefas novas criadas por esta importação (como a 0036 faz com o Atlas)
  ancora := 'update tarefas t set atlas_id = substr(t.chave_identificacao, 4)::uuid, advbox_id = substr(t.chave_identificacao, 4)';
  if position(ancora in d) = 0 then raise exception '0072: trecho da 0036 não encontrado em _importar_arquivo_base'; end if;
  d := replace(d, ancora, $blk$update tarefas t set advbox_id = substr(t.chave_identificacao, 4)
   where t.metodo = 'advbox_id' and t.advbox_id is null and t.chave_identificacao like 'AB:%'
     and t.id in (select tarefa_id from linhas_importadas where importacao_id = v_imp);
  $blk$ || ancora);
  execute d;
end $$;

-- ---------------------------------------------------------------- acesso e parâmetros (Edge Function)
create or replace function public.advbox_conferir_acesso(p_acao text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria usa a integração com o ADVBOX' using errcode = '42501'; end if;
  if p_acao not in ('testar','tarefas','publicacoes','processos','andamentos','criar_tarefa','conferir_criacao','agendada') then
    raise exception 'Ação desconhecida: %', p_acao;
  end if;
  return jsonb_build_object('ok', true,
    'agendamentos_ativos', coalesce((select (valor #>> '{}')::boolean from parametros where chave = 'advbox_agendamentos_ativos'), false),
    'api_url', (select valor #>> '{}' from parametros where chave = 'advbox_api_url'),
    'tarefas_desde', (select valor #>> '{}' from parametros where chave = 'advbox_tarefas_desde'),
    'concluidas_dias', coalesce((select (valor #>> '{}')::int from parametros where chave = 'advbox_concluidas_dias'), 90),
    'tarefas_na_base', coalesce((select (valor #>> '{}')::boolean from parametros where chave = 'advbox_tarefas_na_base'), false),
    'publicacoes_dias', least(greatest(coalesce((select (valor #>> '{}')::int from parametros where chave = 'advbox_publicacoes_dias'), 3), 1), 31),
    'andamentos_dias', greatest(coalesce((select (valor #>> '{}')::int from parametros where chave = 'advbox_andamentos_dias'), 7), 1),
    'hoje', hoje_brasilia());
end $$;

create or replace function public.advbox_registrar_execucao(p_acao text, p_origem text, p_ok boolean, p_resumo jsonb, p_erro text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  insert into advbox_execucoes (acao, origem, ok, resumo, erro, por)
  values (left(p_acao, 40), case when p_origem = 'agendamento' then 'agendamento' else 'painel' end, p_ok, coalesce(p_resumo, '{}'), left(p_erro, 2000), auth.uid());
  if not p_ok then
    perform registrar_log_integracao('advbox_api', 'erro', left(p_acao, 60), coalesce(p_erro, 'Erro na API do ADVBOX'), coalesce(p_resumo, '{}'));
  end if;
end $$;

-- GET /settings: guarda e liga os usuários do ADVBOX aos colaboradores pelo nome (não cria ninguém)
create or replace function public.advbox_settings_gravar(p_dados jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare u jsonb; v_ligados int := 0; v_id bigint;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if jsonb_typeof(p_dados) <> 'object' then raise exception 'Configurações inválidas'; end if;
  insert into advbox_settings (id, dados, lido_em) values (1, p_dados, now())
  on conflict (id) do update set dados = excluded.dados, lido_em = now();
  for u in select * from jsonb_array_elements(coalesce(p_dados->'users', '[]')) loop
    continue when (u->>'id') !~ '^\d{1,15}$' or nullif(btrim(u->>'name'), '') is null;
    if exists (select 1 from colaboradores where advbox_user_id = (u->>'id')::bigint) then continue; end if;
    select id into v_id from colaboradores
     where advbox_user_id is null and _nome_normalizado(nome_advbox) = _nome_normalizado(u->>'name') order by id limit 1;
    if v_id is not null then
      update colaboradores set advbox_user_id = (u->>'id')::bigint where id = v_id;
      v_ligados := v_ligados + 1;
    end if;
  end loop;
  return jsonb_build_object('usuarios', jsonb_array_length(coalesce(p_dados->'users', '[]')),
    'tipos_de_tarefa', jsonb_array_length(coalesce(p_dados->'tasks', '[]')), 'colaboradores_ligados_agora', v_ligados,
    'colaboradores_ligados', (select count(*) from colaboradores where advbox_user_id is not null));
end $$;

-- ---------------------------------------------------------------- tarefas
-- p_posts: página(s) de GET /posts (como vieram). Grava o retrato com o carimbo da leitura.
create or replace function public.advbox_tarefas_gravar(p_carimbo timestamptz, p_posts jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if jsonb_typeof(p_posts) <> 'array' then raise exception 'Lista de tarefas inválida'; end if;
  if jsonb_array_length(p_posts) > 5000 then raise exception 'No máximo 5.000 tarefas por envio'; end if;
  insert into advbox_tarefas_cache as c (advbox_id, post, linha, pendente, lawsuit_id, visto_em)
  select p->>'id', p, l, nullif(l->>'Data Conclusão', '') is null, nullif(p->>'lawsuits_id','')::bigint, p_carimbo
    from jsonb_array_elements(p_posts) p cross join lateral (select _advbox_post_para_linha(p) l) z
   where (p->>'id') ~ '^\d{1,15}$'
  on conflict (advbox_id) do update set post = excluded.post, linha = excluded.linha, pendente = excluded.pendente,
     lawsuit_id = excluded.lawsuit_id, visto_em = excluded.visto_em;
  get diagnostics v_n = row_count;
  return jsonb_build_object('gravadas', v_n);
end $$;

-- leitura completa: o que não veio nesta leitura sai do retrato
create or replace function public.advbox_tarefas_fechar(p_carimbo timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_rem int;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if not exists (select 1 from advbox_tarefas_cache where visto_em = p_carimbo) then
    raise exception 'Leitura vazia: o retrato anterior foi mantido';
  end if;
  delete from advbox_tarefas_cache where visto_em <> p_carimbo;
  get diagnostics v_rem = row_count;
  return jsonb_build_object('total', (select count(*) from advbox_tarefas_cache),
    'pendentes', (select count(*) from advbox_tarefas_cache where pendente),
    'concluidas', (select count(*) from advbox_tarefas_cache where not pendente),
    'sem_responsavel', (select count(*) from advbox_tarefas_cache where linha->>'Destinatário' = 'SEM RESPONSÁVEL (ADVBOX)'),
    'com_processo', (select count(*) from advbox_tarefas_cache where nullif(linha->>'Processo (CNJ)', '') is not null),
    'saíram_do_retrato', v_rem);
end $$;

-- linhas do ADVBOX para a fotografia (atlas-sync e advbox-sync). Desligado = lista vazia.
create or replace function public.advbox_linhas_para_base()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if not coalesce((select (valor #>> '{}')::boolean from parametros where chave = 'advbox_tarefas_na_base'), false) then return '[]'; end if;
  return coalesce((select jsonb_agg(linha order by advbox_id::bigint) from advbox_tarefas_cache), '[]');
end $$;

-- linhas do Atlas da base atual (a fotografia nova do ADVBOX não pode tirar o Atlas da base)
create or replace function public.advbox_linhas_atlas_da_base()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(l.dados_brutos order by l.importacao_id, l.numero_linha)
                     from linhas_importadas l
                    where l.lote_id = (select lote_id from v_lote_atual) and l.situacao = 'valida' and l.dados_brutos ? '_atlas_id'), '[]');
end $$;

-- ---------------------------------------------------------------- publicações (GET /publications)
-- Uma leitura = uma varredura COMPLETA do período de recebimento (total da API = total lido), pela mesma
-- função da extensão. Depois, o double check Webjur × ADVBOX do período.
create or replace function public.advbox_publicacoes_gravar(p_de date, p_ate date, p_total int, p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_res jsonb; v_dc jsonb; v_int jsonb;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if jsonb_typeof(p_itens) <> 'array' then raise exception 'Lista de publicações inválida'; end if;
  if p_de is null or p_ate is null or p_ate < p_de then raise exception 'Período inválido'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'post_id', i->>'id',
           'cnj', i->>'process_number',
           'data_publicacao', _br(_advbox_data(i->>'date')),
           'tribunal', i->>'court',
           'orgao', null,
           'capturada_em', _advbox_instante(i->>'received_at'),
           'lawsuit_id', i->>'lawsuit_id',
           'partes', i->>'customers',
           'nome_pesquisado', i->>'term',
           'teor', i->>'text',
           'url_inteiro_teor', i->>'publication_url',
           'situacao', i->>'status')), '[]')
    into v_int from (select distinct on (i->>'id') i from jsonb_array_elements(p_itens) i where (i->>'id') ~ '^\d{1,15}$') x;
  v_res := ext_registrar_varredura(jsonb_build_object('pagina', 'API GET /publications', 'filtro',
             jsonb_build_object('date_start', p_de, 'date_end', p_ate, 'origem', 'api'),
             'recebido_de', p_de, 'recebido_ate', p_ate, 'total_informado', p_total, 'erros', '[]'::jsonb), v_int);
  begin
    v_dc := double_check_executar(greatest(p_de - 7, p_ate - 62), p_ate);
  exception when others then v_dc := jsonb_build_object('erro', sqlerrm);
  end;
  return v_res || jsonb_build_object('double_check', v_dc);
end $$;

-- ---------------------------------------------------------------- processos (GET /lawsuits)
create or replace function public.advbox_processos_gravar(p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_novos int; v_atu int;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if jsonb_typeof(p_itens) <> 'array' then raise exception 'Lista de processos inválida'; end if;
  with up as (
    insert into advbox_processos as a (id, cnj, process_number, protocol_number, folder, tipo, grupo, fase, etapa, responsavel,
                                       data_processo, encerrado_em, clientes, dados)
    select (i->>'id')::bigint, normalizar_cnj(i->>'process_number'), nullif(i->>'process_number',''), nullif(i->>'protocol_number',''),
           nullif(i->>'folder',''), nullif(i->>'type',''), nullif(i->>'group',''), nullif(i->>'stage',''), nullif(i->>'step',''),
           nullif(i->>'responsible',''), _advbox_data(i->>'process_date'), _advbox_data(i->>'status_closure'),
           coalesce(i->'customers', '[]'), i
      from jsonb_array_elements(p_itens) i where (i->>'id') ~ '^\d{1,15}$'
    on conflict (id) do update set cnj = excluded.cnj, process_number = excluded.process_number, protocol_number = excluded.protocol_number,
       folder = excluded.folder, tipo = excluded.tipo, grupo = excluded.grupo, fase = excluded.fase, etapa = excluded.etapa,
       responsavel = excluded.responsavel, data_processo = excluded.data_processo, encerrado_em = excluded.encerrado_em,
       clientes = excluded.clientes, dados = excluded.dados, atualizado_em = now()
    returning (xmax = 0) novo)
  select count(*) filter (where novo), count(*) filter (where not novo) into v_novos, v_atu from up;
  return jsonb_build_object('novos', v_novos, 'atualizados', v_atu, 'total', (select count(*) from advbox_processos));
end $$;

-- envia os processos lidos pela API ao cadastro de processos no Atlas (no lugar da planilha "Base de processos").
-- Nome do cliente no formato do ADVBOX: "NOME (CPF/CNPJ)" — o casamento por documento e por código continua igual.
create or replace function public.advbox_processos_para_cadastro()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_linhas jsonb;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'Nome do cliente', c->>'name' || case when nullif(c->>'identification','') is not null then ' (' || (c->>'identification') || ')' else '' end,
           'Número do processo', p.process_number,
           'Grupo de ação', p.grupo, 'Tipo de ação', p.tipo, 'Fase judicial', p.fase, 'Etapa', p.etapa,
           'Data do requerimento', _br(p.data_processo), 'Data do fechamento', _br(p.encerrado_em),
           'Responsável', p.responsavel)), '[]')
    into v_linhas
    from advbox_processos p cross join lateral jsonb_array_elements(case when jsonb_array_length(p.clientes) > 0 then p.clientes else '[{}]' end) c
   where p.cnj is not null;
  if jsonb_array_length(v_linhas) = 0 then raise exception 'Nenhum processo com número CNJ lido do ADVBOX ainda (use "Ler processos")'; end if;
  return atlas_cadastro_importar(v_linhas, 'API do ADVBOX (GET /lawsuits) ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), true);
end $$;

-- ---------------------------------------------------------------- andamentos (GET /last_movements)
create or replace function public.advbox_andamentos_gravar(p_itens jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if jsonb_typeof(p_itens) <> 'array' then raise exception 'Lista de andamentos inválida'; end if;
  insert into advbox_andamentos (lawsuit_id, cnj, data, titulo, cabecalho, clientes, chave)
  select (i->>'lawsuit_id')::bigint, normalizar_cnj(i->>'process_number'), _advbox_instante(i->>'date'), nullif(i->>'title',''),
         nullif(i->>'header',''), nullif(i->>'customers',''),
         (i->>'lawsuit_id') || '|' || coalesce(i->>'date','') || '|' || md5(coalesce(i->>'title','') || coalesce(i->>'header',''))
    from jsonb_array_elements(p_itens) i where (i->>'lawsuit_id') ~ '^\d{1,15}$'
  on conflict (chave) do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('novos', v_n, 'recebidos', jsonb_array_length(p_itens));
end $$;

create or replace function public.advbox_andamentos_listar(p_busca text default null, p_dias int default 7, p_limite int default 300)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b text := nullif(btrim(coalesce(p_busca, '')), '');
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(x order by x.data desc nulls last), '[]') from (
    select a.lawsuit_id, coalesce(a.cnj, p.cnj) cnj, a.data, a.titulo, a.cabecalho, a.clientes, p.tipo, p.responsavel, p.fase, a.visto_em
      from advbox_andamentos a left join advbox_processos p on p.id = a.lawsuit_id
     where a.data >= now() - make_interval(days => greatest(coalesce(p_dias, 7), 1))
       and (b is null or a.cnj = normalizar_cnj(b) or a.clientes ilike '%' || b || '%' or a.titulo ilike '%' || b || '%')
     order by a.data desc nulls last limit least(greatest(coalesce(p_limite, 300), 1), 1000)) x);
end $$;

-- ---------------------------------------------------------------- criação de tarefas (POST /posts)
-- A controladoria pede e confirma no painel; a Edge Function envia logo em seguida, uma por vez.
create or replace function public.advbox_tarefa_solicitar(p_dados jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb := (select dados from advbox_settings where id = 1); v_id bigint; v_proc record; v_task jsonb; v_resp bigint[];
        v_de bigint; v_ini date; v_pf date; v_motivo text := btrim(coalesce(p_dados->>'motivo',''));
begin
  if not is_admin() then raise exception 'Somente a controladoria cria tarefas no ADVBOX' using errcode = '42501'; end if;
  if s is null then raise exception 'Leia antes as configurações do ADVBOX ("Testar conexão")'; end if;
  if length(v_motivo) < 10 then raise exception 'Informe o motivo da criação (mínimo de 10 caracteres)'; end if;
  if coalesce((p_dados->>'confirmo')::boolean, false) is not true then
    raise exception 'Confirme que a tarefa será criada no ADVBOX e que os responsáveis serão notificados';
  end if;
  select * into v_proc from advbox_processos where id = nullif(p_dados->>'lawsuit_id','')::bigint;
  if not found then raise exception 'Processo não encontrado entre os lidos do ADVBOX (use "Ler processos")'; end if;
  select t into v_task from jsonb_array_elements(coalesce(s->'tasks','[]')) t where t->>'id' = p_dados->>'tasks_id';
  if v_task is null then raise exception 'Tipo de tarefa inexistente no ADVBOX'; end if;
  v_de := nullif(p_dados->>'de_usuario','')::bigint;
  if not exists (select 1 from jsonb_array_elements(coalesce(s->'users','[]')) u where (u->>'id')::bigint = v_de) then
    raise exception 'Usuário criador inexistente no ADVBOX';
  end if;
  select array_agg(distinct x::bigint) into v_resp from jsonb_array_elements_text(coalesce(p_dados->'responsaveis','[]')) x where x ~ '^\d{1,15}$';
  if coalesce(cardinality(v_resp), 0) = 0 then raise exception 'Escolha ao menos um responsável'; end if;
  if exists (select 1 from unnest(v_resp) r where not exists (select 1 from jsonb_array_elements(s->'users') u where (u->>'id')::bigint = r)) then
    raise exception 'Responsável inexistente no ADVBOX';
  end if;
  v_ini := nullif(p_dados->>'data_inicio','')::date;
  v_pf := nullif(p_dados->>'prazo_fatal','')::date;
  if v_ini is null then raise exception 'Informe a data da tarefa'; end if;
  if v_pf is not null and v_pf < v_ini then raise exception 'O prazo fatal não pode ser anterior à data da tarefa'; end if;
  insert into advbox_criacoes (lawsuit_id, cnj, tasks_id, tarefa_nome, de_usuario, responsaveis, data_inicio, hora_inicio, prazo_fatal,
                               local, comentarios, urgente, importante, motivo, criado_por)
  values (v_proc.id, v_proc.cnj, (v_task->>'id')::bigint, v_task->>'task', v_de, v_resp, v_ini, nullif(p_dados->>'hora_inicio',''), v_pf,
          nullif(btrim(p_dados->>'local'),''), nullif(btrim(p_dados->>'comentarios'),''), coalesce((p_dados->>'urgente')::boolean, false),
          coalesce((p_dados->>'importante')::boolean, false), v_motivo, auth.uid())
  returning id into v_id;
  insert into advbox_criacoes_eventos (criacao_id, tipo, detalhe, por) values (v_id, 'pedida', p_dados - 'confirmo', auth.uid());
  return jsonb_build_object('id', v_id, 'situacao', 'aprovada');
end $$;

-- 1º passo do envio: marca "enviando" e devolve o corpo do POST /posts
create or replace function public.advbox_criacao_iniciar(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c record;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  select * into c from advbox_criacoes where id = p_id for update;
  if not found then raise exception 'Pedido de criação inexistente'; end if;
  if c.situacao not in ('aprovada','erro') then
    raise exception 'Pedido na situação "%": não pode ser enviado agora%', c.situacao,
      case when c.situacao = 'verificar' then ' (use "Conferir no ADVBOX" primeiro)' else '' end;
  end if;
  update advbox_criacoes set situacao = 'enviando', tentativas = tentativas + 1, atualizado_em = now() where id = p_id;
  insert into advbox_criacoes_eventos (criacao_id, tipo, detalhe, por) values (p_id, 'envio', jsonb_build_object('tentativa', c.tentativas + 1), auth.uid());
  return jsonb_build_object('id', p_id, 'payload', jsonb_strip_nulls(jsonb_build_object(
    'from', c.de_usuario::text, 'guests', to_jsonb(c.responsaveis), 'tasks_id', c.tasks_id::text, 'lawsuits_id', c.lawsuit_id::text,
    'start_date', to_char(c.data_inicio, 'YYYY-MM-DD'), 'start_time', c.hora_inicio,
    'date_deadline', to_char(c.prazo_fatal, 'YYYY-MM-DD'), 'local', c.local, 'comments', c.comentarios,
    'urgent', c.urgente, 'important', c.importante, 'display_schedule', true)));
end $$;

-- p_resultado: 'criada' (com posts_id) | 'erro' (recusa da API: nada foi criado) | 'verificar' (sem resposta: pode ter sido criada)
create or replace function public.advbox_criacao_resultado(p_id bigint, p_resultado text, p_posts_id bigint default null, p_erro text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if p_resultado not in ('criada','erro','verificar') then raise exception 'Resultado inválido'; end if;
  if p_resultado = 'criada' and p_posts_id is null then raise exception 'Tarefa criada sem o ID do ADVBOX'; end if;
  update advbox_criacoes set situacao = p_resultado, posts_id = coalesce(p_posts_id, posts_id),
         ultimo_erro = case when p_resultado = 'criada' then null else left(p_erro, 1000) end, atualizado_em = now()
   where id = p_id and situacao in ('enviando','verificar');
  if not found then raise exception 'Pedido não está em envio'; end if;
  insert into advbox_criacoes_eventos (criacao_id, tipo, detalhe, por)
  values (p_id, p_resultado, jsonb_strip_nulls(jsonb_build_object('posts_id', p_posts_id, 'erro', p_erro)), auth.uid());
  return jsonb_build_object('id', p_id, 'situacao', p_resultado, 'posts_id', p_posts_id);
end $$;

-- dados para conferir no ADVBOX se um envio sem resposta criou a tarefa
create or replace function public.advbox_criacao_para_conferir(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c record;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  select * into c from advbox_criacoes where id = p_id;
  if not found or c.situacao <> 'verificar' then raise exception 'Só pedidos em "verificar" são conferidos'; end if;
  return jsonb_build_object('id', c.id, 'lawsuit_id', c.lawsuit_id, 'tasks_id', c.tasks_id, 'data_inicio', c.data_inicio,
                            'criado_em', c.criado_em, 'comentarios', c.comentarios);
end $$;

create or replace function public.advbox_criacao_cancelar(p_id bigint, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  perform _exigir_motivo(p_motivo);
  update advbox_criacoes set situacao = 'cancelada', atualizado_em = now() where id = p_id and situacao in ('aprovada','erro');
  if not found then raise exception 'Só pedidos ainda não enviados (ou recusados) podem ser cancelados'; end if;
  insert into advbox_criacoes_eventos (criacao_id, tipo, detalhe, por) values (p_id, 'cancelada', jsonb_build_object('motivo', p_motivo), auth.uid());
  return jsonb_build_object('id', p_id, 'situacao', 'cancelada');
end $$;

-- ---------------------------------------------------------------- painel
create or replace function public.advbox_painel()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s jsonb := (select dados from advbox_settings where id = 1);
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  return jsonb_build_object(
    'parametros', (select jsonb_object_agg(chave, valor) from parametros where chave like 'advbox\_%'),
    'settings_lido_em', (select lido_em from advbox_settings where id = 1),
    'usuarios', coalesce((select jsonb_agg(jsonb_build_object('id', u->'id', 'nome', u->>'name') order by u->>'name') from jsonb_array_elements(s->'users') u), '[]'),
    'tipos_tarefa', coalesce((select jsonb_agg(jsonb_build_object('id', t->'id', 'nome', t->>'task') order by t->>'task') from jsonb_array_elements(s->'tasks') t), '[]'),
    'ultimas', coalesce((select jsonb_object_agg(acao, jsonb_build_object('em', em, 'ok', ok, 'origem', origem, 'resumo', resumo, 'erro', erro))
                          from (select distinct on (acao) * from advbox_execucoes order by acao, em desc) x), '{}'),
    'tarefas', jsonb_build_object('total', (select count(*) from advbox_tarefas_cache),
                                  'pendentes', (select count(*) from advbox_tarefas_cache where pendente),
                                  'retrato_em', (select max(visto_em) from advbox_tarefas_cache)),
    'base_atual', (select jsonb_build_object('lote', l.lote_id, 'origem', lo.origem, 'em', l.ultima_importacao_em,
                     'linhas_advbox', (select count(*) from linhas_importadas x where x.lote_id = l.lote_id and x.situacao = 'valida' and x.dados_brutos ? '_advbox_id'),
                     'linhas_atlas', (select count(*) from linhas_importadas x where x.lote_id = l.lote_id and x.situacao = 'valida' and x.dados_brutos ? '_atlas_id'))
                     from v_lote_atual l join lotes_importacao lo on lo.id = l.lote_id),
    'processos', (select count(*) from advbox_processos),
    'andamentos_7d', (select count(*) from advbox_andamentos where data >= now() - interval '7 days'),
    'publicacoes', (select jsonb_build_object('varreduras', count(*), 'ultima', max(realizada_em)) from advbox_varreduras where pagina = 'API GET /publications'),
    'colaboradores_ligados', (select count(*) from colaboradores where advbox_user_id is not null),
    'criacoes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'cnj', c.cnj, 'tarefa', c.tarefa_nome, 'data', c.data_inicio,
                           'prazo_fatal', c.prazo_fatal, 'situacao', c.situacao, 'posts_id', c.posts_id, 'erro', c.ultimo_erro,
                           'responsaveis', (select string_agg(u->>'name', ', ') from jsonb_array_elements(s->'users') u where (u->>'id')::bigint = any(c.responsaveis)),
                           'criado_em', c.criado_em, 'motivo', c.motivo) order by c.id desc)
                          from (select * from advbox_criacoes order by id desc limit 50) c), '[]'));
end $$;

create or replace function public.advbox_processos_buscar(p_busca text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b text := btrim(coalesce(p_busca, ''));
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if length(b) < 3 then return '[]'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'cnj', cnj, 'numero', process_number, 'tipo', tipo, 'pasta', folder,
            'clientes', (select string_agg(c->>'name', ', ') from jsonb_array_elements(clientes) c), 'encerrado', encerrado_em is not null)), '[]')
    from (select * from advbox_processos
           where cnj = normalizar_cnj(b) or process_number ilike '%' || b || '%' or folder = b
              or exists (select 1 from jsonb_array_elements(clientes) c where c->>'name' ilike '%' || b || '%'
                         or regexp_replace(coalesce(c->>'identification',''), '\D', '', 'g') = regexp_replace(b, '\D', '', 'g'))
           order by encerrado_em nulls first, id desc limit 20) p);
end $$;

-- ---------------------------------------------------------------- permissões
revoke execute on function public._advbox_post_para_linha(jsonb), public._advbox_data(text), public._advbox_instante(text), public._br(date)
  from public, anon, authenticated;
do $$ declare f text;
begin
  foreach f in array array['advbox_conferir_acesso(text)', 'advbox_registrar_execucao(text,text,boolean,jsonb,text)',
    'advbox_settings_gravar(jsonb)', 'advbox_tarefas_gravar(timestamptz,jsonb)', 'advbox_tarefas_fechar(timestamptz)',
    'advbox_linhas_para_base()', 'advbox_linhas_atlas_da_base()', 'advbox_publicacoes_gravar(date,date,int,jsonb)',
    'advbox_processos_gravar(jsonb)', 'advbox_processos_para_cadastro()', 'advbox_andamentos_gravar(jsonb)',
    'advbox_andamentos_listar(text,int,int)', 'advbox_tarefa_solicitar(jsonb)', 'advbox_criacao_iniciar(bigint)',
    'advbox_criacao_resultado(bigint,text,bigint,text)', 'advbox_criacao_para_conferir(bigint)', 'advbox_criacao_cancelar(bigint,text)',
    'advbox_painel()', 'advbox_processos_buscar(text)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------- agendamentos (pg_cron + pg_net), mesmo segredo das outras rotinas
-- A função só age com advbox_agendamentos_ativos = true (Configurações ou área "ADVBOX (API)").
do $$
declare v_url text; v_anon text; job record;
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron')
     or not exists (select 1 from pg_available_extensions where name = 'pg_net') then
    raise notice '0072: pg_cron/pg_net indisponíveis neste banco; agendamentos não criados.';
    return;
  end if;
  create extension if not exists pg_net;
  create extension if not exists pg_cron;
  v_url := (select valor #>> '{}' from public.parametros where chave = 'advbox_sync_url');
  v_anon := (select valor #>> '{}' from public.parametros where chave = 'fim_expediente_chave_publica');
  if v_url is null or v_anon is null then
    raise notice '0072: parâmetros advbox_sync_url / fim_expediente_chave_publica ausentes; agendamentos não criados.';
    return;
  end if;
  -- horários em UTC (Brasília = UTC-3)
  for job in select * from (values
      ('controladoria_advbox_tarefas',     '20 21 * * 1-5',  'tarefas'),      -- 18:20, antes do fim do expediente (18:30)
      ('controladoria_advbox_publicacoes', '5 11-23/2 * * *', 'publicacoes'),  -- 8:05 a 20:05, a cada 2 h
      ('controladoria_advbox_processos',   '30 2 * * *',     'processos'),    -- 23:30
      ('controladoria_advbox_andamentos',  '10 9 * * *',     'andamentos')) as t(nome, quando, acao) loop   -- 6:10
    perform cron.unschedule(jobid) from cron.job where jobname = job.nome;
    perform cron.schedule(job.nome, job.quando, format($c$
      select net.http_post(url := %L,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || %L,
                                      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'atlas_cron_secret')),
        body := %L::jsonb, timeout_milliseconds := 150000)
    $c$, v_url, v_anon, json_build_object('acao', job.acao)::text));
  end loop;
end $$;
