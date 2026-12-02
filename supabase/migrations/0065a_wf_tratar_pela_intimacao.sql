-- 0065 — Workflows: tratar a intimação direto na lista de intimações (27/11/2026)
-- Pedido da controladoria: abrir o fluxo a partir das listas de intimações (CNJ e Webjur), sem digitar o id da intimação
-- no menu de Workflows. O painel precisa saber, para cada intimação da lista, se ela já tem fluxo (e qual).
-- Função só de leitura; mesma visibilidade da lista de fluxos para quem lê tudo (controladoria e diretoria).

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
    select jsonb_object_agg(x.origem_id, jsonb_build_object('id', x.id, 'status', x.status, 'modelo', x.modelo))
      from (select distinct on (i.origem_id) i.origem_id, i.id, i.status, m.nome as modelo
              from wf_instancias i join wf_modelos m on m.id = i.modelo_id
             where i.origem_tipo = p_origem_tipo and i.origem_id = any(p_ids) and i.pai_instancia_id is null
             order by i.origem_id, (i.status = 'ativo') desc, i.id desc) x), '{}'::jsonb);
end $$;

revoke all on function public.wf_fluxos_por_origem(text, text[]) from public, anon;
grant execute on function public.wf_fluxos_por_origem(text, text[]) to authenticated;
