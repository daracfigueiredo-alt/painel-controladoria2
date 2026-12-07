-- =====================================================================
-- 0077 — Documentos enviados pelos clientes no ChatGuru (07/12/2026). Aditiva.
--
-- A API do ChatGuru (v1) não lê mensagens nem arquivos. O caminho é o inverso: um diálogo do
-- chatbot com a ação CRM › "Post para URL" envia cada mensagem recebida à Edge Function
-- chatguru-webhook, que descarta texto/áudio/vídeo, baixa uma CÓPIA do arquivo para o bucket
-- privado "documentos_clientes" (o link do WhatsApp expira) e registra aqui.
--
-- Decisões da controladoria (07/12/2026):
--   * menu "Documentos do cliente" no painel;
--   * os três números do ChatGuru enviam;
--   * guarda documentos e imagens (PDF, Word, planilhas, fotos); fora áudio e vídeo;
--   * veem: controladoria e diretoria (tudo); líder e advogados da equipe do cliente.
--
-- Vínculo ao cliente (automático, nesta ordem):
--   1) código do cliente no NOME do chat ("D577 - Fulano", "Santander - E840 ...") — um código só;
--   2) código num campo personalizado do chat;
--   3) telefone já associado a um cliente pela controladoria (chatguru_contatos).
-- A equipe sai da letra do código (parâmetro equipes_por_letra). Sem vínculo, só a controladoria
-- e a diretoria veem, até a controladoria vincular.
--
-- O registro do arquivo (quem enviou, quando, conteúdo, hash) é imutável. Conferência, categoria e
-- vínculo mudam só pelas funções, e cada mudança fica em chatguru_documentos_eventos (imutável).
-- =====================================================================

begin;

alter table public.log_integracao drop constraint if exists log_integracao_origem_check;
alter table public.log_integracao add constraint log_integracao_origem_check check (origem in
  ('advbox_extensao','webjur_portal','webjur_gmail','webjur_email','importacao_excel','sistema','atlas_api','advbox_api','chatguru'));

-- ---------------------------------------------------------------- parâmetros
insert into public.parametros (chave, valor, confirmado, descricao) values
 ('chatguru_docs_tipos_ignorados', '["chat","text","audio","ptt","voice","video","sticker","location","vcard","contact","revoked"]', true,
  'Tipos de mensagem do ChatGuru que o recebimento de documentos descarta sem baixar (decisão de 07/12/2026: fora áudio e vídeo).'),
 ('chatguru_docs_mime_aceitos', '["application/pdf","image/","application/msword","application/vnd.openxmlformats-officedocument.","application/vnd.ms-excel","application/vnd.oasis.opendocument.","text/plain","text/csv"]', true,
  'Tipos de arquivo guardados (início do tipo MIME). Documentos e imagens; áudio e vídeo ficam de fora.'),
 ('chatguru_docs_tamanho_max_mb', '25', true,
  'Tamanho máximo de um arquivo recebido pelo ChatGuru, em MB. Maior que isso não é baixado e fica registrado como aviso.'),
 ('docs_clientes_categorias', '["Documento pessoal (RG, CNH, CPF)","Comprovante de residência","Procuração","Contrato","Extrato ou comprovante bancário","Declaração","Documento do processo","Outros"]', true,
  'Categorias para classificar os documentos recebidos dos clientes no painel.')
on conflict (chave) do nothing;

-- ---------------------------------------------------------------- telefone → cliente (aprendido pela controladoria)
create table if not exists public.chatguru_contatos (
  id            bigint generated always as identity primary key,
  celular       text not null unique,            -- só dígitos, com DDI (5531...)
  cliente_id    uuid references public.atlas_clientes(id),
  codigo        text not null,                    -- "D577"
  definido_por  uuid default auth.uid(),
  definido_em   timestamptz not null default now()
);
alter table public.chatguru_contatos enable row level security;
revoke all on public.chatguru_contatos from anon, authenticated;
drop trigger if exists chatguru_contatos_auditoria on public.chatguru_contatos;
create trigger chatguru_contatos_auditoria after insert or update or delete on public.chatguru_contatos
  for each row execute function public.tg_auditar_configuracao();

