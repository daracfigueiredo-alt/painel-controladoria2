-- =====================================================================
-- 0082 — Fotografia da base só vale inteira; uma leitura do ADVBOX por vez (27/12/2026)
--
-- Erro real (27/12/2026, com advbox_tarefas_na_base ligado): a importar_arquivo estourou o tempo limite
-- na parte 2 (blocos de 1.000) e o lote 59 ficou como base atual pela metade (563 Atlas + 437 ADVBOX).
--
-- 1) Tempo. A comparação com a importação anterior (_gerar_eventos_importacao) procura, para cada linha,
--    a última linha da mesma tarefa em lotes anteriores. Não havia índice por tarefa: para tarefa sem
--    histórico (as do ADVBOX que entram na base pela primeira vez) a busca varria todo o histórico.
--    Reproduzido no banco local com 40 fotografias de 6.000 linhas (240.000 linhas): parte 2 = 34 s.
--    Com o índice abaixo: 1,7 s (blocos de 1.000) e 0,6 a 1,3 s (blocos de 500, os das funções agora).
--    A função não muda: o resultado é o mesmo, só mais rápido.
-- 2) Fotografia inteira. As Edge Functions abrem o lote "em montagem" (importacao_lote_abrir), mandam as
--    partes nele e só no fim chamam importacao_lote_fechar, que confere o total de linhas e então o
--    libera. Lote em montagem nunca é a base atual (v_lote_atual). Se uma parte falhar, a base
--    continua sendo a fotografia anterior, inteira. A unificação e o registro de processos, que olham
--    o lote todo, rodam no fechamento (antes rodavam a cada parte, com o lote ainda incompleto).
--    Importação do Excel pelo painel (lote sem "em montagem") não muda.
-- 3) Uma leitura das tarefas do ADVBOX por vez (erro real de 21/12/2026: duas leituras juntas, e o
--    advbox_tarefas_fechar de uma apagou o que a outra tinha gravado). advbox_leitura_tarefas guarda a
--    leitura em andamento (carimbo). advbox_tarefas_gravar/fechar só aceitam o carimbo dela; outra leitura
--    recebe "Outra leitura ... em andamento". A vaga vence sozinha em 15 minutos (função interrompida).
--    O fechamento libera; em erro, a advbox-sync libera (advbox_leitura_liberar).
-- Reaplicável.
-- =====================================================================
begin;

-- ---------------------------------------------------------------- 1) índice por tarefa
create index if not exists linhas_importadas_tarefa_lote_idx
  on public.linhas_importadas (tarefa_id, lote_id desc, id desc) where situacao = 'valida';

-- ---------------------------------------------------------------- 2) lote em montagem
alter table public.lotes_importacao add column if not exists em_montagem boolean not null default false;
alter table public.lotes_importacao add column if not exists fechado_em timestamptz;

-- mesma visão da 0004, sem os lotes em montagem
create or replace view public.v_lote_atual as
select l.id as lote_id, l.data_exportacao,
       max(i.importado_em) as ultima_importacao_em,
       count(i.id) as arquivos,
       sum(i.linhas_validas) as linhas_validas
  from public.lotes_importacao l join public.importacoes i on i.lote_id = l.id and i.status = 'concluida'
 where not l.em_montagem
 group by l.id
 order by l.id desc limit 1;

