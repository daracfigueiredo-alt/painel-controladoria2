-- =====================================================================
-- 0074 — "Ler processos e enviar ao cadastro no Atlas" em partes (02/12/2026)
-- Erro real (01/12/2026, 19:26): "No máximo 5.000 linhas por envio". A advbox_processos_para_cadastro (0072) montava
-- uma linha por processo E por cliente e mandava tudo numa chamada só à atlas_cadastro_importar (0048), que aceita
-- no máximo 5.000 linhas (trava contra o tempo limite de 30 s do Supabase).
-- Correção:
--   * uma linha por PROCESSO (CNJ), com os clientes juntos em "Nome do cliente" separados por ";" — é o mesmo que a
--     atlas_cadastro_importar já faz ao juntar as linhas repetidas, então o resultado do cadastro não muda;
--   * envio em partes de até 1.000 processos (p_inicio/p_tamanho); só a última parte fecha a conta (p_final), como a
--     importação da planilha no painel. Um processo nunca fica dividido entre duas partes.
--   * a Edge Function advbox-sync chama parte por parte (uma chamada ao banco por parte, cada uma com os seus 30 s);
--     a versão antiga da função (sem parâmetros) continua existindo e passa a fazer as partes num laço só, para não
--     quebrar enquanto a advbox-sync nova não for publicada.
-- Também: wf_fluxos_por_origem (0068) ficou sem o "revoke" de anon num banco reconstruído só pelo repositório
-- (a 0065 da Dara, que tinha a permissão, não está aqui). A função já recusa quem não é controladoria/diretoria.
-- =====================================================================

create or replace function public._advbox_linhas_cadastro() returns table (ordem bigint, linha jsonb)
language sql stable security definer set search_path = public as $$
  with cl as (   -- cada cliente de cada processo, com o CPF/CNPJ entre parênteses (o cadastro lê o documento do texto)
    select p.cnj, p.process_number, p.grupo, p.tipo, p.fase, p.etapa, p.data_processo, p.encerrado_em, p.responsavel,
           nullif(btrim(coalesce(c->>'name', '') || case when nullif(c->>'identification', '') is not null
                                                     then ' (' || (c->>'identification') || ')' else '' end), '') cliente
      from advbox_processos p
      cross join lateral jsonb_array_elements(case when jsonb_array_length(p.clientes) > 0 then p.clientes else '[{}]' end) c
     where p.cnj is not null),
  g as (
    select cnj, max(process_number) numero, string_agg(distinct cliente, ';') clientes, max(grupo) grupo, max(tipo) tipo,
           max(fase) fase, max(etapa) etapa, min(data_processo) data_processo, max(encerrado_em) encerrado_em, max(responsavel) responsavel
      from cl group by cnj)
  select row_number() over (order by cnj), jsonb_build_object(
           'Nome do cliente', clientes, 'Número do processo', numero,
           'Grupo de ação', grupo, 'Tipo de ação', tipo, 'Fase judicial', fase, 'Etapa', etapa,
           'Data do requerimento', _br(data_processo), 'Data do fechamento', _br(encerrado_em), 'Responsável', responsavel)
    from g
$$;
revoke execute on function public._advbox_linhas_cadastro() from public, anon, authenticated;

-- uma parte: processos de p_inicio (0, 1000, 2000…) até p_inicio + p_tamanho; a última parte fecha a conta
create or replace function public.advbox_processos_para_cadastro(p_inicio int, p_tamanho int default 1000) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_total int; v_tam int := least(greatest(coalesce(p_tamanho, 1000), 1), 2000); v_ini int := greatest(coalesce(p_inicio, 0), 0);
        v_linhas jsonb; v_final boolean; r jsonb;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  create temporary table if not exists _advbox_cad (ordem bigint, linha jsonb) on commit drop;
  truncate _advbox_cad;
  insert into _advbox_cad select * from _advbox_linhas_cadastro();
  select count(*) into v_total from _advbox_cad;
  if v_total = 0 then raise exception 'Nenhum processo com número CNJ lido do ADVBOX ainda (use "Ler processos")'; end if;
  if v_ini >= v_total then raise exception 'Parte fora do intervalo: % processo(s) no total', v_total; end if;
  select coalesce(jsonb_agg(linha order by ordem), '[]') into v_linhas from _advbox_cad where ordem > v_ini and ordem <= v_ini + v_tam;
  v_final := v_ini + v_tam >= v_total;
  r := atlas_cadastro_importar(v_linhas, 'API do ADVBOX (GET /lawsuits) ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')
                                 || ' — processos ' || (v_ini + 1) || ' a ' || least(v_ini + v_tam, v_total) || ' de ' || v_total, v_final);
  return r || jsonb_build_object('total_processos', v_total, 'final', v_final, 'proximo', case when v_final then null else v_ini + v_tam end);
end $$;
revoke execute on function public.advbox_processos_para_cadastro(int, int) from public, anon;
grant execute on function public.advbox_processos_para_cadastro(int, int) to authenticated;

-- versão antiga (sem parâmetros, usada pela advbox-sync de 01/12): agora faz as partes num laço só
create or replace function public.advbox_processos_para_cadastro() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ini int := 0; r jsonb; t jsonb := '{"linhas":0,"linhas_com_processo":0,"novos":0,"atualizados":0,"da_carteira":0}';
        k text; v_partes int := 0;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  loop
    r := advbox_processos_para_cadastro(v_ini, 1000);
    v_partes := v_partes + 1;
    foreach k in array array['linhas','linhas_com_processo','novos','atualizados','da_carteira'] loop
      t := jsonb_set(t, array[k], to_jsonb(coalesce((t->>k)::int, 0) + coalesce((r->>k)::int, 0)));
    end loop;
    exit when (r->>'final')::boolean;
    v_ini := (r->>'proximo')::int;
  end loop;
  return t || jsonb_build_object('total_processos', r->'total_processos', 'partes', v_partes);
end $$;
revoke execute on function public.advbox_processos_para_cadastro() from public, anon;
grant execute on function public.advbox_processos_para_cadastro() to authenticated;

-- permissão que a 0065 da Dara dava e que não está no repositório
revoke execute on function public.wf_fluxos_por_origem(text, text[]) from public, anon;
grant execute on function public.wf_fluxos_por_origem(text, text[]) to authenticated;