-- ---------------------------------------------------------------- documentos
create table if not exists public.chatguru_documentos (
  id                bigint generated always as identity primary key,
  recebido_em       timestamptz not null default now(),    -- chegada no sistema
  enviado_em        timestamptz,                           -- datetime_post do ChatGuru
  chat_id           text not null,
  link_chat         text,
  celular           text,
  nome_chat         text,
  phone_id          text,                                  -- número do escritório que recebeu
  tipo_mensagem     text,
  legenda           text,
  nome_arquivo      text not null,
  mime              text not null,
  tamanho           bigint not null,
  sha256            text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  caminho           text not null,                         -- objeto no bucket documentos_clientes
  url_origem        text,
  responsavel_nome  text,
  tags              text[] not null default '{}',
  campos_personalizados jsonb not null default '{}',
  -- vínculo (muda só pelas funções; histórico em chatguru_documentos_eventos)
  cliente_id        uuid references public.atlas_clientes(id),
  codigo_cliente    text,
  equipe_id         bigint references public.equipes(id),
  processo_cnj      text,
  vinculo_metodo    text check (vinculo_metodo in ('nome_chat','campo_personalizado','telefone','manual')),
  -- trabalho sobre o documento
  categoria         text,
  conferido         boolean not null default false,
  conferido_por     uuid,
  conferido_em      timestamptz,
  nota              text,
  unique (chat_id, sha256)
);
create index if not exists chatguru_documentos_recebido_idx on public.chatguru_documentos (recebido_em desc);
create index if not exists chatguru_documentos_equipe_idx on public.chatguru_documentos (equipe_id);
create index if not exists chatguru_documentos_celular_idx on public.chatguru_documentos (celular);
create index if not exists chatguru_documentos_codigo_idx on public.chatguru_documentos (codigo_cliente);
create index if not exists chatguru_documentos_caminho_idx on public.chatguru_documentos (caminho);
alter table public.chatguru_documentos enable row level security;
revoke all on public.chatguru_documentos from anon, authenticated;
-- Sem políticas: leitura e escrita só pelas funções abaixo.

-- o registro original não muda; nada é apagado
create or replace function public.tg_chatguru_doc_protege() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Documento recebido do cliente não pode ser apagado (registro imutável)';
  end if;
  if (new.recebido_em, new.enviado_em, new.chat_id, new.link_chat, new.celular, new.nome_chat, new.phone_id,
      new.tipo_mensagem, new.legenda, new.nome_arquivo, new.mime, new.tamanho, new.sha256, new.caminho,
      new.url_origem, new.responsavel_nome, new.tags, new.campos_personalizados)
     is distinct from
     (old.recebido_em, old.enviado_em, old.chat_id, old.link_chat, old.celular, old.nome_chat, old.phone_id,
      old.tipo_mensagem, old.legenda, old.nome_arquivo, old.mime, old.tamanho, old.sha256, old.caminho,
      old.url_origem, old.responsavel_nome, old.tags, old.campos_personalizados) then
    raise exception 'O registro original do documento recebido é imutável (só vínculo, categoria e conferência mudam)';
  end if;
  return new;
end $$;
revoke execute on function public.tg_chatguru_doc_protege() from public, anon, authenticated;
drop trigger if exists chatguru_documentos_protege on public.chatguru_documentos;
create trigger chatguru_documentos_protege before update or delete on public.chatguru_documentos
  for each row execute function public.tg_chatguru_doc_protege();
drop trigger if exists chatguru_documentos_sem_truncate on public.chatguru_documentos;
create trigger chatguru_documentos_sem_truncate before truncate on public.chatguru_documentos
  for each statement execute function public.tg_bloqueia_alteracao();

-- histórico de cada documento (imutável)
create table if not exists public.chatguru_documentos_eventos (
  id         bigint generated always as identity primary key,
  doc_id     bigint not null references public.chatguru_documentos(id),
  tipo       text not null check (tipo in ('recebido','vinculo','conferido','desconferido','categoria')),
  detalhe    jsonb not null default '{}',
  usuario    uuid default auth.uid(),
  em         timestamptz not null default now()
);
create index if not exists chatguru_documentos_eventos_doc_idx on public.chatguru_documentos_eventos (doc_id, em);
alter table public.chatguru_documentos_eventos enable row level security;
revoke all on public.chatguru_documentos_eventos from anon, authenticated;
drop trigger if exists chatguru_documentos_eventos_imutavel on public.chatguru_documentos_eventos;
create trigger chatguru_documentos_eventos_imutavel before update or delete on public.chatguru_documentos_eventos
  for each row execute function public.tg_bloqueia_alteracao();
