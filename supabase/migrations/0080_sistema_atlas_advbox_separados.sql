-- 0080 — Atlas e ADVBOX separados em todas as telas do painel (pedido da controladoria em 27/12/2026)
--
-- "As informações do ADVBOX devem ser separadas do Atlas; não podem aparecer no mesmo relatório; deve existir um campo
--  que selecione qual sistema deve ser apresentado na tela."
--
-- Como funciona:
--   * O painel manda, em cada pedido, o cabeçalho HTTP x-sistema = atlas | advbox (campo "Sistema" das telas; o grupo
--     Atlas Gestor e o Painel da diretoria mandam sempre atlas). O PostgREST entrega os cabeçalhos em request.headers.
--   * sistema_painel() lê esse cabeçalho (ou controladoria.sistema, usado pela rotina do e-mail da diretoria).
--     SEM cabeçalho (extensão, rotinas agendadas, double check, Edge Functions) = sem filtro, exatamente como antes.
--   * Origem de cada registro: linha da base com _atlas_id = Atlas (a sincronização grava); tarefa com atlas_id = Atlas;
--     o resto (exportação do Excel, linha da API do ADVBOX, retrato advbox_tarefas_cache) = ADVBOX.
--   * Filtram: v_tarefas_atuais (e tudo o que sai dela: alertas, prazos em risco, tratativa, indicadores, pauta,
--     relatório gerencial), v_reagendamentos, v_travas, v_tarefas_sem_linha_atual, os eventos de indicadores_registros
--     e a Visão geral (_vg_tarefas).
--   * O e-mail da diretoria (0079) passa a trazer os relatórios de cada sistema separados (um rascunho por sistema).
-- O cabeçalho só restringe o que a pessoa já podia ver; não amplia acesso nenhum.
begin;

-- ---------------------------------------------------------------- sistema escolhido
create or replace function public.sistema_painel() returns text
language sql stable set search_path = public as $$
  select case lower(coalesce(nullif(current_setting('controladoria.sistema', true), ''),
                             (nullif(current_setting('request.headers', true), '')::json ->> 'x-sistema'), ''))
           when 'atlas' then 'atlas' when 'advbox' then 'advbox' end
$$;
-- registro pertence ao sistema escolhido? (sem escolha = sim)
create or replace function public.sistema_ok(p_e_atlas boolean) returns boolean
language sql stable set search_path = public as $$
  select public.sistema_painel() is null or coalesce(p_e_atlas, false) = (public.sistema_painel() = 'atlas')
