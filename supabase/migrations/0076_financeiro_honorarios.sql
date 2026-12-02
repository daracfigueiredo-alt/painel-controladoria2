-- 0076 — Menu Financeiro: honorários contratuais por equipe e por membro
-- Acesso: somente diretoria e administrador (pode_ler_tudo()).
-- Fonte inicial: "Levantamento de Honorários Contratuais por Carteira — 12 meses" (02/12/2026).
-- Regra de projeção (a mesma da planilha): entrada + entradas de aditivos + valores extraordinários
-- no mês da formalização; mensalidades (12 × mensalidade vigente, ou o cronograma escalonado) nos
-- 12 meses seguintes, em partes iguais. Projeção contratual, não receita recebida.
-- Membros: cada líder/assistente aparece com o valor da equipe a que está vinculado, SEM divisão entre eles
-- (decisão da controladoria, 02/12/2026: a divisão depende dos custos de cada colaborador, ainda pendentes).

begin;

-- ---------------------------------------------------------------- tabelas
create table if not exists public.fin_importacoes (
  id bigint generated always as identity primary key,
  origem text not null,
  linhas int not null,
  novos int not null,
  atualizados int not null,
  motivo text not null,
  usuario uuid default auth.uid(),
  criado_em timestamptz not null default now()
);