drop trigger if exists chatguru_documentos_eventos_sem_truncate on public.chatguru_documentos_eventos;
create trigger chatguru_documentos_eventos_sem_truncate before truncate on public.chatguru_documentos_eventos
  for each statement execute function public.tg_bloqueia_alteracao();

-- avisos que não viraram documento (tipo ignorado, arquivo grande, erro de download) — para conferência.
-- Mensagens de texto não são registradas (nem o conteúdo, nem o aviso).
create table if not exists public.chatguru_avisos (
  id             bigint generated always as identity primary key,
  em             timestamptz not null default now(),
  resultado      text not null check (resultado in ('ignorado_tipo','ignorado_mime','grande_demais','sem_arquivo','erro_download','erro')),
  tipo_mensagem  text,
  chat_id        text,
  detalhe        jsonb not null default '{}'
);
create index if not exists chatguru_avisos_em_idx on public.chatguru_avisos (em desc);
alter table public.chatguru_avisos enable row level security;
revoke all on public.chatguru_avisos from anon, authenticated;
drop trigger if exists chatguru_avisos_imutavel on public.chatguru_avisos;
create trigger chatguru_avisos_imutavel before update or delete on public.chatguru_avisos
  for each row execute function public.tg_bloqueia_alteracao();

-- ---------------------------------------------------------------- funções internas
create or replace function public._docs_so_digitos(p text) returns text
language sql immutable set search_path = public as $$
  select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '')
$$;

-- códigos de cliente citados num texto ("D577", "E 840"), só com as letras das equipes (equipes_por_letra)
create or replace function public._docs_codigos_texto(p text) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct c order by c), '{}') from (
    select m[1] || m[2] c
      from regexp_matches(upper(coalesce(p, '')), '(?<![A-Z0-9])([A-Z])\s?-?\s?(\d{3,4})(?![0-9])', 'g') m
     where (select valor from parametros where chave = 'equipes_por_letra') ? m[1]) s
$$;

create or replace function public._docs_equipe_do_codigo(p_codigo text) returns bigint
language sql stable security definer set search_path = public as $$
  select e.id from equipes e
   where public._nome_normalizado(e.nome) = public._nome_normalizado(
           (select valor ->> left(upper(p_codigo), 1) from parametros where chave = 'equipes_por_letra'))
   limit 1
$$;

-- cliente do Atlas com o código (um só; empate = sem cliente)
create or replace function public._docs_cliente_do_codigo(p_codigo text) returns uuid
language sql stable security definer set search_path = public as $$
  select case when count(*) = 1 then (array_agg(id))[1] end from atlas_clientes where upper(codigo) = upper(p_codigo)
$$;

-- vínculo automático: {codigo, cliente_id, equipe_id, metodo} ou {} se não achar
create or replace function public._docs_vinculo_auto(p_nome_chat text, p_celular text, p_campos jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_cod text[]; v_metodo text; r record;
begin
  v_cod := public._docs_codigos_texto(p_nome_chat);
  v_metodo := 'nome_chat';
  if cardinality(v_cod) <> 1 then
    v_cod := public._docs_codigos_texto((select string_agg(value, ' ') from jsonb_each_text(coalesce(p_campos, '{}'))));
    v_metodo := 'campo_personalizado';
  end if;
  if cardinality(v_cod) = 1 then
    return jsonb_build_object('codigo', v_cod[1], 'cliente_id', public._docs_cliente_do_codigo(v_cod[1]),
                              'equipe_id', public._docs_equipe_do_codigo(v_cod[1]), 'metodo', v_metodo);
  end if;
  select * into r from chatguru_contatos where celular = public._docs_so_digitos(p_celular);
  if found then
    return jsonb_build_object('codigo', r.codigo, 'cliente_id', r.cliente_id,
                              'equipe_id', public._docs_equipe_do_codigo(r.codigo), 'metodo', 'telefone');
  end if;
  return '{}'::jsonb;
end $$;

-- equipes cujos documentos a pessoa logada vê (além de pode_ler_tudo): as que lidera e a do colaborador
create or replace function public._docs_minhas_equipes() returns bigint[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct x), '{}') from (
    select le.equipe_id x from lideres_equipes le join perfis p on p.user_id = le.user_id and p.papel = 'lider'
     where le.user_id = auth.uid()
    union
    select c.equipe_id from perfis p join colaboradores c on c.id = p.colaborador_id
     where p.user_id = auth.uid() and c.equipe_id is not null) s
