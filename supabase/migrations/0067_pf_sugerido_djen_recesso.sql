-- 0067 — PF sugerido em qualquer fluxo, data de publicação do DJEN e suspensão do art. 220 do CPC (27/11/2026)
-- Pedidos da controladoria (27/11/2026, 22h21):
-- 1) "Sugerir PF" em todos os fluxos, contando os dias informados na triagem (o mestre não tem prazo padrão);
-- 2) DJEN: a triagem trazia a data de DISPONIBILIZAÇÃO como "publicação ou ciência". Publicação = 1º dia útil
--    seguinte à disponibilização (Lei 11.419/2006, art. 4º, §§ 3º e 4º; Res. CNJ 455/2022); o prazo corre do dia útil seguinte.
-- 3) O calendário dos tribunais acabava em 31/12/2026; o recesso de janeiro/2027 não existia (15 dias úteis a partir
--    de 27/11/2026 no TJSP davam 05/01/2027). Suspensão nacional dos prazos de 20/12 a 20/01 (CPC, art. 220).

-- 1) wf_sugerir_pf com dias informados (p_dias); sem p_dias, usa o prazo do modelo (comportamento anterior)
drop function if exists public.wf_sugerir_pf(text, date, boolean, text);
create function public.wf_sugerir_pf(p_modelo text, p_data_intimacao date, p_dobro boolean, p_cnj text, p_dias integer default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare m wf_modelos; v_pf date; v_base int; v_trib text := tribunal_do_cnj(p_cnj);
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  select * into m from wf_modelos where codigo = p_modelo;
  if m.id is null then raise exception 'Modelo % inexistente', p_modelo; end if;
  if p_dias is not null and (p_dias < 1 or p_dias > 365) then raise exception 'Prazo legal deve ter de 1 a 365 dias'; end if;
  v_base := coalesce(p_dias, m.prazo_legal_dias);
  if v_base is null then return jsonb_build_object('pf', null, 'mensagem', 'Informe o prazo legal (dias) para sugerir o PF.'); end if;
  if p_data_intimacao is null then raise exception 'Informe a data da publicação ou ciência'; end if;
  v_pf := _wf_pf_sugerido(p_data_intimacao, v_base, p_dobro, p_cnj);
  return jsonb_build_object('pf', v_pf, 'dias_base', v_base, 'dias', v_base * case when coalesce(p_dobro, false) then 2 else 1 end,
    'tribunal', v_trib, 'inicio_contagem', somar_dias_uteis(p_data_intimacao, 1, v_trib),
    'd4', calcular_d4(v_pf, v_trib),
    'aviso', 'Sugestão pela regra geral do CPC (dias úteis; feriados, recesso e suspensões do calendário do tribunal). '
          || case when v_trib is null then 'Tribunal não identificado pelo número: só os feriados nacionais entraram na conta. ' else '' end
          || 'Confira rito, forma de intimação, prazo em dobro e regras do tribunal antes de confirmar.');
end $$;
revoke all on function public.wf_sugerir_pf(text, date, boolean, text, integer) from public, anon;
grant execute on function public.wf_sugerir_pf(text, date, boolean, text, integer) to authenticated;

-- 2) wf_triagem_dados: publicação do DJEN = 1º dia útil após a disponibilização (+ devolve a disponibilização)
do $$
declare d text := pg_get_functiondef('public.wf_triagem_dados(text,text)'::regprocedure);
begin
  if position('0067: publicação DJEN' in d) > 0 then return; end if;
  if position('''data_ciencia'', c.data_disponibilizacao' in d) = 0
     or position('''data_ciencia'', coalesce(p.data_publicacao, p.data_disponibilizacao)' in d) = 0
     or position('''data_ciencia'', coalesce(a.publication_date, a.available_date)' in d) = 0 then
    raise exception '0067: âncora não encontrada em wf_triagem_dados';
  end if;
  d := replace(d, '''data_ciencia'', c.data_disponibilizacao',
    '''data_ciencia'', somar_dias_uteis(c.data_disponibilizacao, 1, tribunal_do_cnj(c.cnj)) /* 0067: publicação DJEN */, ''data_disponibilizacao'', c.data_disponibilizacao');
  d := replace(d, '''data_ciencia'', coalesce(p.data_publicacao, p.data_disponibilizacao)',
    '''data_ciencia'', coalesce(p.data_publicacao, somar_dias_uteis(p.data_disponibilizacao, 1, tribunal_do_cnj(p.cnj))), ''data_disponibilizacao'', p.data_disponibilizacao');
  d := replace(d, '''data_ciencia'', coalesce(a.publication_date, a.available_date)',
    '''data_ciencia'', coalesce(a.publication_date, somar_dias_uteis(a.available_date, 1, tribunal_do_cnj(coalesce(a.cnj, a.process_number)))), ''data_disponibilizacao'', a.available_date');
  execute d;
end $$;

-- 3) CPC, art. 220: suspensão nacional dos prazos de 20/12 a 20/01 (dias úteis; os que já estão como nacional ficam)
insert into public.calendario_dias_nao_uteis (data, abrangencia, tribunal_cnj, foro_cnj, tipo, descricao, fundamento)
select d::date, 'nacional', null, null, 'suspensao', 'Suspensão dos prazos processuais (20/12 a 20/01)', 'CPC, art. 220'
  from (select generate_series('2026-12-20'::date, '2027-01-20'::date, interval '1 day') d
        union all select generate_series('2027-12-20'::date, '2028-01-20'::date, interval '1 day')) s
 where extract(isodow from d) < 6
   and not exists (select 1 from public.calendario_dias_nao_uteis c where c.data = s.d::date and c.abrangencia = 'nacional');