create table if not exists public.fin_contratos (
  id bigint generated always as identity primary key,
  codigo text not null unique,
  cliente text not null,
  carteira_contrato text not null,               -- carteira/equipe que consta no contrato (pode não existir mais)
  equipe_id bigint references public.equipes(id),-- equipe atual que faz jus aos valores
  equipe_origem text check (equipe_origem in ('contrato','atlas','contrato_atlas','manual')),
  equipe_confirmada boolean not null default false,
  atlas_codigo text,                             -- código atual do cliente no Atlas (sugestão)
  entrada numeric(12,2),
  mensalidade numeric(12,2),
  entradas_aditivos numeric(12,2) not null default 0,
  mensalidades_12m numeric(12,2),
  extraordinarios numeric(12,2) not null default 0,
  impacto_aditivos numeric(12,2) not null default 0,
  total_12m numeric(12,2) generated always as (
    case when mensalidades_12m is null then null
         else coalesce(entrada,0) + entradas_aditivos + mensalidades_12m + extraordinarios end) stored,
  data_formalizacao date not null,
  status_contrato text,
  aditivos text,
  base_carteira text,
  fonte text,
  documento text,
  observacoes text,
  pendencias text[] not null default '{}',
  ativo boolean not null default true,
  importacao_id bigint references public.fin_importacoes(id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid
);
create index if not exists fin_contratos_equipe on public.fin_contratos(equipe_id);

alter table public.fin_importacoes enable row level security;
alter table public.fin_contratos enable row level security;
revoke all on public.fin_importacoes, public.fin_contratos from anon, authenticated;
-- Sem políticas: leitura e escrita só pelas funções abaixo (que conferem diretoria/admin).

drop trigger if exists fin_importacoes_sem_apagar on public.fin_importacoes;
create trigger fin_importacoes_sem_apagar before update or delete on public.fin_importacoes
  for each row execute function public.tg_bloqueia_alteracao();
drop trigger if exists fin_contratos_auditoria on public.fin_contratos;
create trigger fin_contratos_auditoria after insert or update or delete on public.fin_contratos
  for each row execute function public.tg_auditar_configuracao();

-- ---------------------------------------------------------------- funções internas
create or replace function public._fin_exigir_acesso()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.pode_ler_tudo() then
    raise exception 'Acesso restrito à diretoria e ao administrador' using errcode = '42501';
  end if;
end $$;

create or replace function public._fin_motivo(p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if length(btrim(coalesce(p_motivo,''))) < 10 then
    raise exception 'Informe o motivo (mínimo de 10 caracteres)';
  end if;
  perform set_config('controladoria.motivo', btrim(p_motivo), true);
end $$;

-- Equipe pelo nome (sem acento/maiúsculas): "Exitos" = "Êxitos".
create or replace function public._fin_equipe_por_nome(p text)
returns bigint language sql stable security definer set search_path = public as $$
  select id from equipes where public._nome_normalizado(nome) = public._nome_normalizado(p) limit 1
$$;

-- Sugestão de equipe atual pelo cadastro do Atlas: acha o cliente no Atlas (mesmo número de código
-- com ao menos uma palavra do nome em comum, ou o mesmo código; senão, pelo nome: duas palavras ou
-- mais e pelo menos metade das palavras do nome) e usa a letra
-- do código do Atlas (parâmetro equipes_por_letra). Empate entre letras diferentes = sem sugestão.
create or replace function public._fin_sugestao_atlas(p_codigo text, p_cliente text)
returns table (atlas_codigo text, equipe_id bigint)
language sql stable security definer set search_path = public as $$
  with tokens as (
    select distinct t from regexp_split_to_table(coalesce(public._nome_cliente_norm(p_cliente),''), '\s+') t
    where length(t) >= 4 and t !~ '^\d+$'
      and t not in ('LTDA','EIRELI','COMERCIO','COMERCIAL','SERVICOS','DISTRIBUIDORA','INDUSTRIA','VAREJISTA',
                    'ATACADISTA','PRODUTOS','ALIMENTOS','EMPREENDIMENTOS','TRANSPORTES','CONSTRUCOES','ENGENHARIA',
                    'CONTRATO','CLIENTE','PRIME','ASSESSORIA','GLOBAL','BANCO','PROCESSO','NOMEADO','ANEXADO',
                    'SILVA','SANTOS','OLIVEIRA','SOUZA','SOUSA','PEREIRA','COSTA','FERREIRA','ALVES','LIMA',
                    'RODRIGUES','GOMES','MARTINS','JUNIOR','FILHO','NETO','MARIA','JOSE','PAULO','CARLOS')
  ), atlas as (
    select coalesce(a.codigo, substring(a.nome_norm from '\m([A-Z]\d{2,4})\M')) cod,
           replace(a.nome_norm, ' ', '') nome_sq
    from atlas_clientes a
  ), cand as (
    select distinct a.cod,
           (regexp_replace(a.cod, '\D', '', 'g'))::int = nullif(regexp_replace(coalesce(p_codigo,''), '\D', '', 'g'), '')::int as mesmo_numero,
           (select count(*) from tokens where position(tokens.t in a.nome_sq) > 0) score
    from atlas a where a.cod ~ '^[A-Z]\d{2,4}$'
  ), ordem as (
    select cod, dense_rank() over (order by mesmo_numero desc, score desc) dr
    from cand
    where (mesmo_numero and (score >= 1 or cod = upper(btrim(p_codigo))))                -- mesmo número: 1 palavra basta (ou o mesmo código)
       or (score >= 2 and score * 2 >= (select count(*) from tokens))                    -- só pelo nome: 2 palavras e ao menos metade delas
  )
  -- o melhor grupo só vale se todos os candidatos empatados apontarem para a mesma letra (mesma equipe)
  select min(cod),
         public._fin_equipe_por_nome((select valor ->> left(min(cod),1) from parametros where chave = 'equipes_por_letra'))
  from ordem where dr = 1
  having count(distinct left(cod,1)) = 1
$$;

-- Membros atuais de cada equipe (líder(es) e assistente(s)), sem divisão de valores.
create or replace function public._fin_membros()
returns table (equipe_id bigint, colaborador_id bigint, nome text, papel text)
language sql stable security definer set search_path = public as $$
  with atuais as (
    select l.equipe_id, p.colaborador_id, 'Líder'::text papel
      from lideres_equipes l join perfis p on p.user_id = l.user_id where p.colaborador_id is not null
    union
    select a.equipe_id, a.colaborador_id, 'Assistente' from equipes_assistentes a
  )
  select a.equipe_id, a.colaborador_id, c.nome_advbox, string_agg(a.papel, ' / ' order by a.papel desc)
    from atuais a join colaboradores c on c.id = a.colaborador_id
   group by 1, 2, 3
$$;

-- Lançamentos mensais projetados de cada contrato.
create or replace function public._fin_lancamentos()
returns table (contrato_id bigint, equipe_id bigint, competencia date, valor numeric)
language sql stable security definer set search_path = public as $$
  select c.id, c.equipe_id, date_trunc('month', c.data_formalizacao)::date,
         coalesce(c.entrada,0) + c.entradas_aditivos + c.extraordinarios
    from fin_contratos c where c.ativo and c.mensalidades_12m is not null
  union all
  select c.id, c.equipe_id, (date_trunc('month', c.data_formalizacao) + make_interval(months => m))::date,
         c.mensalidades_12m / 12
    from fin_contratos c cross join generate_series(1,12) m
   where c.ativo and c.mensalidades_12m is not null
$$;

-- ---------------------------------------------------------------- funções do painel
create or replace function public.fin_contratos_listar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public._fin_exigir_acesso();
  return jsonb_build_object(
    'equipes', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nome', nome) order by nome), '[]') from equipes),
    'contratos', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id, 'codigo', c.codigo, 'cliente', c.cliente, 'carteira_contrato', c.carteira_contrato,
        'equipe_id', c.equipe_id, 'equipe', e.nome, 'equipe_origem', c.equipe_origem,
        'equipe_confirmada', c.equipe_confirmada, 'atlas_codigo', c.atlas_codigo,
        'entrada', c.entrada, 'mensalidade', c.mensalidade, 'entradas_aditivos', c.entradas_aditivos,
        'mensalidades_12m', c.mensalidades_12m, 'extraordinarios', c.extraordinarios, 'total_12m', c.total_12m,
        'data_formalizacao', c.data_formalizacao, 'status_contrato', c.status_contrato, 'aditivos', c.aditivos,
        'observacoes', c.observacoes, 'pendencias', to_jsonb(c.pendencias), 'ativo', c.ativo,
        'carteira_extinta', public._fin_equipe_por_nome(c.carteira_contrato) is null
      ) order by c.data_formalizacao, c.codigo), '[]')
      from fin_contratos c left join equipes e on e.id = c.equipe_id)
  );
