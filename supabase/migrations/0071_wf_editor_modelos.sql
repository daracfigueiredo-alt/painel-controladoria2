-- 0071 — Editor de modelos de workflow no painel (28/11/2026, pedido da controladoria).
-- Menu "Modelos de workflow": lista os fluxos e permite à controladoria (admin) editar nome, prazo, peça, ativação,
-- etapas (incluir, remover, reordenar, mudar papel, prazo, dependências, condições, checklist) e decisões.
-- Regras:
--  * Fluxos já abertos guardaram as suas etapas na abertura (wf_tarefas). Etapa NOVA só entra nos fluxos abertos
--    depois de salvar. Etapa REMOVIDA continua nos fluxos já abertos: se ela já foi usada, fica inativa (ativa = false)
--    em vez de apagada; se nunca foi usada, é apagada.
--  * Prazo, dependências e condição de uma etapa existente valem também para as etapas ainda não liberadas dos
--    fluxos em andamento (o motor lê o modelo a cada ciclo). O título é fixado quando o fluxo abre.
--  * Toda gravação guarda uma versão (retrato completo) em wf_modelos_versoes; restaurar = carregar a versão no editor
--    e salvar de novo (com motivo). A tabela de auditoria registra cada linha alterada.
--  * Não é possível remover uma decisão que um fluxo ativo ainda espera, nem desativar um workflow que outro
--    workflow ativo usa como rotina.

alter table public.wf_etapas_modelo add column if not exists ativa boolean not null default true;

create table if not exists public.wf_modelos_versoes (
  id bigserial primary key,
  modelo_id bigint not null references public.wf_modelos(id),
  versao integer not null,
  retrato jsonb not null,
  motivo text not null,
  criado_por uuid,
  criado_em timestamptz not null default now(),
  unique (modelo_id, versao)
);
alter table public.wf_modelos_versoes enable row level security;
revoke all on public.wf_modelos_versoes from anon, authenticated;

-- Só as etapas ativas entram nos fluxos novos.
do $$
declare d text;
begin
  d := pg_get_functiondef('public._wf_criar_instancia(text,bigint,bigint,jsonb)'::regprocedure);
  if position('and ativa order by ordem' in d) > 0 then return; end if;
  if position('where modelo_id = m.id order by ordem' in d) = 0 then
    raise exception '0071: âncora de _wf_criar_instancia não encontrada';
  end if;
  execute replace(d, 'where modelo_id = m.id order by ordem', 'where modelo_id = m.id and ativa order by ordem');
end $$;

drop trigger if exists wf_modelos_auditoria on public.wf_modelos;
create trigger wf_modelos_auditoria after insert or update or delete on public.wf_modelos
  for each row execute function public.tg_auditar_configuracao();

-- Retrato do modelo (etapas ativas e decisões), no formato que o editor usa.
create or replace function public._wf_retrato(p_modelo bigint)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'modelo', jsonb_build_object('codigo', m.codigo, 'nome', m.nome, 'tipo', m.tipo, 'descricao', m.descricao,
       'ativo', m.ativo, 'prazo_legal_dias', m.prazo_legal_dias, 'nome_peca', m.nome_peca, 'ordem', m.ordem),
    'etapas', coalesce((select jsonb_agg(jsonb_build_object('codigo', e.codigo, 'titulo', e.titulo, 'papel', e.papel,
       'sub_fluxo', e.sub_fluxo, 'depende_de', to_jsonb(coalesce(e.depende_de, '{}')), 'condicao', e.condicao,
       'prazo_dias', e.prazo_dias, 'teto_antes_pf', e.teto_antes_pf, 'leva_pf', e.leva_pf,
       'checklist', to_jsonb(coalesce(e.checklist, '{}')), 'orientacao', e.orientacao, 'exige_evidencia', e.exige_evidencia)
       order by e.ordem, e.id) from wf_etapas_modelo e where e.modelo_id = m.id and e.ativa), '[]'),
    'decisoes', coalesce((select jsonb_agg(jsonb_build_object('chave', d.chave, 'pergunta', d.pergunta, 'quem', d.quem,
       'apos', d.apos, 'tipo', d.tipo, 'opcoes', d.opcoes) order by d.chave)
       from wf_decisoes_modelo d where d.modelo_id = m.id), '[]'))
  from wf_modelos m where m.id = p_modelo