create or replace function public.importacao_lote_abrir(p_data_exportacao timestamptz, p_descricao text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  insert into lotes_importacao (criado_por, data_exportacao, descricao, em_montagem)
  values (auth.uid(), p_data_exportacao, left(p_descricao, 300), true) returning id into v;
  return v;
end $$;

-- confere que todas as partes entraram e libera o lote (vira a base atual)
create or replace function public.importacao_lote_fechar(p_lote bigint, p_linhas_esperadas int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_lote lotes_importacao; v_linhas bigint; v_partes int; v_ruins int; n_unif int; n_proc int;
begin
  if not is_admin() then raise exception 'Somente a controladoria ou a rotina automática' using errcode = '42501'; end if;
  select * into v_lote from lotes_importacao where id = p_lote for update;
  if not found then raise exception 'Lote % inexistente', p_lote; end if;
  if not v_lote.em_montagem then
    return jsonb_build_object('lote_id', p_lote, 'ja_fechado', true);
  end if;
  select coalesce(sum(total_linhas) filter (where status = 'concluida'), 0), count(*) filter (where status = 'concluida'),
         count(*) filter (where status <> 'concluida')
    into v_linhas, v_partes, v_ruins from importacoes where lote_id = p_lote;
  if v_ruins > 0 or v_linhas <> p_linhas_esperadas then
    raise exception 'Fotografia incompleta (lote %): % de % linhas em % parte(s), % parte(s) com problema. A base atual continua a anterior.',
      p_lote, v_linhas, p_linhas_esperadas, v_partes, v_ruins;
  end if;
  n_unif := _unificar_apos_importacao(p_lote);
  n_proc := _registrar_processos(p_lote);
  update lotes_importacao set em_montagem = false, fechado_em = now() where id = p_lote;
  return jsonb_build_object('lote_id', p_lote, 'linhas', v_linhas, 'partes', v_partes,
    'tarefas_unificadas_pelo_id_advbox', n_unif, 'processos_novos', n_proc);
end $$;

revoke execute on function public.importacao_lote_abrir(timestamptz, text), public.importacao_lote_fechar(bigint, int) from public, anon;
grant execute on function public.importacao_lote_abrir(timestamptz, text), public.importacao_lote_fechar(bigint, int) to authenticated;

-- importar_arquivo: em lote em montagem, a unificação e os processos ficam para o fechamento
do $$
declare d text; a text := 'if v_res->>''status'' = ''concluida'' then';
begin
  d := pg_get_functiondef('public.importar_arquivo(text,text,jsonb,bigint,timestamptz,boolean)'::regprocedure);
  if position('0082: em montagem' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
    raise exception '0082: trecho esperado não encontrado (uma vez) em importar_arquivo';
  end if;
  execute replace(d, a, '-- 0082: em montagem (unificação e processos no fechamento)' || chr(10) ||
    '  if v_res->>''status'' = ''concluida'' and not coalesce((select em_montagem from lotes_importacao where id = (v_res->>''lote_id'')::bigint), false) then');
end $$;

-- ---------------------------------------------------------------- 3) uma leitura do ADVBOX por vez
create table if not exists public.advbox_leitura_tarefas (
  id       smallint primary key default 1 check (id = 1),
  carimbo  timestamptz not null,
  desde    timestamptz not null default now()
);
alter table public.advbox_leitura_tarefas enable row level security;
revoke all on public.advbox_leitura_tarefas from anon, authenticated;
grant select on public.advbox_leitura_tarefas to authenticated;
drop policy if exists advbox_leitura_tarefas_admin on public.advbox_leitura_tarefas;
create policy advbox_leitura_tarefas_admin on public.advbox_leitura_tarefas for select to authenticated using (public.is_admin());

-- toma (ou renova) a vaga para o carimbo; recusa se outra leitura a tem há menos de 15 minutos
create or replace function public._advbox_leitura_tomar(p_carimbo timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare v advbox_leitura_tarefas;
begin
  insert into advbox_leitura_tarefas as x (id, carimbo, desde) values (1, p_carimbo, now())
  on conflict (id) do update set carimbo = excluded.carimbo, desde = now()
   where x.carimbo = excluded.carimbo or x.desde < now() - interval '15 minutes';
  if not found then
    select * into v from advbox_leitura_tarefas where id = 1;
    raise exception 'Outra leitura das tarefas do ADVBOX está em andamento (começou às %). Espere ela terminar e tente de novo; nada foi gravado por esta.',
      to_char(v.carimbo at time zone 'America/Sao_Paulo', 'HH24:MI') using errcode = '55P03';
  end if;
end $$;
revoke execute on function public._advbox_leitura_tomar(timestamptz) from public, anon, authenticated;

create or replace function public.advbox_leitura_iniciar(p_carimbo timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  perform _advbox_leitura_tomar(p_carimbo);
  return jsonb_build_object('ok', true, 'carimbo', p_carimbo);
end $$;

create or replace function public.advbox_leitura_liberar(p_carimbo timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_admin() then raise exception 'Somente a controladoria' using errcode = '42501'; end if;
  delete from advbox_leitura_tarefas where carimbo = p_carimbo;
  get diagnostics n = row_count;
  return jsonb_build_object('liberada', n > 0);
end $$;
revoke execute on function public.advbox_leitura_iniciar(timestamptz), public.advbox_leitura_liberar(timestamptz) from public, anon;
grant execute on function public.advbox_leitura_iniciar(timestamptz), public.advbox_leitura_liberar(timestamptz) to authenticated;

-- gravar e fechar só para a leitura que tem a vaga (a advbox-sync antiga, sem advbox_leitura_iniciar, também fica protegida)
do $$
declare d text; f text; a text := 'if not is_admin() then raise exception ''Somente a controladoria'' using errcode = ''42501''; end if;';
begin
  foreach f in array array['public.advbox_tarefas_gravar(timestamptz,jsonb)', 'public.advbox_tarefas_fechar(timestamptz)'] loop
    d := pg_get_functiondef(f::regprocedure);
    continue when position('0082: uma leitura' in d) > 0;
    if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then
      raise exception '0082: trecho esperado não encontrado (uma vez) em %', f;
    end if;
    d := replace(d, a, a || chr(10) || '  -- 0082: uma leitura por vez' || chr(10) || '  perform _advbox_leitura_tomar(p_carimbo);');
    if f like '%fechar%' then
      if position('get diagnostics v_rem = row_count;' in d) = 0 then raise exception '0082: trecho esperado não encontrado em %', f; end if;
      d := replace(d, 'get diagnostics v_rem = row_count;',
                   'get diagnostics v_rem = row_count;' || chr(10) || '  delete from advbox_leitura_tarefas where carimbo = p_carimbo;   -- 0082: libera a vaga');
    end if;
    execute d;
  end loop;
end $$;

commit;