$$;

create or replace function public._docs_pode_ver(p_equipe bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select public.pode_ler_tudo() or (p_equipe is not null and p_equipe = any (public._docs_minhas_equipes()))
$$;

create or replace function public._docs_caminho_visivel(p_caminho text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from chatguru_documentos d where d.caminho = p_caminho and public._docs_pode_ver(d.equipe_id))
$$;

create or replace function public._docs_item(d public.chatguru_documentos) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', d.id, 'recebido_em', d.recebido_em, 'enviado_em', d.enviado_em, 'chat_id', d.chat_id, 'link_chat', d.link_chat,
    'celular', d.celular, 'nome_chat', d.nome_chat, 'phone_id', d.phone_id, 'tipo_mensagem', d.tipo_mensagem,
    'legenda', d.legenda, 'nome_arquivo', d.nome_arquivo, 'mime', d.mime, 'tamanho', d.tamanho, 'caminho', d.caminho,
    'responsavel_nome', d.responsavel_nome, 'codigo_cliente', d.codigo_cliente, 'cliente_id', d.cliente_id,
    'cliente_nome', (select c.nome from atlas_clientes c where c.id = d.cliente_id),
    'equipe_id', d.equipe_id, 'equipe', (select e.nome from equipes e where e.id = d.equipe_id),
    'processo_cnj', d.processo_cnj, 'vinculo_metodo', d.vinculo_metodo, 'categoria', d.categoria,
    'conferido', d.conferido, 'conferido_em', d.conferido_em,
    'conferido_por', (select u.email from auth.users u where u.id = d.conferido_por), 'nota', d.nota)
$$;