$$;

create or replace function public.wf_modelos_listar()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not pode_ler_tudo() then raise exception 'Somente a controladoria e a diretoria' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'codigo', m.codigo, 'nome', m.nome, 'tipo', m.tipo, 'ativo', m.ativo, 'ordem', m.ordem, 'descricao', m.descricao,
      'prazo_legal_dias', m.prazo_legal_dias, 'nome_peca', m.nome_peca,
      'etapas', (select count(*) from wf_etapas_modelo e where e.modelo_id = m.id and e.ativa),
      'decisoes', (select count(*) from wf_decisoes_modelo d where d.modelo_id = m.id),
      'fluxos_ativos', (select count(*) from wf_instancias i where i.modelo_id = m.id and i.status = 'ativo'),
      'fluxos_total', (select count(*) from wf_instancias i where i.modelo_id = m.id),
      'usado_em', coalesce((select jsonb_agg(distinct pm.nome) from wf_etapas_modelo pe join wf_modelos pm on pm.id = pe.modelo_id
                             where pe.sub_fluxo = m.codigo and pe.ativa), '[]'),
      'rotinas', coalesce((select jsonb_agg(distinct e.sub_fluxo) from wf_etapas_modelo e where e.modelo_id = m.id and e.ativa
                             and e.sub_fluxo is not null), '[]'),
      'versao', (select max(versao) from wf_modelos_versoes v where v.modelo_id = m.id),
      'alterado_em', (select max(criado_em) from wf_modelos_versoes v where v.modelo_id = m.id))
    order by m.ordem nulls last, m.nome) from wf_modelos m), '[]');
end $$;

