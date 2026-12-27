-- =====================================================================
-- 0081 — Horários antecipados (pedido da controladoria em 27/12/2026)
--   ADVBOX (leitura das tarefas pela API, controladoria_advbox_tarefas):   18:20 -> 16:30 (Brasília) = 19:30 UTC
--   Atlas  (rotina do fim do expediente, controladoria_fim_expediente):   18:30 -> 16:40 (Brasília) = 19:40 UTC
--   Continua só em dias úteis (segunda a sexta). A ordem continua a mesma: o ADVBOX é lido 10 minutos antes,
--   e a rotina do Atlas grava a base com as tarefas dos dois sistemas e roda o double check.
-- Só o horário muda: cron.alter_job não mexe no comando nem em "ligado/desligado" (active) de cada agendamento.
-- Reaplicável. Sem pg_cron (banco local de testes) ou sem o agendamento, só avisa.
-- =====================================================================
begin;

do $$
begin
  perform set_config('controladoria.motivo', 'Horários antecipados pela controladoria em 27/12/2026: ADVBOX 18:20 -> 16:30, Atlas 18:30 -> 16:40', true);
  update public.parametros set valor = '"16:40"',
         descricao = 'Horário (Brasília, dias úteis) da rotina automática do fim do expediente (0042; 16:40 desde a 0081, antes 18:30).'
   where chave = 'fim_expediente_horario' and valor is distinct from '"16:40"'::jsonb;
  update public.parametros set descricao = replace(descricao, 'tarefas 18:20 em dias úteis', 'tarefas 16:30 em dias úteis')
   where chave = 'advbox_agendamentos_ativos' and descricao like '%tarefas 18:20 em dias úteis%';
end $$;

do $$
declare j record; v_id bigint;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice '0081: pg_cron não instalado neste banco; horários não alterados.';
    return;
  end if;
  for j in select * from (values
      ('controladoria_advbox_tarefas',  '30 19 * * 1-5'),    -- 16:30 Brasília
      ('controladoria_fim_expediente',  '40 19 * * 1-5')) as t(nome, quando) loop   -- 16:40 Brasília
    execute 'select jobid from cron.job where jobname = $1' into v_id using j.nome;
    if v_id is null then
      raise notice '0081: agendamento % não existe; nada a mudar.', j.nome;
    else
      execute 'select cron.alter_job($1, schedule := $2)' using v_id, j.quando;
    end if;
  end loop;
end $$;

commit;

-- Conferência (rodar depois):
-- select jobname, schedule, active from cron.job
--  where jobname in ('controladoria_advbox_tarefas', 'controladoria_fim_expediente') order by jobname;
-- esperado: controladoria_advbox_tarefas | 30 19 * * 1-5 ;  controladoria_fim_expediente | 40 19 * * 1-5  (active como antes)
