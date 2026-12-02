-- 0070 — Justificativa da conclusão como comentário do Atlas (28/11/2026)
-- Pedido da controladoria:
--  1) a justificativa dada na extensão ao concluir a tarefa passa a ficar também no Atlas, como comentário;
--  2) se o responsável da tarefa justificou pelo próprio campo de comentários do Atlas, isso vale como justificativa
--     (a extensão não pede de novo e o double check não aponta "Conclusão sem justificativa").
-- O comentário sai pela API (add_task_comment), em nome do AUTOR da chave do Atlas; o texto diz quem justificou.
-- A leitura dos comentários (list_task_comments) é feita pela Edge Function atlas-sync, nunca pela sessão do usuário.

insert into public.parametros (chave, valor, confirmado, descricao)
values ('atlas_comentar_justificativa', 'true'::jsonb, true,
        '0070: grava no Atlas, como comentário, a justificativa da conclusão dada na extensão (ciclo de 10 minutos).'),
       ('atlas_justificativa_por_comentario', 'true'::jsonb, true,
        '0070: comentário do responsável no Atlas (com o mínimo de caracteres) vale como justificativa da conclusão.')
on conflict (chave) do nothing;

-- fila de comentários a gravar no Atlas
create table if not exists public.atlas_comentarios_fila (
  id bigint generated always as identity primary key,
  atlas_task_id uuid not null,
  corpo text not null check (length(corpo) between 1 and 5000),
  origem text not null default 'justificativa_conclusao',
  evento_id uuid unique,
  criado_em timestamptz not null default now(),
  enviado_em timestamptz,
  tentativas int not null default 0,
  ultimo_erro text,
  comment_id text
);
alter table public.atlas_comentarios_fila enable row level security;   -- só pelas funções
revoke all on public.atlas_comentarios_fila from anon, authenticated;

-- justificativa de conclusão registrada pela extensão (conclusão confirmada pelo Atlas) -> comentário na fila
create or replace function public._tg_justificativa_para_comentario()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare v_atlas text := new.evidencia->>'advbox_id'; v_quem text;
begin
  if not public._param_bool('atlas_comentar_justificativa') then return new; end if;
  if new.origem <> 'extensao' or new.tipo <> 'tentativa_conclusao' or new.justificativa is null
     or coalesce(new.estado_trava, '') not in ('permitida_apos_validacao', 'excecao_autorizada')
     or coalesce(new.evidencia->>'justificativa_origem', '') = 'comentario_atlas'          -- já está no Atlas
     or v_atlas is null or v_atlas !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return new;
  end if;
  v_quem := coalesce((select nome_advbox from colaboradores where id = new.colaborador_id), new.evidencia->'tela'->>'usuario_atlas', 'responsável');
  insert into atlas_comentarios_fila (atlas_task_id, corpo, evento_id)
  values (v_atlas::uuid,
          left('Justificativa da conclusão — ' || v_quem || ': ' || new.justificativa
               || E'\n(registrada pela extensão da controladoria em ' || to_char(new.ocorrido_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') || ')', 5000),
          new.id)
  on conflict (evento_id) do nothing;
  return new;
end $$;
drop trigger if exists eventos_justificativa_comentario on public.eventos;
create trigger eventos_justificativa_comentario after insert on public.eventos
  for each row when (new.tipo = 'tentativa_conclusao' and new.justificativa is not null)
  execute function public._tg_justificativa_para_comentario();

-- Edge Function: comentários a enviar e resultado
create or replace function public.atlas_comentarios_para_enviar(p_limite int default 20)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'atlas_task_id', atlas_task_id, 'corpo', corpo) order by id)
                     from (select * from atlas_comentarios_fila where enviado_em is null and tentativas < 5
                            order by id limit least(greatest(coalesce(p_limite, 20), 1), 50)) f), '[]'::jsonb);
end $$;