create or replace function public.wf_modelo_obter(p_codigo text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare m wf_modelos;
begin
  if not pode_ler_tudo() then raise exception 'Somente a controladoria e a diretoria' using errcode = '42501'; end if;
  select * into m from wf_modelos where codigo = p_codigo;
  if m.id is null then raise exception 'Workflow % não encontrado', p_codigo; end if;
  return _wf_retrato(m.id) || jsonb_build_object(
    'fluxos_ativos', (select count(*) from wf_instancias i where i.modelo_id = m.id and i.status = 'ativo'),
    'usado_em', coalesce((select jsonb_agg(distinct pm.nome) from wf_etapas_modelo pe join wf_modelos pm on pm.id = pe.modelo_id
                           where pe.sub_fluxo = m.codigo and pe.ativa), '[]'),
    'etapas_inativas', coalesce((select jsonb_agg(jsonb_build_object('codigo', e.codigo, 'titulo', e.titulo) order by e.ordem)
                           from wf_etapas_modelo e where e.modelo_id = m.id and not e.ativa), '[]'),
    'modelos', coalesce((select jsonb_agg(jsonb_build_object('codigo', x.codigo, 'nome', x.nome, 'tipo', x.tipo, 'ativo', x.ativo)
                           order by x.ordem nulls last, x.nome) from wf_modelos x where x.id <> m.id), '[]'),
    'versoes', coalesce((select jsonb_agg(jsonb_build_object('versao', v.versao, 'motivo', v.motivo, 'criado_em', v.criado_em,
                           'por', coalesce((select c.nome_advbox from perfis p join colaboradores c on c.id = p.colaborador_id
                                             where p.user_id = v.criado_por), case when v.criado_por is null then 'Sistema' else 'Controladoria' end))
                           order by v.versao desc) from wf_modelos_versoes v where v.modelo_id = m.id), '[]'));
end $$;

create or replace function public.wf_modelo_versao(p_codigo text, p_versao integer)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare r jsonb;
begin
  if not pode_ler_tudo() then raise exception 'Somente a controladoria e a diretoria' using errcode = '42501'; end if;
  select v.retrato into r from wf_modelos_versoes v join wf_modelos m on m.id = v.modelo_id
   where m.codigo = p_codigo and v.versao = p_versao;
  if r is null then raise exception 'Versão % do workflow % não encontrada', p_versao, p_codigo; end if;
  return r;
end $$;

-- Guarda uma versão; na primeira edição, guarda antes a versão original (como estava antes do editor).
create or replace function public._wf_versionar(p_modelo bigint, p_motivo text, p_retrato_antes jsonb)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare v int;
begin
  v := coalesce((select max(versao) from wf_modelos_versoes where modelo_id = p_modelo), 0);
  if v = 0 and p_retrato_antes is not null then
    insert into wf_modelos_versoes (modelo_id, versao, retrato, motivo, criado_por)
    values (p_modelo, 1, p_retrato_antes, 'Versão original (antes da primeira edição pelo painel)', null);
    v := 1;
  end if;
  insert into wf_modelos_versoes (modelo_id, versao, retrato, motivo, criado_por)
  values (p_modelo, v + 1, _wf_retrato(p_modelo), btrim(p_motivo), auth.uid());
  return v + 1;
end $$;

create or replace function public.admin_wf_modelo_salvar(p_codigo text, p_dados jsonb, p_motivo text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  m wf_modelos; v_antes jsonb; v_et jsonb; v_dec jsonb; v_mod jsonb; e jsonb; d jsonb; o jsonb;
  v_cods text[]; v_chaves text[]; k text; termo text; v_val text; v_tipo text; v_n int; v_ord int := 0;
  v_id bigint; v_ver int; v_x record; v_rest text[]; v_mudou boolean;
  v_prazo int; v_teto int; v_desativadas int := 0; v_apagadas int := 0; v_novas int := 0; v_vals text[];
begin
  if not is_admin() then raise exception 'Somente a controladoria (administradores) edita os workflows' using errcode = '42501'; end if;
  perform _exigir_motivo(p_motivo);
  select * into m from wf_modelos where codigo = p_codigo for update;
  if m.id is null then raise exception 'Workflow % não encontrado', p_codigo; end if;
  v_antes := _wf_retrato(m.id);
  v_mod := coalesce(p_dados->'modelo', '{}');
  v_et := coalesce(p_dados->'etapas', '[]');
  v_dec := coalesce(p_dados->'decisoes', '[]');
  if jsonb_typeof(v_et) <> 'array' or jsonb_typeof(v_dec) <> 'array' then raise exception 'Formato inválido'; end if;
  v_n := jsonb_array_length(v_et);
  if v_n = 0 then raise exception 'O workflow precisa de pelo menos uma etapa'; end if;
  if v_n > 40 then raise exception 'No máximo 40 etapas por workflow'; end if;
  if jsonb_array_length(v_dec) > 20 then raise exception 'No máximo 20 decisões por workflow'; end if;

  -- Dados gerais
  if length(btrim(coalesce(v_mod->>'nome', ''))) < 3 then raise exception 'Informe o nome do workflow'; end if;
  v_prazo := nullif(v_mod->>'prazo_legal_dias', '')::int;
  if v_prazo is not null and (v_prazo < 1 or v_prazo > 60) then raise exception 'Prazo legal: de 1 a 60 dias (ou vazio)'; end if;
  if m.ativo and not coalesce((v_mod->>'ativo')::boolean, true) then
    select string_agg(distinct pm.nome, ', ') into termo from wf_etapas_modelo pe join wf_modelos pm on pm.id = pe.modelo_id
     where pe.sub_fluxo = m.codigo and pe.ativa and pm.ativo and pm.id <> m.id;
    if termo is not null then
      raise exception 'Não dá para desativar: este workflow é rotina de %. Retire-o desses workflows antes.', termo;
    end if;
  end if;

  -- Códigos das etapas
  select array_agg(x->>'codigo' order by n) into v_cods from jsonb_array_elements(v_et) with ordinality t(x, n);
  foreach k in array v_cods loop
    if k is null or k !~ '^[a-z][a-z0-9_]{1,39}$' then
      raise exception 'Código de etapa inválido: "%". Use letras minúsculas sem acento, números e _, começando por letra.', coalesce(k, '');
    end if;
  end loop;
  if (select count(distinct c) from unnest(v_cods) c) <> v_n then raise exception 'Há duas etapas com o mesmo código'; end if;

  -- Decisões
  select coalesce(array_agg(x->>'chave'), '{}') into v_chaves from jsonb_array_elements(v_dec) x;
  foreach k in array v_chaves loop
    if k is null or k !~ '^[a-z][a-z0-9_]{1,39}$' then
      raise exception 'Código de decisão inválido: "%". Use letras minúsculas sem acento, números e _.', coalesce(k, '');
    end if;
    if k = 'via_fluxo_pai' then raise exception 'O código via_fluxo_pai é reservado pelo sistema'; end if;
  end loop;
  if (select count(distinct c) from unnest(v_chaves) c) <> coalesce(array_length(v_chaves, 1), 0) then
    raise exception 'Há duas decisões com o mesmo código';
  end if;
  for d in select * from jsonb_array_elements(v_dec) loop
    if length(btrim(coalesce(d->>'pergunta', ''))) < 5 then raise exception 'Escreva a pergunta da decisão "%"', d->>'chave'; end if;
    if coalesce(d->>'quem', '') not in ('advogado', 'controladoria', 'lider') then
      raise exception 'Decisão "%": quem responde deve ser advogado, controladoria ou líder', d->>'chave';
    end if;
    if coalesce(d->>'tipo', 'booleana') not in ('booleana', 'multipla') then raise exception 'Decisão "%": tipo inválido', d->>'chave'; end if;
    if nullif(d->>'apos', '') is not null and not ((d->>'apos') = any(v_cods)) then
      raise exception 'Decisão "%": é perguntada depois de uma etapa que não existe mais (%)', d->>'chave', d->>'apos';
    end if;
    if coalesce(d->>'tipo', 'booleana') = 'multipla' then
      if jsonb_typeof(d->'opcoes') <> 'array' or jsonb_array_length(d->'opcoes') < 2 then
        raise exception 'Decisão "%": a múltipla escolha precisa de pelo menos 2 opções', d->>'chave';
      end if;
      v_vals := '{}';
      for o in select * from jsonb_array_elements(d->'opcoes') loop
        if coalesce(o->>'valor', '') !~ '^[A-Za-z0-9_]{1,40}$' or length(btrim(coalesce(o->>'rotulo', ''))) < 2 then
          raise exception 'Decisão "%": cada opção precisa de código (letras, números e _) e de texto', d->>'chave';
        end if;
        if (o->>'valor') = any(v_vals) then raise exception 'Decisão "%": opção repetida (%)', d->>'chave', o->>'valor'; end if;
        v_vals := v_vals || (o->>'valor');
      end loop;
    end if;
  end loop;

  -- Etapas
  for e in select * from jsonb_array_elements(v_et) loop
    k := e->>'codigo';
    if (nullif(e->>'papel', '') is null) = (nullif(e->>'sub_fluxo', '') is null) then
      raise exception 'Etapa "%": escolha um responsável (papel) OU uma rotina (outro workflow), não os dois', k;
    end if;
    if nullif(e->>'papel', '') is not null then
      if e->>'papel' not in ('advogado', 'assistente', 'controladoria', 'lider') then raise exception 'Etapa "%": papel inválido', k; end if;
      if length(btrim(coalesce(e->>'titulo', ''))) < 3 then raise exception 'Etapa "%": escreva o título da tarefa', k; end if;
    else
      if not exists (select 1 from wf_modelos where codigo = e->>'sub_fluxo' and ativo) then
        raise exception 'Etapa "%": a rotina % não existe ou está inativa', k, e->>'sub_fluxo';
      end if;
      if e->>'sub_fluxo' = m.codigo then raise exception 'Etapa "%": o workflow não pode chamar a si mesmo', k; end if;
      -- ciclo: a rotina (ou as rotinas dela) não pode chamar este workflow
      if exists (with recursive cad(cod) as (
                   select (e->>'sub_fluxo')::text
                   union
                   select se.sub_fluxo from cad join wf_modelos sm on sm.codigo = cad.cod
                     join wf_etapas_modelo se on se.modelo_id = sm.id and se.ativa and se.sub_fluxo is not null)
                 select 1 from cad where cod = m.codigo) then
        raise exception 'Etapa "%": a rotina % já chama este workflow (ciclo)', k, e->>'sub_fluxo';
      end if;
    end if;
    if coalesce(nullif(e->>'prazo_dias', '')::int, 0) not between 0 and 60 then raise exception 'Etapa "%": prazo de 0 a 60 dias', k; end if;
    v_teto := nullif(e->>'teto_antes_pf', '')::int;
    if v_teto is not null and v_teto not between 0 and 30 then raise exception 'Etapa "%": limite antes do PF de 0 a 30 dias', k; end if;
    if e ? 'depende_de' and jsonb_typeof(e->'depende_de') = 'array' then
      for termo in select jsonb_array_elements_text(e->'depende_de') loop
        if termo = k then raise exception 'Etapa "%": não pode depender de si mesma', k; end if;
        if not (termo = any(v_cods)) then raise exception 'Etapa "%": depende de uma etapa que não existe (%)', k, termo; end if;
      end loop;
    end if;
    if nullif(btrim(coalesce(e->>'condicao', '')), '') is not null then
      foreach termo in array string_to_array(e->>'condicao', '&') loop
        termo := btrim(termo);
        if termo = '' then raise exception 'Etapa "%": condição mal formada', k; end if;
        if position('∋' in termo) > 0 then
          v_val := split_part(termo, '∋', 2); termo := split_part(termo, '∋', 1);
          select x->>'tipo', x->'opcoes' into v_tipo, o from jsonb_array_elements(v_dec) x where x->>'chave' = termo;
          if v_tipo is distinct from 'multipla' then raise exception 'Etapa "%": a condição usa "%" como múltipla escolha, mas essa decisão não é de múltipla escolha', k, termo; end if;
          if not exists (select 1 from jsonb_array_elements(o) z where z->>'valor' = v_val) then
            raise exception 'Etapa "%": a opção % não existe na decisão "%"', k, v_val, termo;
          end if;
        else
          termo := ltrim(termo, '!');
          if termo <> 'via_fluxo_pai' then
            select x->>'tipo' into v_tipo from jsonb_array_elements(v_dec) x where x->>'chave' = termo;
            if v_tipo is null then raise exception 'Etapa "%": a condição usa a decisão "%", que não existe', k, termo; end if;
            if v_tipo <> 'booleana' then raise exception 'Etapa "%": a decisão "%" é de múltipla escolha; escolha uma opção', k, termo; end if;
          end if;
        end if;
        v_tipo := null;
      end loop;
    end if;
  end loop;

  -- Dependências sem ciclo (ordenação topológica)
  v_rest := v_cods;
  loop
    v_mudou := false;
    for e in select * from jsonb_array_elements(v_et) loop
      k := e->>'codigo';
      if k = any(v_rest) and not exists (select 1 from jsonb_array_elements_text(coalesce(e->'depende_de', '[]')) dd
                                           where dd = any(v_rest)) then
        v_rest := array_remove(v_rest, k); v_mudou := true;
      end if;
    end loop;
    exit when not v_mudou or coalesce(array_length(v_rest, 1), 0) = 0;
  end loop;
  if coalesce(array_length(v_rest, 1), 0) > 0 then
    raise exception 'As dependências formam um ciclo entre as etapas: %', array_to_string(v_rest, ', ');
  end if;

  -- Decisão removida que um fluxo ativo ainda espera
  for v_x in select dm.chave from wf_decisoes_modelo dm where dm.modelo_id = m.id and not (dm.chave = any(v_chaves)) loop
    select count(distinct i.id) into v_n from wf_instancias i join wf_tarefas t on t.instancia_id = i.id
      join wf_etapas_modelo em on em.id = t.etapa_modelo_id
     where i.modelo_id = m.id and i.status = 'ativo' and t.status not in ('concluida', 'dispensada', 'cancelada')
       and v_x.chave = any(_wf_cond_chaves(em.condicao)) and (i.decisoes -> v_x.chave) is null;
    if v_n > 0 then
      raise exception 'A decisão "%" ainda é esperada em % fluxo(s) ativo(s). Responda, conclua ou cancele esses fluxos antes de removê-la.', v_x.chave, v_n;
    end if;
  end loop;

  -- Gravação: modelo
  update wf_modelos set nome = btrim(v_mod->>'nome'), descricao = nullif(btrim(coalesce(v_mod->>'descricao', '')), ''),
         prazo_legal_dias = v_prazo, nome_peca = nullif(btrim(coalesce(v_mod->>'nome_peca', '')), ''),
         ativo = coalesce((v_mod->>'ativo')::boolean, ativo),
         ordem = coalesce(nullif(v_mod->>'ordem', '')::int, ordem)
   where id = m.id;

  -- Etapas: na ordem recebida (ordem 10, 20, 30…)
  for e in select x from jsonb_array_elements(v_et) with ordinality t(x, n) order by n loop
    v_ord := v_ord + 10;
    select id into v_id from wf_etapas_modelo where modelo_id = m.id and codigo = e->>'codigo';
    if v_id is null then
      insert into wf_etapas_modelo (modelo_id, codigo, ordem, titulo, papel, sub_fluxo, depende_de, condicao, prazo_dias,
                                    teto_antes_pf, leva_pf, checklist, orientacao, exige_evidencia, ativa)
      values (m.id, e->>'codigo', v_ord,
              coalesce(nullif(btrim(coalesce(e->>'titulo', '')), ''), (select nome from wf_modelos where codigo = e->>'sub_fluxo')),
              nullif(e->>'papel', ''), nullif(e->>'sub_fluxo', ''),
              coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(e->'depende_de', '[]')) x), '{}'),
              nullif(btrim(coalesce(e->>'condicao', '')), ''), coalesce(nullif(e->>'prazo_dias', '')::int, 0),
              nullif(e->>'teto_antes_pf', '')::int, coalesce((e->>'leva_pf')::boolean, false),
              coalesce((select array_agg(btrim(x)) from jsonb_array_elements_text(coalesce(e->'checklist', '[]')) x where btrim(x) <> ''), '{}'),
              nullif(btrim(coalesce(e->>'orientacao', '')), ''), nullif(btrim(coalesce(e->>'exige_evidencia', '')), ''), true);
      v_novas := v_novas + 1;
    else
      update wf_etapas_modelo set ordem = v_ord,
             titulo = coalesce(nullif(btrim(coalesce(e->>'titulo', '')), ''), (select nome from wf_modelos where codigo = e->>'sub_fluxo')),
             papel = nullif(e->>'papel', ''), sub_fluxo = nullif(e->>'sub_fluxo', ''),
             depende_de = coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(e->'depende_de', '[]')) x), '{}'),
             condicao = nullif(btrim(coalesce(e->>'condicao', '')), ''), prazo_dias = coalesce(nullif(e->>'prazo_dias', '')::int, 0),
             teto_antes_pf = nullif(e->>'teto_antes_pf', '')::int, leva_pf = coalesce((e->>'leva_pf')::boolean, false),
             checklist = coalesce((select array_agg(btrim(x)) from jsonb_array_elements_text(coalesce(e->'checklist', '[]')) x where btrim(x) <> ''), '{}'),
             orientacao = nullif(btrim(coalesce(e->>'orientacao', '')), ''), exige_evidencia = nullif(btrim(coalesce(e->>'exige_evidencia', '')), ''),
             ativa = true
       where id = v_id;
    end if;
  end loop;

  -- Etapas retiradas: inativa se já foi usada em algum fluxo; apaga se nunca foi usada
  for v_x in select id from wf_etapas_modelo where modelo_id = m.id and ativa and not (codigo = any(v_cods)) loop
    if exists (select 1 from wf_tarefas where etapa_modelo_id = v_x.id) then
      update wf_etapas_modelo set ativa = false where id = v_x.id; v_desativadas := v_desativadas + 1;
    else
      delete from wf_etapas_modelo where id = v_x.id; v_apagadas := v_apagadas + 1;
    end if;
  end loop;
  -- etapa inativa que voltou com o mesmo código já foi reativada acima; inativas nunca usadas podem sair
  delete from wf_etapas_modelo em where em.modelo_id = m.id and not em.ativa
     and not exists (select 1 from wf_tarefas t where t.etapa_modelo_id = em.id);

  -- Decisões
  delete from wf_decisoes_modelo where modelo_id = m.id and not (chave = any(v_chaves));
  insert into wf_decisoes_modelo (modelo_id, chave, pergunta, quem, apos, tipo, opcoes)
  select m.id, x->>'chave', btrim(x->>'pergunta'), x->>'quem', nullif(x->>'apos', ''), coalesce(x->>'tipo', 'booleana'),
         case when coalesce(x->>'tipo', 'booleana') = 'multipla' then x->'opcoes' end
    from jsonb_array_elements(v_dec) x
  on conflict (modelo_id, chave) do update set pergunta = excluded.pergunta, quem = excluded.quem, apos = excluded.apos,
     tipo = excluded.tipo, opcoes = excluded.opcoes;

  v_ver := _wf_versionar(m.id, p_motivo, v_antes);
  return jsonb_build_object('versao', v_ver, 'etapas', jsonb_array_length(v_et), 'novas', v_novas,
    'apagadas', v_apagadas, 'inativadas', v_desativadas,
    'fluxos_ativos', (select count(*) from wf_instancias where modelo_id = m.id and status = 'ativo'));