-- ---------------------------------------------------------------- recebimento (Edge Function, chave de serviço)
-- p = {payload (o post do ChatGuru), sha256, caminho, mime, tamanho, nome_arquivo}
create or replace function public.chatguru_registrar_documento(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pl jsonb := coalesce(p -> 'payload', '{}'); v_id bigint; v jsonb; v_enviado timestamptz; v_tags text[];
begin
  if not public.is_admin() then raise exception 'Somente o recebimento automático do ChatGuru' using errcode = '42501'; end if;
  if nullif(btrim(pl ->> 'chat_id'), '') is null then raise exception 'Post do ChatGuru sem chat_id'; end if;
  begin v_enviado := (pl ->> 'datetime_post')::timestamp at time zone 'UTC'; exception when others then v_enviado := null; end;
  select coalesce(array_agg(t), '{}') into v_tags
    from jsonb_array_elements_text(case when jsonb_typeof(pl -> 'tags') = 'array' then pl -> 'tags' else '[]' end) t;
  v := public._docs_vinculo_auto(pl ->> 'nome', pl ->> 'celular',
         case when jsonb_typeof(pl -> 'campos_personalizados') = 'object' then pl -> 'campos_personalizados' else '{}' end);
  insert into chatguru_documentos (enviado_em, chat_id, link_chat, celular, nome_chat, phone_id, tipo_mensagem, legenda,
         nome_arquivo, mime, tamanho, sha256, caminho, url_origem, responsavel_nome, tags, campos_personalizados,
         cliente_id, codigo_cliente, equipe_id, vinculo_metodo)
  values (v_enviado, btrim(pl ->> 'chat_id'), pl ->> 'link_chat', public._docs_so_digitos(pl ->> 'celular'), pl ->> 'nome',
          pl ->> 'phone_id', pl ->> 'tipo_mensagem', nullif(btrim(pl ->> 'texto_mensagem'), ''),
          left(coalesce(nullif(btrim(p ->> 'nome_arquivo'), ''), 'arquivo'), 200), p ->> 'mime', (p ->> 'tamanho')::bigint,
          lower(p ->> 'sha256'), p ->> 'caminho', pl ->> 'url_arquivo', pl ->> 'responsavel_nome', v_tags,
          case when jsonb_typeof(pl -> 'campos_personalizados') = 'object' then pl -> 'campos_personalizados' else '{}' end,
          (v ->> 'cliente_id')::uuid, v ->> 'codigo', (v ->> 'equipe_id')::bigint, v ->> 'metodo')
  on conflict (chat_id, sha256) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from chatguru_documentos where chat_id = btrim(pl ->> 'chat_id') and sha256 = lower(p ->> 'sha256');
    return jsonb_build_object('status', 'ja_registrado', 'id', v_id);
  end if;
  insert into chatguru_documentos_eventos (doc_id, tipo, detalhe) values (v_id, 'recebido', v);
  return jsonb_build_object('status', 'novo', 'id', v_id, 'vinculo', v);
end $$;

create or replace function public.chatguru_registrar_aviso(p_resultado text, p_tipo text, p_chat text, p_detalhe jsonb default '{}')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente o recebimento automático do ChatGuru' using errcode = '42501'; end if;
  insert into chatguru_avisos (resultado, tipo_mensagem, chat_id, detalhe) values (p_resultado, p_tipo, p_chat, coalesce(p_detalhe, '{}'));
end $$;

-- parâmetros que a Edge Function usa (lidos pela chave de serviço)
create or replace function public.chatguru_config() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  return jsonb_build_object(
    'tipos_ignorados', (select valor from parametros where chave = 'chatguru_docs_tipos_ignorados'),
    'mime_aceitos', (select valor from parametros where chave = 'chatguru_docs_mime_aceitos'),
    'tamanho_max_mb', (select valor from parametros where chave = 'chatguru_docs_tamanho_max_mb'));
end $$;

-- ---------------------------------------------------------------- painel
create or replace function public.docs_clientes_listar(p_filtros jsonb default '{}', p_limite int default 50, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f jsonb := coalesce(p_filtros, '{}'); v_busca text := public._nome_normalizado(f ->> 'busca');
        v_dig text := public._docs_so_digitos(f ->> 'busca'); r jsonb;
begin
  if public.meu_papel() is null then raise exception 'Usuário sem perfil na controladoria' using errcode = '42501'; end if;
  with base as (
    select d.* from chatguru_documentos d
     where public._docs_pode_ver(d.equipe_id)
       and (coalesce(f ->> 'situacao', '') = ''
            or (f ->> 'situacao' = 'nao_conferidos' and not d.conferido)
            or (f ->> 'situacao' = 'conferidos' and d.conferido)
            or (f ->> 'situacao' = 'sem_cliente' and d.codigo_cliente is null))
       and (nullif(f ->> 'equipe_id', '') is null or d.equipe_id = (f ->> 'equipe_id')::bigint)
       and (nullif(f ->> 'categoria', '') is null or (f ->> 'categoria' = '(sem categoria)' and d.categoria is null)
            or d.categoria = f ->> 'categoria')
       and (nullif(f ->> 'de', '') is null or d.recebido_em >= (f ->> 'de')::date)
       and (nullif(f ->> 'ate', '') is null or d.recebido_em < (f ->> 'ate')::date + 1)
       and (v_busca = '' or public._nome_normalizado(concat_ws(' ', d.nome_chat, d.codigo_cliente, d.nome_arquivo, d.legenda,
                 d.processo_cnj, d.categoria, (select c.nome from atlas_clientes c where c.id = d.cliente_id))) like '%' || v_busca || '%'
            or (length(coalesce(v_dig, '')) >= 4 and (d.celular like '%' || v_dig || '%'
                 or public._docs_so_digitos(d.processo_cnj) like '%' || v_dig || '%'))))
  select jsonb_build_object(
    'total', (select count(*) from base),
    'itens', coalesce((select jsonb_agg(public._docs_item(b) order by b.recebido_em desc, b.id desc)
                         from (select * from base order by recebido_em desc, id desc
                                limit least(greatest(coalesce(p_limite, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) b), '[]'))
    into r;
  return r;
end $$;

create or replace function public.docs_clientes_resumo() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if public.meu_papel() is null then raise exception 'Usuário sem perfil na controladoria' using errcode = '42501'; end if;
  return (select jsonb_build_object(
      'total', count(*),
      'nao_conferidos', count(*) filter (where not d.conferido),
      'sem_cliente', count(*) filter (where d.codigo_cliente is null),
      'ultimos_7_dias', count(*) filter (where d.recebido_em >= now() - interval '7 days'),
      'ultimo_recebido', max(d.recebido_em),
      'avisos_7_dias', case when public.pode_ler_tudo()
                            then (select count(*) from chatguru_avisos a where a.em >= now() - interval '7 days') end,
      'pode_vincular', public.is_admin(),
      'minhas_equipes', public._docs_minhas_equipes(),
      'categorias', (select valor from parametros where chave = 'docs_clientes_categorias'),
      'equipes', (select jsonb_agg(jsonb_build_object('id', e.id, 'nome', e.nome) order by e.nome) from equipes e))
    from chatguru_documentos d where public._docs_pode_ver(d.equipe_id));
end $$;

create or replace function public.docs_cliente_historico(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from chatguru_documentos d where d.id = p_id and public._docs_pode_ver(d.equipe_id)) then
    raise exception 'Somente a controladoria, a diretoria e a equipe do cliente acessam este documento (ou ele não existe)' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('tipo', e.tipo, 'detalhe', e.detalhe, 'em', e.em,
                     'usuario', coalesce((select u.email from auth.users u where u.id = e.usuario), 'sistema')) order by e.em, e.id)
                     from chatguru_documentos_eventos e where e.doc_id = p_id), '[]');
end $$;

create or replace function public.docs_cliente_conferir(p_id bigint, p_conferido boolean, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d chatguru_documentos;
begin
  select * into d from chatguru_documentos where id = p_id for update;
  if not found or not public._docs_pode_ver(d.equipe_id) or public._eh_servico() then
    raise exception 'Somente a controladoria, a diretoria e a equipe do cliente acessam este documento (ou ele não existe)' using errcode = '42501';
  end if;
  if exists (select 1 from perfis where user_id = auth.uid() and papel = 'diretoria') and not public.is_admin() then
    raise exception 'A diretoria acompanha; a conferência é da controladoria e das equipes' using errcode = '42501';
  end if;
  if d.conferido = coalesce(p_conferido, false) and coalesce(d.nota, '') = coalesce(btrim(p_nota), '') then
    return public._docs_item(d);
  end if;
  if not coalesce(p_conferido, false) and d.conferido and length(btrim(coalesce(p_nota, ''))) < 10 then
    raise exception 'Para desfazer a conferência, explique o motivo na nota (mínimo de 10 caracteres)';
  end if;
  update chatguru_documentos set conferido = coalesce(p_conferido, false),
         conferido_por = case when coalesce(p_conferido, false) then auth.uid() end,
         conferido_em = case when coalesce(p_conferido, false) then now() end,
         nota = nullif(btrim(coalesce(p_nota, '')), '')
   where id = p_id returning * into d;
  insert into chatguru_documentos_eventos (doc_id, tipo, detalhe)
  values (p_id, case when d.conferido then 'conferido' else 'desconferido' end, jsonb_build_object('nota', d.nota));
  return public._docs_item(d);
end $$;

create or replace function public.docs_cliente_categoria(p_id bigint, p_categoria text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d chatguru_documentos; v_cat text := nullif(btrim(coalesce(p_categoria, '')), '');
begin
  select * into d from chatguru_documentos where id = p_id for update;
  if not found or not public._docs_pode_ver(d.equipe_id) or public._eh_servico() then
    raise exception 'Somente a controladoria, a diretoria e a equipe do cliente acessam este documento (ou ele não existe)' using errcode = '42501';
  end if;
  if exists (select 1 from perfis where user_id = auth.uid() and papel = 'diretoria') and not public.is_admin() then
    raise exception 'A diretoria acompanha; a classificação é da controladoria e das equipes' using errcode = '42501';
  end if;
  if v_cat is not null and not ((select valor from parametros where chave = 'docs_clientes_categorias') ? v_cat) then
    raise exception 'Categoria inválida: %', v_cat;
  end if;
  if d.categoria is not distinct from v_cat then return public._docs_item(d); end if;
  update chatguru_documentos set categoria = v_cat where id = p_id returning * into d;
  insert into chatguru_documentos_eventos (doc_id, tipo, detalhe) values (p_id, 'categoria', jsonb_build_object('categoria', v_cat));
  return public._docs_item(d);
end $$;

-- busca de cliente do Atlas para vincular (controladoria)
create or replace function public.docs_clientes_buscar_cliente(p_texto text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v text := public._nome_normalizado(p_texto);
begin
  if not public.is_admin() or public._eh_servico() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if length(v) < 2 then return '[]'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'codigo', c.codigo, 'nome', c.nome,
                     'equipe', (select e.nome from equipes e where e.id = public._docs_equipe_do_codigo(c.codigo))) order by c.codigo nulls last, c.nome)
                     from (select * from atlas_clientes c
                            where upper(coalesce(c.codigo, '')) = upper(btrim(p_texto)) or c.nome_norm like '%' || v || '%'
                               or public._nome_normalizado(c.nome) like '%' || v || '%'
                            order by (upper(coalesce(c.codigo, '')) = upper(btrim(p_texto))) desc, c.nome limit 20) c), '[]');
end $$;

-- vínculo manual (controladoria): cliente do Atlas ou só o código; processo opcional.
-- p_lembrar_telefone: o telefone passa a apontar para esse cliente e os documentos SEM cliente desse
-- telefone também são vinculados.
create or replace function public.docs_cliente_vincular(p_id bigint, p_cliente_id uuid, p_codigo text, p_processo text,
                                                        p_lembrar_telefone boolean, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d chatguru_documentos; v_cod text; v_cli uuid := p_cliente_id; v_eq bigint; v_proc text; v_outros int := 0;
begin
  if not public.is_admin() or public._eh_servico() then raise exception 'Somente a controladoria vincula documentos' using errcode = '42501'; end if;
  perform public._exigir_motivo(p_motivo);
  select * into d from chatguru_documentos where id = p_id for update;
  if not found then raise exception 'Documento % não encontrado', p_id; end if;
  if v_cli is not null then
    select upper(codigo) into v_cod from atlas_clientes where id = v_cli;
    if not found then raise exception 'Cliente do Atlas não encontrado'; end if;
    if v_cod is null then v_cod := upper(nullif(btrim(p_codigo), '')); end if;
  else
    v_cod := upper(regexp_replace(coalesce(p_codigo, ''), '[\s-]', '', 'g'));
    if v_cod = '' then v_cod := null; end if;
    if v_cod is not null then v_cli := public._docs_cliente_do_codigo(v_cod); end if;
  end if;
  if v_cod is not null and v_cod !~ '^[A-Z]\d{2,4}$' then raise exception 'Código de cliente inválido: %', v_cod; end if;
  v_eq := case when v_cod is not null then public._docs_equipe_do_codigo(v_cod) end;
  v_proc := nullif(btrim(coalesce(p_processo, '')), '');
  if v_proc is not null and length(public._docs_so_digitos(v_proc)) <> 20 then
    raise exception 'Número do processo deve ter 20 dígitos (padrão CNJ)';
  end if;
  update chatguru_documentos set cliente_id = v_cli, codigo_cliente = v_cod, equipe_id = v_eq, processo_cnj = v_proc,
         vinculo_metodo = case when v_cod is null then null else 'manual' end
   where id = p_id returning * into d;
  insert into chatguru_documentos_eventos (doc_id, tipo, detalhe)
  values (p_id, 'vinculo', jsonb_build_object('codigo', v_cod, 'cliente_id', v_cli, 'equipe_id', v_eq, 'processo_cnj', v_proc,
                                              'motivo', btrim(p_motivo)));
  if coalesce(p_lembrar_telefone, false) then
    if d.celular is null or v_cod is null then raise exception 'Para lembrar o telefone, o documento precisa ter telefone e código do cliente'; end if;
    insert into chatguru_contatos (celular, cliente_id, codigo) values (d.celular, v_cli, v_cod)
    on conflict (celular) do update set cliente_id = excluded.cliente_id, codigo = excluded.codigo,
                                        definido_por = auth.uid(), definido_em = now();
    with alvo as (
      update chatguru_documentos x set cliente_id = v_cli, codigo_cliente = v_cod, equipe_id = v_eq, vinculo_metodo = 'telefone'
       where x.celular = d.celular and x.codigo_cliente is null and x.id <> p_id
      returning x.id)
    insert into chatguru_documentos_eventos (doc_id, tipo, detalhe)
    select id, 'vinculo', jsonb_build_object('codigo', v_cod, 'cliente_id', v_cli, 'equipe_id', v_eq, 'metodo', 'telefone',
                                             'motivo', 'Telefone associado ao cliente a partir do documento ' || p_id) from alvo;
    get diagnostics v_outros = row_count;
  end if;
  return public._docs_item(d) || jsonb_build_object('outros_vinculados', v_outros);
end $$;

create or replace function public.docs_clientes_avisos(p_limite int default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.pode_ler_tudo() then raise exception 'Somente a controladoria e a diretoria' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('em', a.em, 'resultado', a.resultado, 'tipo_mensagem', a.tipo_mensagem,
                     'chat_id', a.chat_id, 'detalhe', a.detalhe) order by a.em desc)
                     from (select * from chatguru_avisos order by em desc limit least(greatest(coalesce(p_limite, 50), 1), 200)) a), '[]');