$$;
-- origem de um evento: tarefa do Atlas (atlas_id) ou linha sincronizada do Atlas. Só diz "é do Atlas ou não", e só a
-- quem tem perfil (sem perfil: falso), como tratativas_visiveis. Definer de propósito: com a RLS de quem chama, um evento
-- visível numa tarefa que passou para outra pessoa seria classificado errado.
create or replace function public.tarefa_e_atlas(p_tarefa bigint, p_linha bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select case when public.meu_papel() is null then false else
    coalesce((select t.atlas_id is not null from tarefas t where t.id = p_tarefa),
             (select l.dados_brutos ? '_atlas_id' from linhas_importadas l where l.id = p_linha), false) end
$$;
revoke execute on function public.sistema_painel(), public.sistema_ok(boolean), public.tarefa_e_atlas(bigint, bigint) from public, anon;
grant execute on function public.sistema_painel(), public.sistema_ok(boolean), public.tarefa_e_atlas(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------- visões (texto das versões em uso + o filtro)
-- v_tarefas_atuais: igual à 0031, mais a condição do sistema em base0
create or replace view public.v_tarefas_atuais with (security_invoker = true) as
with base0 as (
  select l.*, public.hoje_brasilia() as hoje, public.foro_do_cnj(l.processo_cnj) as foro,
         public.normalizar_cnj(l.processo_cnj) as cnj_norm          -- 0031: calculado uma vez por linha
    from public.linhas_importadas l
   where l.situacao = 'valida' and l.lote_id = (select lote_id from public.v_lote_atual)
     and public.sistema_ok(l.dados_brutos ? '_atlas_id')          -- 0080: sistema escolhido no painel
),
-- foro só muda o cálculo quando o calendário tem dia não útil cadastrado para ele
foros_cal as (select distinct tribunal_cnj, foro_cnj from public.calendario_dias_nao_uteis where abrangencia = 'foro'),
base as (
  select b.*, fc.foro_cnj as fe, coalesce(b.tribunal_cnj, '') as tk, coalesce(fc.foro_cnj, '') as fk
    from base0 b left join foros_cal fc on fc.tribunal_cnj = b.tribunal_cnj and fc.foro_cnj = b.foro
),
enc as (select e.tarefa_id, e.linha_id, e.ocorrido_em from public.eventos e where e.tipo = 'encaminhamento'),
enc_t as (select tarefa_id, min(ocorrido_em) m from enc where tarefa_id is not null group by tarefa_id),
enc_l as (select linha_id, min(ocorrido_em) m from enc where linha_id is not null group by linha_id),
tr as (select * from public.tratativas_visiveis()),
procs as materialized (select id, cnj from public.processos),   -- 0031: junção por coluna, sem função;

-- cada combinação (data, tribunal, foro) é calculada uma única vez
k_pf as (select distinct pf_judicial_anotado as p, tribunal_cnj as t, fe, tk, fk from base where pf_judicial_anotado is not null),
m_pf as (select k.*, public.calcular_d4(p, t, fe) as d4, public.calcular_d7_conferencia(p, t, fe) as d7 from k_pf k),
calc as (
  select b.*, m.d4 as d4_r, m.d7 as d7_r, coalesce(b.d4_anotado, m.d4) as d4_f
    from base b left join m_pf m on m.p = b.pf_judicial_anotado and m.tk = b.tk and m.fk = b.fk
),
k_du as (select distinct x, t, fe, tk, fk from (
           select d4_f as x, tribunal_cnj as t, fe, tk, fk from calc
           union select pf_judicial_anotado, tribunal_cnj, fe, tk, fk from calc
           union select pf_tarefa, tribunal_cnj, fe, tk, fk from calc) u where x is not null),
m_du as (select k.*, public.dias_uteis_entre(public.hoje_brasilia(), x, t, fe) as du from k_du k)
select b.id as linha_id, b.tarefa_id, b.metodo_vinculo, b.importacao_id, b.lote_id, b.numero_linha,
       b.prioridade, b.compromisso, b.processo_cnj, b.tribunal_cnj, b.partes, b.tipo_acao, b.local,
       b.responsavel_id, cr.nome_advbox as responsavel, cm.nome_advbox as remetente,
       b.observacoes,
       b.data_agenda                                   as d7_data_agenda,
       b.d7_r                                          as d7_conferencia,
       b.d4_anotado,
       b.d4_r                                          as d4_regra,
       b.d4_f                                          as d4,
       case when b.d4_anotado is not null then 'anotado_na_tarefa'
            when b.pf_judicial_anotado is not null then 'calculado_regra'
            else 'indisponivel' end                    as d4_origem,
       b.pf_judicial_anotado                           as pf_judicial,
       case when b.pf_judicial_anotado is not null then 'anotado_na_tarefa'
            else 'nao_confirmado' end                  as pf_judicial_status,
       b.pf_tarefa,
       b.prazo_dias_anotado,
       b.data_conclusao,
       case when b.data_conclusao is not null then 'concluida' else 'pendente' end as situacao,
       b.hoje,
       du4.du                                          as du_ate_d4,
       dup.du                                          as du_ate_pf_judicial,
       dut.du                                          as du_ate_pf_tarefa,
       tr.inicio_em                                    as inicio_tratativa_em,
       tr.abertura_em                                  as abertura_em,
       least(et.m, el.m)                               as primeira_atribuicao_observada_em,
       (select ultima_importacao_em from public.v_lote_atual) as dados_atualizados_em,
       tr.tarefa_principal                             as tarefa_principal_id,
       tr.advbox_id,
       tr.inicio_por,
       b.foro                                          as foro_cnj,
       pr.id                                           as processo_id,
       cr.equipe_id
  from calc b
  left join public.colaboradores cr on cr.id = b.responsavel_id
  left join public.colaboradores cm on cm.id = b.remetente_id
  left join tr on tr.tarefa_id = b.tarefa_id
  left join enc_t et on et.tarefa_id = b.tarefa_id
  left join enc_l el on el.linha_id = b.id
  left join procs pr on pr.cnj = b.cnj_norm
  left join m_du du4 on du4.x = b.d4_f and du4.tk = b.tk and du4.fk = b.fk
  left join m_du dup on dup.x = b.pf_judicial_anotado and dup.tk = b.tk and dup.fk = b.fk
  left join m_du dut on dut.x = b.pf_tarefa and dut.tk = b.tk and dut.fk = b.fk;

create or replace view public.v_reagendamentos with (security_invoker = true) as
select e.id as evento_id, e.tipo,
       case e.tipo when 'pedido_reagendamento' then 'solicitacao'
                   when 'anotacao_realocacao' then 'anotacao_de_realocacao'
                   when 'tentativa_realocacao' then 'tentativa_pela_extensao'
                   when 'tentativa_alteracao_pf' then 'tentativa_pela_extensao'
                   else 'efetivacao' end as natureza,
       e.classificacao, e.origem, e.ocorrido_em, e.precisao_ocorrido, e.observado_em,
       coalesce(e.ocorrido_em, e.observado_em) as data_referencia,
       coalesce(c.nome_advbox, e.colaborador_txt) as autor,
       e.justificativa, coalesce(e.evidencia->>'texto', e.justificativa) as texto_original,
       e.valor_anterior, e.valor_novo, e.estado_trava,
       (e.origem = 'comparacao_importacoes' and e.justificativa is null
         and e.tipo in ('alteracao_data_agenda','alteracao_pf_tarefa','alteracao_responsavel')) as sem_justificativa,
       (e.tipo = 'alteracao_pf_tarefa'
         or (e.tipo = 'alteracao_data_agenda' and l.pf_tarefa is not null and (e.valor_novo#>>'{}')::date > l.pf_tarefa)) as impacto_no_prazo,
       -- solicitação seguida de alteração efetiva da data na mesma tarefa
       case when e.tipo = 'pedido_reagendamento' then exists (
              select 1 from public.eventos x join public.tarefas tx on tx.id = x.tarefa_id join public.tarefas te on te.id = e.tarefa_id
               where x.tipo = 'alteracao_data_agenda' and coalesce(tx.unificada_em, tx.id) = coalesce(te.unificada_em, te.id)
                 and x.observado_em >= e.observado_em) end as efetivada_depois,
       e.tarefa_id, e.linha_id, l.compromisso, l.processo_cnj, l.responsavel_id, r.nome_advbox as responsavel, r.equipe_id
  from public.eventos e
  left join public.linhas_importadas l on l.id = e.linha_id
  left join public.colaboradores r on r.id = l.responsavel_id
  left join public.colaboradores c on c.id = e.colaborador_id
 where e.tipo in ('pedido_reagendamento','anotacao_realocacao','alteracao_data_agenda','alteracao_pf_tarefa',
                  'alteracao_responsavel','tentativa_realocacao','tentativa_alteracao_pf')
   and (public.sistema_painel() is null or public.tarefa_e_atlas(e.tarefa_id, e.linha_id) = (public.sistema_painel() = 'atlas'));   -- 0080

create or replace view public.v_travas with (security_invoker = true) as
select e.id, e.tipo, e.estado_trava, e.ocorrido_em, e.colaborador_id, c.nome_advbox as colaborador,
       e.tarefa_id, e.evidencia->>'advbox_id' as advbox_id, e.justificativa,
       e.evidencia->>'motivo' as motivo, e.evidencia->>'modo' as modo, e.origem
  from public.eventos e left join public.colaboradores c on c.id = e.colaborador_id
 where e.estado_trava is not null
   and (public.sistema_painel() is null or public.tarefa_e_atlas(e.tarefa_id, null) = (public.sistema_painel() = 'atlas'));   -- 0080

create or replace view public.v_tarefas_sem_linha_atual with (security_invoker = true) as
select t.id as tarefa_id, t.advbox_id, t.vinculo_excel, t.criada_em_advbox, t.ultimo_snapshot_em,
       t.ultimo_snapshot->>'titulo' as titulo_tela, t.ultimo_snapshot->>'data_evento' as data_evento_tela,
       (select min(e.ocorrido_em) from public.eventos e where e.tarefa_id = t.id and e.tipo = 'inicio_tratativa') as inicio_tratativa_em
  from public.tarefas t
 where t.advbox_id is not null and t.unificada_em is null and public.is_admin()
   and public.sistema_ok(t.atlas_id is not null)   -- 0080
   and (select lote_id from public.v_lote_atual) is not null
   and not exists (select 1 from public.linhas_importadas l join public.tarefas m on m.id = l.tarefa_id
                    where l.lote_id = (select lote_id from public.v_lote_atual) and l.situacao = 'valida'
                      and coalesce(m.unificada_em, m.id) = t.id);

grant select on public.v_tarefas_atuais to authenticated;
revoke all on public.v_tarefas_atuais from anon;

-- ---------------------------------------------------------------- indicadores_registros: eventos do sistema escolhido
do $m$
declare d text; a text := 'from eventos e left join linhas_importadas l on l.id = e.linha_id)';
begin
  d := pg_get_functiondef('public.indicadores_registros(date, date, bigint, bigint, text)'::regprocedure);
  if position('0080: sistema' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
    raise exception '0080: trecho esperado não encontrado (uma vez) em indicadores_registros';
  end if;
  execute replace(d, a, 'from eventos e left join linhas_importadas l on l.id = e.linha_id   -- 0080: sistema' || chr(10) ||
    '          where public.sistema_painel() is null or public.tarefa_e_atlas(e.tarefa_id, e.linha_id) = (public.sistema_painel() = ''atlas''))');
end $m$;

-- ---------------------------------------------------------------- Visão geral (0078): só o sistema escolhido
do $m$
declare d text; a text := '   where vis.tudo or t.responsavel_id = any(vis.meus)';
begin
  d := pg_get_functiondef('public._vg_tarefas()'::regprocedure);
  if position('0080: sistema' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
    raise exception '0080: trecho esperado não encontrado (uma vez) em _vg_tarefas';
  end if;
  execute replace(d, a, '   -- 0080: sistema' || chr(10) || '   where (vis.tudo or t.responsavel_id = any(vis.meus)) and public.sistema_ok(t.origem = ''Atlas'')');
end $m$;

-- ---------------------------------------------------------------- e-mail da diretoria (0079): um relatório por sistema
create or replace function public.relatorio_diretoria_dados(p_dia date default null, p_anterior boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_dia date := coalesce(p_dia, hoje_brasilia());
  v_ativo boolean := coalesce((select valor = 'true'::jsonb from parametros where chave = 'relatorio_diretoria_ativo'), false);
  v_para jsonb := _rd_emails('relatorio_diretoria_destinatarios');
  v_envio boolean; v_motivo text; v_atlas jsonb; v_advbox jsonb;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  if v_dia > hoje_brasilia() or v_dia < date '2020-01-01' then raise exception 'Dia inválido'; end if;
  if p_anterior then
    v_dia := v_dia - 1;
    while not _rd_dia_de_envio(v_dia) and v_dia > date '2020-01-01' loop v_dia := v_dia - 1; end loop;
  end if;
  v_envio := _rd_dia_de_envio(v_dia);
  v_motivo := case when not v_ativo then 'Rascunho diário desligado (parâmetro relatorio_diretoria_ativo).'
                   when jsonb_array_length(v_para) = 0 then 'Nenhum destinatário válido em relatorio_diretoria_destinatarios.'
                   when extract(isodow from v_dia) >= 6 then 'Sábado ou domingo: sem rascunho.'
                   when not v_envio then 'Feriado nacional: sem rascunho.' end;
  -- 0080: Atlas e ADVBOX nunca no mesmo relatório
  perform set_config('controladoria.sistema', 'atlas', true);  v_atlas := visao_geral_relatorio(v_dia);
  perform set_config('controladoria.sistema', 'advbox', true); v_advbox := visao_geral_relatorio(v_dia);
  perform set_config('controladoria.sistema', '', true);
  return jsonb_build_object(
    'dia', v_dia, 'rascunhar', v_motivo is null, 'motivo', v_motivo, 'ativo', v_ativo,
    'para', v_para, 'copia', _rd_emails('relatorio_diretoria_copia'),
    'modo', coalesce((select valor #>> '{}' from parametros where chave = 'relatorio_diretoria_modo'), 'unico'),
    'max_linhas', greatest(0, least(500, coalesce((select (valor #>> '{}')::int from parametros where chave = 'relatorio_diretoria_max_linhas'), 50))),
    'relatorios', jsonb_build_array(jsonb_build_object('sistema', 'Atlas Gestor', 'relatorio', v_atlas),
                                    jsonb_build_object('sistema', 'ADVBOX', 'relatorio', v_advbox)));
end $$;
revoke execute on function public.relatorio_diretoria_dados(date, boolean) from public, anon;
grant execute on function public.relatorio_diretoria_dados(date, boolean) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.relatorio_diretoria_dados(date, boolean) to service_role;
  end if;
end $$;

commit;
