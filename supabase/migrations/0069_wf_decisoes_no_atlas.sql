-- 0069 — Decisões do workflow registradas no Atlas pela extensão (28/11/2026)
-- Pedido da controladoria: as decisões do advogado ("Vai interpor Apelação?", "Precisa de documentos?"...) não ficam
-- no painel da controladoria; o advogado responde dentro do Atlas, na janela da tarefa, pela extensão (0.8.0).
-- Decisões da controladoria: se o advogado concluir a tarefa sem responder (celular, sem extensão), o LÍDER é avisado
-- (aviso da extensão no Atlas) e a falta aparece como pendência no double check.
-- A regra de quem decide não muda (wf_decidir/_wf_pode_decidir: advogado do fluxo, líder da equipe ou controladoria).

-- perguntas pendentes de uma instância (mesma regra do wf_detalhe)
create or replace function public._wf_perguntas_pendentes(p_inst bigint)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('chave', d.chave, 'pergunta', d.pergunta, 'quem', d.quem, 'apos', d.apos,
           'tipo', d.tipo, 'opcoes', d.opcoes) order by d.chave), '[]'::jsonb)
    from wf_instancias i join wf_decisoes_modelo d on d.modelo_id = i.modelo_id
   where i.id = p_inst and i.status = 'ativo' and (i.decisoes -> d.chave) is null
     and exists (select 1 from wf_tarefas wt join wf_etapas_modelo em on em.id = wt.etapa_modelo_id
                  where wt.instancia_id = i.id and d.chave = any(_wf_cond_chaves(em.condicao))
                    and wt.status not in ('dispensada','cancelada') and _wf_cond_avaliar(em.condicao, i.decisoes) <> 'nao')
     and (exists (select 1 from wf_tarefas wt join wf_etapas_modelo em on em.id = wt.etapa_modelo_id
                   where wt.instancia_id = i.id and d.chave = any(_wf_cond_chaves(em.condicao)) and wt.status = 'aguardando_decisao')
       or exists (select 1 from wf_tarefas wt join wf_etapas_modelo em on em.id = wt.etapa_modelo_id
                   where wt.instancia_id = i.id and em.codigo = d.apos and wt.status in ('liberada','criando','criada','verificar')))
$$;

-- extensão: perguntas da tarefa do Atlas aberta (as que se referem à etapa desta tarefa)
create or replace function public.ext_wf_decisoes(p_atlas_task_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare t wf_tarefas; i wf_instancias; em wf_etapas_modelo; r wf_instancias; v_lider boolean; v_pode boolean; v_perg jsonb;
begin
  if public.meu_papel() is null then raise exception 'Usuário sem perfil na controladoria' using errcode = '42501'; end if;
  select * into t from wf_tarefas where atlas_task_id = p_atlas_task_id order by id desc limit 1;
  if t.id is null then return jsonb_build_object('encontrada', false); end if;
  select * into i from wf_instancias where id = t.instancia_id;
  select * into r from wf_instancias where id = _wf_raiz(i.id);
  v_pode := _wf_pode_decidir(i.id);
  if not v_pode and not public.pode_ler_tudo() then return jsonb_build_object('encontrada', true, 'sem_acesso', true); end if;
  select * into em from wf_etapas_modelo where id = t.etapa_modelo_id;
  v_lider := is_admin() or _wf_eh_lider_do_fluxo(i.id);
  select coalesce(jsonb_agg(p), '[]'::jsonb) into v_perg
    from jsonb_array_elements(_wf_perguntas_pendentes(i.id)) p
   where p->>'apos' = em.codigo and (p->>'quem' <> 'lider' or v_lider);
  return jsonb_build_object('encontrada', true, 'instancia_id', i.id, 'raiz_id', r.id, 'status', i.status,
    'fluxo', (select nome from wf_modelos where id = i.modelo_id), 'cnj', r.cnj, 'cliente', r.cliente,
    'etapa', em.codigo, 'etapa_titulo', t.titulo, 'pode_decidir', v_pode, 'lider', v_lider,
    'perguntas', case when v_pode then v_perg else '[]'::jsonb end,
    -- a conclusão no Atlas só passa depois de responder (quando quem conclui pode decidir)
    'exige_na_conclusao', v_pode and jsonb_array_length(v_perg) > 0);
end $$;

-- extensão: decisões pendentes para o usuário (aviso no Atlas)
--  * advogado do fluxo: perguntas da etapa que ele já concluiu sem responder;
--  * líder da equipe: as mesmas (o advogado concluiu sem responder) e as que só o líder responde (ex.: aprovar a dispensa).
create or replace function public.ext_wf_pendencias()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare v_colab bigint := (select colaborador_id from perfis where user_id = auth.uid());
begin
  if public.meu_papel() is null then raise exception 'Usuário sem perfil na controladoria' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x order by x->>'desde') from (
      select jsonb_build_object('instancia_id', i.id, 'raiz_id', r.id, 'fluxo', m.nome, 'cnj', r.cnj, 'cliente', r.cliente,
               'advogado', (select nome_advbox from colaboradores where id = r.advogado_colaborador_id),
               'etapa_titulo', t.titulo, 'concluida_em', t.concluida_em, 'atlas_task_id', t.atlas_task_id,
               'desde', coalesce(t.concluida_em, t.liberada_em),
               'motivo', case when t.status = 'concluida' then 'concluida_sem_resposta' else 'aprovacao_do_lider' end,
               'perguntas', jsonb_agg(p order by p->>'chave')) as x
        from wf_instancias i
        join wf_instancias r on r.id = _wf_raiz(i.id)
        join wf_modelos m on m.id = i.modelo_id
        cross join lateral jsonb_array_elements(_wf_perguntas_pendentes(i.id)) p
        join wf_etapas_modelo em on em.modelo_id = i.modelo_id and em.codigo = p->>'apos'
        join wf_tarefas t on t.instancia_id = i.id and t.etapa_modelo_id = em.id
       where i.status = 'ativo'
         and (   (t.status = 'concluida' and p->>'quem' <> 'lider' and v_colab is not null and r.advogado_colaborador_id = v_colab)
              or (_wf_eh_lider_do_fluxo(i.id) and (t.status = 'concluida' or p->>'quem' = 'lider')))
       group by i.id, r.id, m.nome, r.cnj, r.cliente, r.advogado_colaborador_id, t.titulo, t.concluida_em, t.atlas_task_id, t.liberada_em, t.status) s), '[]'::jsonb);
