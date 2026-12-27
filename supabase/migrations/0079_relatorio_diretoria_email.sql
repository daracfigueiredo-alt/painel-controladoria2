-- 0079 — Rascunho diário do e-mail da Visão geral para a diretoria (pedido da controladoria em 27/12/2026)
--
-- Os 4 relatórios da Visão geral (0078) vão por e-mail à diretoria de segunda a sexta. O sistema NÃO envia:
-- um script do Google (integracoes/apps_script/relatorio_diretoria.gs), na conta mayra.gomes.oecadv@gmail.com,
-- pede o conteúdo à Edge Function relatorio-diretoria e cria um RASCUNHO no Gmail; a controladoria confere e envia.
--
--   * relatorio_diretoria_dados(dia, anterior): destinatários, se é dia de rascunho e os dados de visao_geral_relatorio.
--     Só a chave de serviço (a Edge Function) e a controladoria. Dia de rascunho = segunda a sexta, fora dos feriados
--     NACIONAIS do calendário. O recesso forense não conta: o escritório trabalha nele (e_dia_util dos prazos o trata
--     como não útil, por isso não é usada aqui).
--   * Parâmetros (alteráveis em Configurações, com motivo): destinatários, cópia, ligado/desligado, modo (um e-mail
--     com os 4 relatórios ou um e-mail por relatório), quantas tarefas listar no corpo e se pula feriado.
--     Destinatários começam com as 3 pessoas da diretoria de acessos_previstos (0061) e ficam PROVISÓRIOS até a
--     controladoria confirmar.
--   * Log de integração ganha a origem 'relatorio_diretoria'.
begin;

alter table public.log_integracao drop constraint if exists log_integracao_origem_check;
alter table public.log_integracao add constraint log_integracao_origem_check check (origem in
  ('advbox_extensao','webjur_portal','webjur_gmail','webjur_email','importacao_excel','sistema','atlas_api','advbox_api','chatguru',
   'relatorio_diretoria'));

insert into public.parametros (chave, valor, confirmado, descricao)
select 'relatorio_diretoria_destinatarios',
       coalesce((select jsonb_agg(email order by nome) from public.acessos_previstos where papel = 'diretoria'), '[]'::jsonb), false,
       'E-mails que recebem o rascunho diário dos 4 relatórios da Visão geral (campo "Para"). Começa com a diretoria cadastrada em 24/11/2026.'
on conflict (chave) do nothing;
insert into public.parametros (chave, valor, confirmado, descricao) values
 ('relatorio_diretoria_copia', '[]', true,
  'E-mails em cópia (Cc) no rascunho diário da diretoria. Vazio = sem cópia.'),
 ('relatorio_diretoria_ativo', 'true', true,
  'Liga ou desliga o rascunho diário dos relatórios para a diretoria (o script do Gmail consulta antes de rascunhar).'),
 ('relatorio_diretoria_modo', '"unico"', false,
  'Como os relatórios vão à diretoria: "unico" = um e-mail com os 4 relatórios e as 4 planilhas; "separados" = um e-mail por relatório.'),
 ('relatorio_diretoria_max_linhas', '50', true,
  'Quantas tarefas cada relatório lista no corpo do e-mail (as demais vão só na planilha anexa). Os resumos por equipe e por colaborador vão sempre completos.'),
 ('relatorio_diretoria_pular_feriados', 'true', true,
  'Não rascunha em feriado nacional do calendário (sábado e domingo nunca). O recesso forense não conta.')
on conflict (chave) do nothing;

create or replace function public._rd_dia_de_envio(p_dia date) returns boolean
language sql stable security definer set search_path = public as $$
  select extract(isodow from p_dia) < 6
     and not (coalesce((select valor = 'true'::jsonb from parametros where chave = 'relatorio_diretoria_pular_feriados'), true)
              and exists (select 1 from calendario_dias_nao_uteis c
                           where c.data = p_dia and c.tipo = 'feriado' and c.abrangencia = 'nacional'))
$$;

create or replace function public._rd_emails(p_chave text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(distinct lower(btrim(e))), '[]'::jsonb)
    from parametros p, jsonb_array_elements_text(case when jsonb_typeof(p.valor) = 'array' then p.valor else '[]' end) e
   where p.chave = p_chave and btrim(e) ~* '^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$'
$$;

create or replace function public.relatorio_diretoria_dados(p_dia date default null, p_anterior boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_dia date := coalesce(p_dia, hoje_brasilia());
  v_ativo boolean := coalesce((select valor = 'true'::jsonb from parametros where chave = 'relatorio_diretoria_ativo'), false);
  v_para jsonb := _rd_emails('relatorio_diretoria_destinatarios');
  v_envio boolean; v_motivo text;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  if v_dia > hoje_brasilia() or v_dia < date '2020-01-01' then raise exception 'Dia inválido'; end if;
  if p_anterior then   -- dia de envio anterior (para quem rascunha de manhã o dia de ontem)
    v_dia := v_dia - 1;
    while not _rd_dia_de_envio(v_dia) and v_dia > date '2020-01-01' loop v_dia := v_dia - 1; end loop;
  end if;
  v_envio := _rd_dia_de_envio(v_dia);
  v_motivo := case when not v_ativo then 'Rascunho diário desligado (parâmetro relatorio_diretoria_ativo).'
                   when jsonb_array_length(v_para) = 0 then 'Nenhum destinatário válido em relatorio_diretoria_destinatarios.'
                   when extract(isodow from v_dia) >= 6 then 'Sábado ou domingo: sem rascunho.'
                   when not v_envio then 'Feriado nacional: sem rascunho.' end;
  return jsonb_build_object(
    'dia', v_dia, 'rascunhar', v_motivo is null, 'motivo', v_motivo, 'ativo', v_ativo,
    'para', v_para, 'copia', _rd_emails('relatorio_diretoria_copia'),
    'modo', coalesce((select valor #>> '{}' from parametros where chave = 'relatorio_diretoria_modo'), 'unico'),
    'max_linhas', greatest(0, least(500, coalesce((select (valor #>> '{}')::int from parametros where chave = 'relatorio_diretoria_max_linhas'), 50))),
    'relatorio', visao_geral_relatorio(v_dia));
end $$;

revoke execute on function public._rd_dia_de_envio(date), public._rd_emails(text) from public, anon, authenticated;
revoke execute on function public.relatorio_diretoria_dados(date, boolean) from public, anon;
grant execute on function public.relatorio_diretoria_dados(date, boolean) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.relatorio_diretoria_dados(date, boolean) to service_role;   -- a Edge Function
  end if;
end $$;

commit;