create or replace function public.atlas_comentario_resultado(p_id bigint, p_ok boolean, p_comment_id text default null, p_erro text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  update atlas_comentarios_fila set tentativas = tentativas + 1,
         enviado_em = case when p_ok then now() end, comment_id = coalesce(p_comment_id, comment_id),
         ultimo_erro = case when p_ok then null else left(p_erro, 500) end
   where id = p_id;
end $$;

-- rede de segurança (fim do expediente): conclusões no Atlas sem justificativa, para conferir os comentários
create or replace function public.atlas_conclusoes_sem_justificativa(p_dias int default 3, p_limite int default 40)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare v_desde date := coalesce((select (valor #>> '{}')::date from parametros where chave = 'atlas_conclusao_justificativa_desde'), current_date);
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if not public._param_bool('atlas_justificativa_por_comentario') then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('atlas_id', x.atlas_id, 'concluida_em', x.data_conclusao)) from (
    select distinct on (ta.atlas_id) ta.atlas_id::text as atlas_id, t.data_conclusao
      from v_tarefas_atuais t join tarefas ta on ta.id = public._tarefa_principal(t.tarefa_id)
     where t.situacao = 'concluida' and ta.atlas_id::text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       and (t.data_conclusao at time zone 'America/Sao_Paulo')::date >= greatest(v_desde, current_date - greatest(coalesce(p_dias, 3), 1))
       and not exists (select 1 from eventos e join tarefas x on x.id = e.tarefa_id
                        where coalesce(x.unificada_em, x.id) = ta.id and e.tipo = 'tentativa_conclusao' and e.justificativa is not null
                          and coalesce(e.estado_trava, '') in ('permitida_apos_validacao','excecao_autorizada')
                          and e.ocorrido_em >= t.data_conclusao - interval '1 day')
     order by ta.atlas_id, t.data_conclusao desc
     limit least(greatest(coalesce(p_limite, 40), 1), 100)) x), '[]'::jsonb);
end $$;

-- comentário do responsável no Atlas aceito como justificativa (pela Edge Function; idempotente pelo id do comentário)
create or replace function public.atlas_justificativa_por_comentario(p_atlas_id uuid, p_texto text, p_comment_id text,
                                                                     p_autor_id uuid, p_autor_nome text, p_comentado_em timestamptz)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare v_t bigint; v_min int := coalesce(param_int('justificativa_minimo_caracteres'), 15); v_txt text := regexp_replace(btrim(coalesce(p_texto, '')), '\s+', ' ', 'g'); v_id uuid;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  if length(v_txt) < v_min then raise exception 'Comentário menor que % caracteres', v_min; end if;
  select public._tarefa_principal(id) into v_t from tarefas where atlas_id::text = p_atlas_id::text order by id limit 1;
  if v_t is null then return jsonb_build_object('status', 'tarefa_desconhecida'); end if;
  insert into eventos (chave_dedupe, tarefa_id, tipo, ocorrido_em, precisao_ocorrido, colaborador_id, justificativa, origem,
                       historico_recuperado, classificacao, estado_trava, evidencia)
  values ('comentario_atlas:' || p_comment_id, v_t, 'tentativa_conclusao', now(), 'segundo',
          (select id from colaboradores where atlas_user_id = p_autor_id limit 1), left(v_txt, 2000), 'sistema', false, 'confirmado',
          'permitida_apos_validacao',
          jsonb_build_object('justificativa_origem', 'comentario_atlas', 'comment_id', p_comment_id, 'autor_atlas_id', p_autor_id,
                             'autor', p_autor_nome, 'comentado_em', p_comentado_em, 'advbox_id', p_atlas_id::text,
                             'mecanismo', 'comentário do responsável no Atlas, lido pela API (fim do expediente)'))
  on conflict (chave_dedupe) do nothing
  returning id into v_id;
  return jsonb_build_object('status', case when v_id is null then 'ja_registrado' else 'registrado' end, 'evento_id', v_id);
end $$;

-- a extensão pode perguntar à Edge Function pelo comentário de justificativa (qualquer perfil da controladoria)
create or replace function public.atlas_conferir_acesso(p_acao text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if p_acao = 'justificativa_comentario' then   -- 0070: extensão, na conclusão
    if public.meu_papel() is null then raise exception 'Usuário sem perfil na controladoria' using errcode = '42501'; end if;
    if not public._param_bool('atlas_justificativa_por_comentario') then raise exception 'Justificativa por comentário desligada'; end if;
    return jsonb_build_object('ok', true, 'usuario', auth.uid(), 'minimo', coalesce(param_int('justificativa_minimo_caracteres'), 15));
  end if;
  if p_acao = 'executar_solicitacao' then
    if not (is_admin() or coalesce(public.meu_papel() = 'lider', false)) then raise exception 'Somente líderes e a controladoria' using errcode = '42501'; end if;
  elsif not is_admin() then raise exception 'Somente a controladoria usa a integração com o Atlas' using errcode = '42501';
  end if;
  if p_acao not in ('testar','sincronizar','criar_tarefa','executar_solicitacao','padronizar_descricoes','sincronizar_intimacoes',
                    'fim_expediente','workflows' /* 0061 */) then
    raise exception 'Ação desconhecida: %', p_acao;
  end if;
  return jsonb_build_object('ok', true, 'usuario', auth.uid());
end $$;

revoke all on function public._tg_justificativa_para_comentario() from public, anon, authenticated;
revoke all on function public.atlas_comentarios_para_enviar(int) from public, anon;
revoke all on function public.atlas_comentario_resultado(bigint, boolean, text, text) from public, anon;
revoke all on function public.atlas_conclusoes_sem_justificativa(int, int) from public, anon;
revoke all on function public.atlas_justificativa_por_comentario(uuid, text, text, uuid, text, timestamptz) from public, anon;
grant execute on function public.atlas_comentarios_para_enviar(int) to authenticated;
grant execute on function public.atlas_comentario_resultado(bigint, boolean, text, text) to authenticated;
grant execute on function public.atlas_conclusoes_sem_justificativa(int, int) to authenticated;
grant execute on function public.atlas_justificativa_por_comentario(uuid, text, text, uuid, text, timestamptz) to authenticated;