end $$;

-- double check (18:30): pergunta sem resposta depois que a etapa foi concluída no Atlas
create or replace function public._dc_wf_decisoes(p_dia date)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  insert into _inc
  select 'wf_decisao|' || i.id || '|' || (p->>'chave'), 'pendencia_controladoria', 2,
         coalesce((t.concluida_em at time zone 'America/Sao_Paulo')::date, p_dia), r.cnj, null, null, t.atlas_task_id,
         'Fluxo #' || r.id || ' (' || m.nome || ', ' || coalesce(r.cliente, 's/ cliente') || '): "' || coalesce(t.titulo, em.codigo) || '" foi concluída'
           || coalesce(' em ' || to_char(t.concluida_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'), '')
           || ' sem a decisão "' || (p->>'pergunta') || '". As próximas etapas estão paradas.',
         'O líder da equipe (' || coalesce((select string_agg(cl.nome_advbox, ', ') from lideres_equipes le join perfis pf on pf.user_id = le.user_id and pf.papel = 'lider'
                   join colaboradores cl on cl.id = pf.colaborador_id where le.equipe_id = r.equipe_id), 'sem líder cadastrado')
           || ') responde no Atlas, pelo aviso de decisões pendentes da extensão, ou no painel, no detalhe do fluxo.',
         jsonb_build_object('fluxo_id', r.id, 'instancia_id', i.id, 'chave', p->>'chave', 'pergunta', p->>'pergunta',
           'advogado', (select nome_advbox from colaboradores where id = r.advogado_colaborador_id), 'atlas_task_id', t.atlas_task_id)
    from wf_instancias i
    join wf_instancias r on r.id = _wf_raiz(i.id)
    join wf_modelos m on m.id = i.modelo_id
    cross join lateral jsonb_array_elements(_wf_perguntas_pendentes(i.id)) p
    join wf_etapas_modelo em on em.modelo_id = i.modelo_id and em.codigo = p->>'apos'
    join wf_tarefas t on t.instancia_id = i.id and t.etapa_modelo_id = em.id
   where i.status = 'ativo' and t.status = 'concluida'
  on conflict (chave) do nothing;
end $$;

do $$
declare d text := pg_get_functiondef('public.double_check_atlas_executar(date,text)'::regprocedure);
begin
  if position('_dc_wf_decisoes' in d) > 0 then return; end if;
  if position('perform public._dc_conclusoes(v_ini, v_dia);' in d) = 0 then raise exception '0069: âncora não encontrada em double_check_atlas_executar'; end if;
  d := replace(d, 'perform public._dc_conclusoes(v_ini, v_dia);',
                  'perform public._dc_conclusoes(v_ini, v_dia);   perform public._dc_wf_decisoes(v_dia);   -- 0069 decisões do workflow' || chr(10) || ' ');
  execute d;
end $$;

revoke all on function public._wf_perguntas_pendentes(bigint) from public, anon, authenticated;
revoke all on function public._dc_wf_decisoes(date) from public, anon, authenticated;
revoke all on function public.ext_wf_decisoes(uuid) from public, anon;
revoke all on function public.ext_wf_pendencias() from public, anon;
grant execute on function public.ext_wf_decisoes(uuid) to authenticated;
grant execute on function public.ext_wf_pendencias() to authenticated;