end $$;

-- ---------------------------------------------------------------- Storage: bucket privado "documentos_clientes"
-- Caminho = AAAA/MM/<sha256>.<ext>. Só a Edge Function grava (chave de serviço). Leitura: quem vê o documento.
do $$
begin
  insert into storage.buckets (id, name, public, file_size_limit)
  values ('documentos_clientes', 'documentos_clientes', false, 26214400) on conflict (id) do nothing;
  drop policy if exists documentos_clientes_leitura on storage.objects;
  create policy documentos_clientes_leitura on storage.objects for select to authenticated
    using (bucket_id = 'documentos_clientes' and public._docs_caminho_visivel(name));
exception when insufficient_privilege then
  raise warning '0077: sem permissão para configurar o Storage por SQL (%). Criar o bucket privado "documentos_clientes" e a política de leitura pelo painel do Supabase.', sqlerrm;
end $$;

-- ---------------------------------------------------------------- permissões
revoke execute on function public._docs_so_digitos(text), public._docs_codigos_texto(text), public._docs_equipe_do_codigo(text),
  public._docs_cliente_do_codigo(text), public._docs_vinculo_auto(text, text, jsonb), public._docs_minhas_equipes(),
  public._docs_pode_ver(bigint), public._docs_item(public.chatguru_documentos)
  from public, anon, authenticated;