end $$;

-- Novo workflow: em branco (uma etapa de análise) ou cópia de outro. Começa INATIVO, para revisar antes de usar.
create or replace function public.admin_wf_modelo_criar(p_codigo text, p_nome text, p_tipo text, p_copiar_de text, p_motivo text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_id bigint; o wf_modelos; v_cod text := upper(btrim(coalesce(p_codigo, '')));
begin
  if not is_admin() then raise exception 'Somente a controladoria (administradores) cria workflows' using errcode = '42501'; end if;
  perform _exigir_motivo(p_motivo);
  if v_cod !~ '^[A-Z][A-Z0-9_]{2,39}$' then
    raise exception 'Código inválido: use MAIÚSCULAS sem acento, números e _ (ex.: IMPUGNACAO_CALCULOS)';
  end if;
  if exists (select 1 from wf_modelos where codigo = v_cod) then raise exception 'Já existe um workflow com o código %', v_cod; end if;
  if length(btrim(coalesce(p_nome, ''))) < 3 then raise exception 'Informe o nome do workflow'; end if;
  if nullif(p_copiar_de, '') is not null then
    select * into o from wf_modelos where codigo = p_copiar_de;
    if o.id is null then raise exception 'Workflow de origem % não encontrado', p_copiar_de; end if;
  end if;
  if coalesce(p_tipo, o.tipo) not in ('mestre', 'especializado', 'transversal') then raise exception 'Tipo inválido'; end if;
  insert into wf_modelos (codigo, nome, tipo, descricao, ativo, prazo_legal_dias, nome_peca, ordem)
  values (v_cod, btrim(p_nome), coalesce(p_tipo, o.tipo), o.descricao, false, o.prazo_legal_dias, o.nome_peca,
          coalesce((select max(ordem) from wf_modelos where ordem < 900), 0) + 1)
  returning id into v_id;
  if o.id is not null then
    insert into wf_etapas_modelo (modelo_id, codigo, ordem, titulo, papel, sub_fluxo, depende_de, condicao, prazo_dias,
                                  teto_antes_pf, leva_pf, checklist, orientacao, exige_evidencia, ativa)
    select v_id, codigo, ordem, titulo, papel, sub_fluxo, depende_de, condicao, prazo_dias, teto_antes_pf, leva_pf,
           checklist, orientacao, exige_evidencia, true
      from wf_etapas_modelo where modelo_id = o.id and ativa;
    insert into wf_decisoes_modelo (modelo_id, chave, pergunta, quem, apos, tipo, opcoes)
    select v_id, chave, pergunta, quem, apos, tipo, opcoes from wf_decisoes_modelo where modelo_id = o.id;
  else
    insert into wf_etapas_modelo (modelo_id, codigo, ordem, titulo, papel, depende_de, prazo_dias, leva_pf, checklist)
    values (v_id, 'analise', 10, 'ANALISAR {providencia} – {cnj}', 'advogado', '{}', 1, false, '{}');
  end if;
  perform _wf_versionar(v_id, p_motivo, null);
  return jsonb_build_object('codigo', v_cod);
end $$;

revoke all on function public._wf_retrato(bigint) from public, anon, authenticated;
revoke all on function public._wf_versionar(bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.wf_modelos_listar() from public, anon;
revoke all on function public.wf_modelo_obter(text) from public, anon;
revoke all on function public.wf_modelo_versao(text, integer) from public, anon;
revoke all on function public.admin_wf_modelo_salvar(text, jsonb, text) from public, anon;
revoke all on function public.admin_wf_modelo_criar(text, text, text, text, text) from public, anon;
grant execute on function public.wf_modelos_listar() to authenticated;
grant execute on function public.wf_modelo_obter(text) to authenticated;
grant execute on function public.wf_modelo_versao(text, integer) to authenticated;
grant execute on function public.admin_wf_modelo_salvar(text, jsonb, text) to authenticated;
grant execute on function public.admin_wf_modelo_criar(text, text, text, text, text) to authenticated;