end $$;

create or replace function public.fin_definir_equipe(p_ids bigint[], p_equipe_id bigint, p_motivo text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public._fin_exigir_acesso();
  perform public._fin_motivo(p_motivo);
  if coalesce(array_length(p_ids,1),0) = 0 then raise exception 'Selecione ao menos um cliente'; end if;
  if p_equipe_id is not null and not exists (select 1 from equipes where id = p_equipe_id) then
    raise exception 'Equipe inexistente';
  end if;
  update fin_contratos
     set equipe_id = p_equipe_id, equipe_origem = 'manual', equipe_confirmada = p_equipe_id is not null,
         atualizado_em = now(), atualizado_por = auth.uid()
   where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.fin_confirmar_equipes(p_ids bigint[], p_motivo text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public._fin_exigir_acesso();
  perform public._fin_motivo(p_motivo);
  update fin_contratos set equipe_confirmada = true, atualizado_em = now(), atualizado_por = auth.uid()
   where id = any(p_ids) and equipe_id is not null and not equipe_confirmada;
  get diagnostics n = row_count;
  return n;
end $$;

-- Resumo do ano civil: por equipe e por membro, mês a mês, e o total contratado (12 meses de cada contrato).
create or replace function public.fin_resumo(p_ano int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_ini date; v_fim date;
begin
  perform public._fin_exigir_acesso();
  if p_ano is null or p_ano < 2020 or p_ano > 2100 then raise exception 'Ano inválido'; end if;
  v_ini := make_date(p_ano,1,1); v_fim := make_date(p_ano,12,1);
  return (
    with l as (select * from public._fin_lancamentos() where competencia between v_ini and v_fim),
    meses as (select generate_series(v_ini, v_fim, interval '1 month')::date competencia),
    eq as (select id equipe_id, nome from equipes union all select null, 'Sem equipe definida'),
    por_eq as (
      select eq.equipe_id, eq.nome, ms.competencia,
             coalesce((select sum(valor) from l where l.equipe_id is not distinct from eq.equipe_id and l.competencia = ms.competencia), 0) valor
        from eq cross join meses ms),
    eq_json as (
      select p.equipe_id, p.nome,
             jsonb_agg(round(p.valor,2) order by p.competencia) mensal, round(sum(p.valor),2) total
        from por_eq p group by 1,2),
    contratos_eq as (
      select c.equipe_id, count(*) filter (where c.ativo) clientes,
             count(*) filter (where c.ativo and c.equipe_id is not null and not c.equipe_confirmada) a_confirmar,
             count(*) filter (where c.ativo and c.mensalidades_12m is null) calculo_pendente,
             coalesce(sum(c.total_12m) filter (where c.ativo),0) contratado_12m,
             coalesce(sum(c.mensalidade) filter (where c.ativo),0) mensalidade_contratada
        from fin_contratos c group by 1),
    membros as (select * from public._fin_membros())
    select jsonb_build_object(
      'ano', p_ano,
      'meses', (select jsonb_agg(to_char(competencia,'YYYY-MM') order by competencia) from meses),
      'equipes', (select coalesce(jsonb_agg(jsonb_build_object(
            'equipe_id', j.equipe_id, 'nome', j.nome, 'mensal', j.mensal, 'total', j.total,
            'clientes', coalesce(ce.clientes,0), 'a_confirmar', coalesce(ce.a_confirmar,0),
            'calculo_pendente', coalesce(ce.calculo_pendente,0),
            'contratado_12m', coalesce(ce.contratado_12m,0), 'mensalidade_contratada', coalesce(ce.mensalidade_contratada,0),
            'membros', (select count(*) from membros m where m.equipe_id = j.equipe_id))
          order by j.equipe_id is null, j.total desc, j.nome), '[]')
          from eq_json j left join contratos_eq ce on ce.equipe_id is not distinct from j.equipe_id
         where j.equipe_id is not null or coalesce(ce.clientes,0) > 0),
      -- cada membro com o valor da equipe a que está vinculado (sem divisão: custos por colaborador pendentes)
      'membros', (select coalesce(jsonb_agg(jsonb_build_object(
            'colaborador_id', m.colaborador_id, 'nome', m.nome, 'equipe_id', m.equipe_id, 'equipe', j.nome,
            'papel', m.papel, 'mensal', j.mensal, 'total', j.total,
            'contratado_12m', coalesce(ce.contratado_12m,0), 'clientes', coalesce(ce.clientes,0))
          order by m.nome, j.nome), '[]')
          from membros m join eq_json j on j.equipe_id = m.equipe_id
          left join contratos_eq ce on ce.equipe_id = m.equipe_id),
      'divisao_membros', 'pendente',
      'total', jsonb_build_object(
          'mensal', (select jsonb_agg(round(s,2) order by competencia) from
                      (select ms.competencia, coalesce((select sum(valor) from l where l.competencia = ms.competencia),0) s from meses ms) t),
          'total', (select round(coalesce(sum(valor),0),2) from l),
          'contratado_12m', (select coalesce(sum(total_12m),0) from fin_contratos where ativo),
          'clientes', (select count(*) from fin_contratos where ativo),
          'a_confirmar', (select count(*) from fin_contratos where ativo and equipe_id is not null and not equipe_confirmada),
          'sem_equipe', (select count(*) from fin_contratos where ativo and equipe_id is null),
          'calculo_pendente', (select count(*) from fin_contratos where ativo and mensalidades_12m is null)),
      'anos', (select coalesce(jsonb_agg(distinct extract(year from competencia)::int), '[]') from public._fin_lancamentos())
    ));
end $$;

-- Importação (planilha do levantamento). Atualiza valores pelo código; a equipe de quem já foi
-- confirmado não muda. Para quem é novo ou não confirmado: sugere pela carteira do contrato e pelo Atlas.
create or replace function public.fin_importar_contratos(p_linhas jsonb, p_origem text, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_imp bigint; v_novos int := 0; v_atual int := 0; r jsonb; v_id bigint;
        v_eq_contrato bigint; v_sug record; v_eq bigint; v_origem text; v_conf boolean;
begin
  perform public._fin_exigir_acesso();
  perform public._fin_motivo(p_motivo);
  if jsonb_typeof(p_linhas) <> 'array' or jsonb_array_length(p_linhas) = 0 then raise exception 'Nenhuma linha'; end if;
  if jsonb_array_length(p_linhas) > 2000 then raise exception 'No máximo 2.000 linhas por envio'; end if;
  select count(*) filter (where not exists (select 1 from fin_contratos c where c.codigo = btrim(x->>'codigo')))
    into v_novos from jsonb_array_elements(p_linhas) x;
  if (select count(distinct btrim(x->>'codigo')) from jsonb_array_elements(p_linhas) x) <> jsonb_array_length(p_linhas) then
    raise exception 'Há códigos repetidos no envio';
  end if;
  insert into fin_importacoes (origem, linhas, novos, atualizados, motivo)
  values (coalesce(nullif(btrim(p_origem),''),'planilha'), jsonb_array_length(p_linhas), v_novos,
          jsonb_array_length(p_linhas) - v_novos, btrim(p_motivo))
  returning id into v_imp;
  v_novos := 0;

  for r in select * from jsonb_array_elements(p_linhas) loop
    if coalesce(btrim(r->>'codigo'),'') = '' or coalesce(btrim(r->>'cliente'),'') = '' then
      raise exception 'Linha sem código ou cliente: %', r;
    end if;
    v_eq_contrato := public._fin_equipe_por_nome(r->>'carteira');
    select * into v_sug from public._fin_sugestao_atlas(r->>'codigo', r->>'cliente');
    v_eq := coalesce(v_sug.equipe_id, v_eq_contrato);
    v_origem := case when v_sug.equipe_id is not null and v_sug.equipe_id = v_eq_contrato then 'contrato_atlas'
                     when v_sug.equipe_id is not null then 'atlas'
                     when v_eq_contrato is not null then 'contrato' end;
    v_conf := coalesce(v_origem = 'contrato_atlas', false);

    select id into v_id from fin_contratos where codigo = btrim(r->>'codigo');
    if v_id is null then
      insert into fin_contratos (codigo, cliente, carteira_contrato, equipe_id, equipe_origem, equipe_confirmada, atlas_codigo,
        entrada, mensalidade, entradas_aditivos, mensalidades_12m, extraordinarios, impacto_aditivos, data_formalizacao,
        status_contrato, aditivos, base_carteira, fonte, documento, observacoes, pendencias, importacao_id, atualizado_por)
      values (btrim(r->>'codigo'), btrim(r->>'cliente'), coalesce(nullif(btrim(r->>'carteira'),''),'Carteira não identificada'),
        v_eq, v_origem, v_conf, v_sug.atlas_codigo,
        (r->>'entrada')::numeric, (r->>'mensalidade')::numeric, coalesce((r->>'entradas_aditivos')::numeric,0),
        (r->>'mensalidades_12m')::numeric, coalesce((r->>'extraordinarios')::numeric,0), coalesce((r->>'impacto_aditivos')::numeric,0),
        (r->>'data_formalizacao')::date, r->>'status_contrato', r->>'aditivos', r->>'base_carteira', r->>'fonte',
        r->>'documento', r->>'observacoes',
        coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(r->'pendencias','[]')) x), '{}'),
        v_imp, auth.uid());
      v_novos := v_novos + 1;
    else
      update fin_contratos c set
        cliente = btrim(r->>'cliente'),
        carteira_contrato = coalesce(nullif(btrim(r->>'carteira'),''),'Carteira não identificada'),
        entrada = (r->>'entrada')::numeric, mensalidade = (r->>'mensalidade')::numeric,
        entradas_aditivos = coalesce((r->>'entradas_aditivos')::numeric,0), mensalidades_12m = (r->>'mensalidades_12m')::numeric,
        extraordinarios = coalesce((r->>'extraordinarios')::numeric,0), impacto_aditivos = coalesce((r->>'impacto_aditivos')::numeric,0),
        data_formalizacao = (r->>'data_formalizacao')::date, status_contrato = r->>'status_contrato', aditivos = r->>'aditivos',
        base_carteira = r->>'base_carteira', fonte = r->>'fonte', documento = r->>'documento', observacoes = r->>'observacoes',
        pendencias = coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(r->'pendencias','[]')) x), '{}'),
        atlas_codigo = coalesce(v_sug.atlas_codigo, c.atlas_codigo),
        equipe_id = case when c.equipe_confirmada then c.equipe_id else v_eq end,
        equipe_origem = case when c.equipe_confirmada then c.equipe_origem else v_origem end,
        equipe_confirmada = c.equipe_confirmada or v_conf,
        importacao_id = v_imp, ativo = true, atualizado_em = now(), atualizado_por = auth.uid()
      where c.id = v_id;
      v_atual := v_atual + 1;
    end if;
  end loop;

  return jsonb_build_object('importacao_id', v_imp, 'novos', v_novos, 'atualizados', v_atual);
end $$;

revoke all on function public._fin_exigir_acesso(), public._fin_motivo(text), public._fin_equipe_por_nome(text),
  public._fin_sugestao_atlas(text,text), public._fin_membros(), public._fin_lancamentos() from public, anon, authenticated;
revoke all on function public.fin_contratos_listar(), public.fin_definir_equipe(bigint[],bigint,text),
  public.fin_confirmar_equipes(bigint[],text), public.fin_resumo(int), public.fin_importar_contratos(jsonb,text,text) from public, anon;
grant execute on function public.fin_contratos_listar(), public.fin_definir_equipe(bigint[],bigint,text),
  public.fin_confirmar_equipes(bigint[],text), public.fin_resumo(int), public.fin_importar_contratos(jsonb,text,text) to authenticated;

commit;