-- usada pela política do Storage (avaliada com o papel do usuário)
revoke execute on function public._docs_caminho_visivel(text) from public, anon;
grant execute on function public._docs_caminho_visivel(text) to authenticated;
-- recebimento: chamado pela Edge Function com a chave de serviço; por dentro, is_admin() (controladoria ou serviço)
revoke execute on function public.chatguru_registrar_documento(jsonb), public.chatguru_registrar_aviso(text, text, text, jsonb),
  public.chatguru_config() from public, anon;
grant execute on function public.chatguru_registrar_documento(jsonb), public.chatguru_registrar_aviso(text, text, text, jsonb),
  public.chatguru_config() to authenticated;
revoke execute on function public.docs_clientes_listar(jsonb, int, int), public.docs_clientes_resumo(), public.docs_cliente_historico(bigint),
  public.docs_cliente_conferir(bigint, boolean, text), public.docs_cliente_categoria(bigint, text),
  public.docs_clientes_buscar_cliente(text), public.docs_cliente_vincular(bigint, uuid, text, text, boolean, text),
  public.docs_clientes_avisos(int) from public, anon;
grant execute on function public.docs_clientes_listar(jsonb, int, int), public.docs_clientes_resumo(), public.docs_cliente_historico(bigint),
  public.docs_cliente_conferir(bigint, boolean, text), public.docs_cliente_categoria(bigint, text),
  public.docs_clientes_buscar_cliente(text), public.docs_cliente_vincular(bigint, uuid, text, text, boolean, text),
  public.docs_clientes_avisos(int) to authenticated;

commit;
