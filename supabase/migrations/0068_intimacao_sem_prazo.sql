-- 0068 — Triagem: "sem prazo para manifestação" (27/11/2026)
-- Pedido da controladoria: na triagem, informar que a intimação não tem prazo para manifestação; ela fica tratada
-- sem abrir workflow e, no CNJ, é arquivada. Vale para CNJ, Webjur e Atlas; só a controladoria registra e desfaz.

create table if not exists public.intimacoes_tratamento (
  id bigint generated always as identity primary key,
  origem_tipo text not null check (origem_tipo in ('cnj', 'webjur', 'atlas_intimacao')),
  origem_id text not null,
  tratamento text not null default 'sem_prazo' check (tratamento in ('sem_prazo')),
  cnj text,
  motivo text check (length(motivo) <= 500),
  por uuid default auth.uid(),
  em timestamptz not null default now(),
  desfeito_em timestamptz,
  desfeito_por uuid,
  desfeito_motivo text
);
create unique index if not exists intimacoes_tratamento_ativo on public.intimacoes_tratamento (origem_tipo, origem_id) where desfeito_em is null;
alter table public.intimacoes_tratamento enable row level security;   -- acesso só pelas funções abaixo
revoke all on public.intimacoes_tratamento from anon, authenticated;

create or replace function public.wf_tratar_sem_prazo(p_origem_tipo text, p_origem_id text, p_motivo text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare v_cnj text; v_mot text := nullif(btrim(coalesce(p_motivo, '')), ''); v_fluxo bigint; v_arq int := 0;
begin
  if not is_admin() then raise exception 'Somente a controladoria trata intimações' using errcode = '42501'; end if;
  if length(v_mot) > 500 then raise exception 'Motivo muito longo (máximo de 500 caracteres)'; end if;
  if p_origem_tipo = 'cnj' then select cnj into v_cnj from cnj_comunicacoes where id::text = p_origem_id;
  elsif p_origem_tipo = 'webjur' then select cnj into v_cnj from publicacoes where id::text = p_origem_id;
  elsif p_origem_tipo = 'atlas_intimacao' then select coalesce(cnj, process_number) into v_cnj from atlas_intimacoes where id::text = p_origem_id;
  else raise exception 'Origem inválida: %', p_origem_tipo; end if;
  if not found then raise exception 'Intimação % (%) não encontrada', p_origem_id, p_origem_tipo; end if;
  select id into v_fluxo from wf_instancias where origem_tipo = p_origem_tipo and origem_id = p_origem_id and pai_instancia_id is null and status = 'ativo';
  if v_fluxo is not null then raise exception 'Esta intimação já tem o fluxo #% ativo: cancele o fluxo antes de registrar que não há prazo', v_fluxo; end if;
  if exists (select 1 from intimacoes_tratamento where origem_tipo = p_origem_tipo and origem_id = p_origem_id and desfeito_em is null) then
    raise exception 'Esta intimação já foi registrada como sem prazo para manifestação';
  end if;
  insert into intimacoes_tratamento (origem_tipo, origem_id, cnj, motivo) values (p_origem_tipo, p_origem_id, v_cnj, v_mot);
  if p_origem_tipo = 'cnj' then
    update cnj_comunicacoes set arquivada_em = now(), arquivada_por = auth.uid(),
           arquivada_motivo = 'Sem prazo para manifestação' || coalesce(': ' || v_mot, '')
     where id::text = p_origem_id and arquivada_em is null;
    get diagnostics v_arq = row_count;
    if v_arq > 0 then insert into cnj_arquivo_eventos (acao, ids, motivo)
      values ('arquivar', array[p_origem_id::bigint], 'Sem prazo para manifestação' || coalesce(': ' || v_mot, '')); end if;
  end if;
  return jsonb_build_object('ok', true, 'arquivada', v_arq > 0);
end $$;

create or replace function public.wf_desfazer_sem_prazo(p_origem_tipo text, p_origem_id text, p_motivo text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare v_n int;
begin
  if not is_admin() then raise exception 'Somente a controladoria trata intimações' using errcode = '42501'; end if;
  perform _exigir_motivo(p_motivo);
  update intimacoes_tratamento set desfeito_em = now(), desfeito_por = auth.uid(), desfeito_motivo = btrim(p_motivo)
   where origem_tipo = p_origem_tipo and origem_id = p_origem_id and desfeito_em is null;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Esta intimação não está registrada como sem prazo'; end if;
  if p_origem_tipo = 'cnj' then
    update cnj_comunicacoes set arquivada_em = null, arquivada_por = null, arquivada_motivo = null
     where id::text = p_origem_id and arquivada_em is not null;
    get diagnostics v_n = row_count;
    if v_n > 0 then insert into cnj_arquivo_eventos (acao, ids, motivo) values ('desarquivar', array[p_origem_id::bigint], 'Desfeito "sem prazo": ' || btrim(p_motivo)); end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- tratamento de cada intimação da lista: fluxo (0065) ou "sem prazo" (0068)
create or replace function public.wf_fluxos_por_origem(p_origem_tipo text, p_ids text[])
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.pode_ler_tudo() then raise exception 'Somente a controladoria e a diretoria' using errcode = '42501'; end if;
  if p_origem_tipo not in ('cnj', 'webjur', 'atlas_intimacao') then raise exception 'Origem inválida: %', p_origem_tipo; end if;
  if coalesce(array_length(p_ids, 1), 0) > 2000 then raise exception 'No máximo 2000 intimações por consulta'; end if;
  return coalesce((
    select jsonb_object_agg(t.origem_id, jsonb_build_object('sem_prazo', true, 'em', t.em, 'motivo', t.motivo,
             'por', (select coalesce(c.nome_advbox, u.email) from auth.users u left join perfis pf on pf.user_id = u.id
                       left join colaboradores c on c.id = pf.colaborador_id where u.id = t.por)))
      from intimacoes_tratamento t
     where t.origem_tipo = p_origem_tipo and t.origem_id = any(p_ids) and t.desfeito_em is null), '{}'::jsonb)
  || coalesce((
    select jsonb_object_agg(x.origem_id, jsonb_build_object('id', x.id, 'status', x.status, 'modelo', x.modelo))
      from (select distinct on (i.origem_id) i.origem_id, i.id, i.status, m.nome as modelo
              from wf_instancias i join wf_modelos m on m.id = i.modelo_id
             where i.origem_tipo = p_origem_tipo and i.origem_id = any(p_ids) and i.pai_instancia_id is null
             order by i.origem_id, (i.status = 'ativo') desc, i.id desc) x), '{}'::jsonb);
end $$;

revoke all on function public.wf_tratar_sem_prazo(text, text, text) from public, anon;
revoke all on function public.wf_desfazer_sem_prazo(text, text, text) from public, anon;
grant execute on function public.wf_tratar_sem_prazo(text, text, text) to authenticated;
grant execute on function public.wf_desfazer_sem_prazo(text, text, text) to authenticated;
