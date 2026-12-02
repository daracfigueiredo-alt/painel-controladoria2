-- 0075 (02/12/2026) — Audiências: captura de designações que o robô perdia e busca da tela.
-- Achados na varredura de 02/12/2026 (intimações de 03/10 a 02/12/2026):
--  1) Ato ordinatório sem verbo ("Audiência de conciliação no dia 11/02/2027, às 15:00 horas") era descartado,
--     porque a 0053 exige um verbo de designação na mesma frase. Caso real: 1084646-06.2026.8.13.0024 (Webjur, 18/11).
--     Agora vale sem verbo quando a frase começa pela audiência e traz data FUTURA (sem data, continua descartada).
--  2) Verbos que faltavam: "inclua-se em pauta" (0800346-13.2026.8.19.0062), "agende-se" (1121688-89.2026.8.13.0024)
--     e "paute" (0001030-34.2026.8.16.0068).
--  3) Busca da tela Audiências: ignorava acentos ("audiencia" achava 4 de 11), não achava o processo digitado só com
--     algarismos e não procurava pelo cliente nem pela vara.
-- Releitura: as intimações dos últimos 60 dias com a palavra "audiência" que tinham sido descartadas são lidas de novo
-- (só some a marca de "lida sem audiência" em audiencia_fontes; audiências e histórico não são apagados).

create or replace function public._audiencia_extrair(p_texto text, p_ref date default null)
returns jsonb language plpgsql immutable set search_path = public as $$
declare
  o text := regexp_replace(regexp_replace(coalesce(p_texto, ''), '<[^>]+>', ' ', 'g'), '\s+', ' ', 'g');
  t text := _texto_norm(p_texto);
  meses constant text[] := array['JANEIRO','FEVEREIRO','MARCO','ABRIL','MAIO','JUNHO','JULHO','AGOSTO','SETEMBRO','OUTUBRO','NOVEMBRO','DEZEMBRO'];
  pos int := 0; p int; w text; perto text; depois text; m text[]; md text[]; v_data date; v_hora text;
  r jsonb := null; v_tipo text; v_mod text; v_link text; v_amplo text; v_ano int; v_verbo boolean; v_direta boolean;
begin
  if t = '' or position('AUDIENCIA' in t) = 0 then return null; end if;
  loop
    p := position('AUDIENCIA' in substr(t, pos + 1));
    exit when p = 0;
    pos := pos + p;
    w := substr(t, greatest(1, pos - 140), least(pos - 1, 140)) || substr(t, pos, 380);
    depois := substr(t, pos, 380);
    perto := regexp_replace(substr(t, greatest(1, pos - 60), least(pos - 1, 60)), '^.*[.;] ', '')   -- 0053: mesma frase
             || coalesce(substring(substr(t, pos, 90) from '^[^.;]*'), '');
    v_verbo := perto ~ '(RE)?DESIGN(O|A-SE|E-SE|ADA|ANDO)\M|FICA (RE)?MARCADA|\mMARCO\M|\mAGENDO\M|AGENDADA PARA|INCLUA-SE EM PAUTA|INCLUIR EM PAUTA|\mAGENDE-SE\M|\mPAUTE(-SE)?\M';   -- 0075: + pauta/agende-se/paute
    -- 0075: ato ordinatório sem verbo: "AUDIENCIA DE CONCILIACAO NO DIA 11/02/2027, AS 15:00" (exige data futura, abaixo)
    v_direta := substr(t, pos, 160) ~ '^AUDIENCIA[^.;]{0,100}?\m(NO DIA|PARA O DIA|DIA|DATA:?)\s*\d{1,2}/\d{1,2}/\d';
    if not (v_verbo or v_direta)
       or substr(t, greatest(1, pos - 40), least(pos - 1, 40)) ~ 'DEIXO DE DESIGNAR( A)?|NAO (HA COMO )?DESIGN|DISPENSO( A)?|INTERESSE NA (REALIZACAO|DESIGNACAO)( DE| DA)?|EVENTUAL|RESULTADO INFRUTIFERO DA|ATA DE|CANCELO( A)?|CANCELE-SE( A)?|RETIRO DE PAUTA( A)?|CONVENIENCIA DA|DIAS DA|ANTECEDENCIA (MINIMA )?DE|DESIGNACAO DE NOVA DATA PARA'
       or substr(t, pos, 70) ~ 'ANTERIORMENTE DESIGNADA|DESNECESSARIA|CANCELADA|SEM EFEITO|RESTOU PREJUDICADA|FOI REALIZADA|REALIZADA EM|INFRUTIFERA'
    then continue; end if;
    v_data := null; v_hora := null; md := null;
    m := regexp_match(depois, '(?:DIA|PARA|EM|DATA:?)\s*(\d{1,2})/(\d{1,2})/(\d\.?\d{3}|\d{2})\M(.{0,70})');
    if m is not null then
      v_ano := replace(m[3], '.', '')::int; if v_ano < 100 then v_ano := 2000 + v_ano; end if;
      begin v_data := make_date(v_ano, m[2]::int, m[1]::int); exception when others then v_data := null; end;
      md := array[m[4]];
    else
      m := regexp_match(depois, '(\d{1,2})O? DE (JANEIRO|FEVEREIRO|MARCO|ABRIL|MAIO|JUNHO|JULHO|AGOSTO|SETEMBRO|OUTUBRO|NOVEMBRO|DEZEMBRO) DE (\d\.?\d{3})(.{0,70})');
      if m is not null then
        begin v_data := make_date(replace(m[3], '.', '')::int, array_position(meses, m[2]), m[1]::int); exception when others then v_data := null; end;
        md := array[m[4]];
      end if;
    end if;
    if v_data is not null and p_ref is not null and v_data < p_ref then v_data := null; end if;
    if not v_verbo and v_data is null then continue; end if;   -- 0075: sem verbo, só com data futura
    if v_data is not null then
      m := regexp_match(md[1], '(?:AS|A PARTIR DAS|HORARIO:?|HORA:?|,)\s*(\d{1,2})\s*(?::|H|HORAS?)\s*(\d{2})?');
      if m is not null and m[1]::int between 0 and 23 and coalesce(m[2], '00')::int < 60 then
        v_hora := lpad(m[1], 2, '0') || ':' || coalesce(m[2], '00');
      end if;
    end if;
    v_tipo := case
      when w ~ 'INSTRUCAO E JULGAMENTO|AUDIENCIA DE INSTRUCAO|AIJ\M' then 'Instrução e julgamento'
      when w ~ 'DEPOIMENTO PESSOAL|OITIVA|TESTEMUNH' then 'Instrução (depoimento/testemunhas)'
      when w ~ 'AUDIENCIA UNA|\mUNA\M' then 'Una'
      when w ~ 'MEDIACAO' then 'Mediação'
      when w ~ 'CONCILIA' then 'Conciliação'
      when w ~ 'JUSTIFICACAO' then 'Justificação'
      when w ~ 'SANEAMENTO' then 'Saneamento'
      when w ~ 'INICIAL' then 'Inicial'
      end;
    v_amplo := substr(t, greatest(1, pos - 300), 1200);
    v_mod := case
      when v_amplo ~ 'HIBRID' then 'híbrida'
      when v_amplo ~ 'VIDEOCONFERENCIA|TELEPRESENCIAL|VIRTUAL|REMOTA|TEAMS|ZOOM|GOOGLE MEET|WEBEX|ACESSO REMOTO' then 'virtual'
      when v_amplo ~ 'PRESENCIAL|COMPARECER (NA|AO|NO) (SALA|FORUM|ESTACAO|AUDITORIO|ENDERECO)|ESTACAO PASSIVA|SALA DE AUDIENCIAS' then 'presencial'
      end;
    select (regexp_match(u[1], '^(.*?)[.,;)]*$'))[1] into v_link
      from regexp_matches(coalesce(p_texto, ''), '(https?://[^\s"<>'']+)', 'g') u
     where u[1] ~* 'teams\.(microsoft|live)|zoom\.us|meet\.google|webex|jit\.si|whereby|videoconf|bit\.ly|tinyurl|link\.cnj|cnj\.jus\.br/.*(sala|video)'
     limit 1;
    r := jsonb_build_object('data', v_data, 'hora', v_hora, 'tipo', v_tipo, 'modalidade', v_mod, 'link', v_link,
                            'redesignacao', w ~ 'REDESIGN|NOVA AUDIENCIA|NOVA DATA', 'trecho', btrim(substr(o, greatest(1, pos - 140), 600)));
    exit when v_data is not null;
  end loop;
  return r;
end $$;
revoke all on function public._audiencia_extrair(text, date) from public, anon, authenticated;

-- Busca da tela: sem acento, processo só com algarismos, cliente e vara (0075)
create or replace function public.audiencias_painel(p_inicio date default null, p_fim date default null, p_equipe text default null,
                                                    p_pendencia text default null, p_busca text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_ini date := coalesce(p_inicio, hoje_brasilia() - 7); v_fim date := coalesce(p_fim, hoje_brasilia() + 60);
        v_busca text := nullif(btrim(coalesce(p_busca, '')), ''); v_papel text := meu_papel(); v_eqs text[]; v_colabs bigint[];
        v_bn text; v_bd text;
begin
  if v_papel is null then raise exception 'Somente usuários do painel' using errcode = '42501'; end if;
  v_colabs := meus_colaboradores();
  v_bn := nullif(_texto_norm(v_busca), '');
  v_bd := nullif(regexp_replace(coalesce(v_busca, ''), '\D', '', 'g'), ''); if length(v_bd) < 4 then v_bd := null; end if;
  select coalesce(array_agg(e.nome), '{}') into v_eqs from lideres_equipes le join equipes e on e.id = le.equipe_id where le.user_id = auth.uid();
  return (
    with base as (
      select a.*, ce->>'cliente' cliente, ce->>'equipe' equipe, _audiencia_pendencias(a) pend
        from audiencias a cross join lateral (select _audiencia_cliente_equipe(a.cnj) ce) z
       where a.situacao <> 'descartada'   -- 0052
         and (a.data between v_ini and v_fim or (a.data is null and a.disponibilizada_em >= v_ini - 30)
              or (a.situacao = 'agendada' and a.data < hoje_brasilia() and a.resultado is null))
         and (v_busca is null
              or strpos(_texto_norm(concat_ws(' ', a.cnj, a.trecho, a.orgao, a.tipo, a.modalidade, ce->>'cliente', ce->>'equipe')), v_bn) > 0
              or (v_bd is not null and strpos(regexp_replace(a.cnj, '\D', '', 'g'), v_bd) > 0))),
    vis as (
      select b.* from base b
       where pode_ler_tudo() or b.advogado_id = any(v_colabs) or (v_papel = 'lider' and b.equipe = any(v_eqs))),
    filt as (
      select v.* from vis v
       where (p_equipe is null or coalesce(v.equipe, 'Sem equipe') = p_equipe)
         and (p_pendencia is null or p_pendencia = any(v.pend)))
    select jsonb_build_object(
      'periodo', jsonb_build_object('de', v_ini, 'ate', v_fim),
      'contagem', jsonb_build_object(
         'proximos_7', (select count(*) from vis where situacao = 'agendada' and data between hoje_brasilia() and hoje_brasilia() + 7),
         'sem_data', (select count(*) from vis where 'sem_data' = any(pend)),
         'sem_advogado', (select count(*) from vis where 'sem_advogado' = any(pend)),
         'sem_confirmacao', (select count(*) from vis where 'sem_confirmacao' = any(pend)),
         'sem_tarefa_atlas', (select count(*) from vis where 'sem_tarefa_atlas' = any(pend)),
         'sem_ata', (select count(*) from vis where 'sem_ata' = any(pend))),
      'equipes', (select coalesce(jsonb_agg(distinct coalesce(equipe, 'Sem equipe')), '[]') from vis),
      'pode_editar', is_admin() or coalesce(v_papel = 'lider', false),
      'ultima_leitura', (select max(lida_em) from audiencia_fontes),
      'itens', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', f.id, 'cnj', f.cnj, 'data', f.data, 'hora', f.hora, 'tipo', f.tipo, 'modalidade', f.modalidade, 'link', f.link,
          'orgao', f.orgao, 'situacao', f.situacao, 'cliente', f.cliente, 'equipe', f.equipe, 'trecho', f.trecho,
          'disponibilizada_em', f.disponibilizada_em, 'redesignacao', f.redesignacao,
          'advogado_id', f.advogado_id, 'advogado', (select nome_advbox from colaboradores where id = f.advogado_id), 'preposto', f.preposto,
          'confirmada_em', f.confirmada_em, 'confirmacao_obs', f.confirmacao_obs,
          'resultado', f.resultado, 'ata', f.ata, 'resultado_em', f.resultado_em, 'pendencias', f.pend,
          'pode_editar', _audiencia_pode(f.id, 'corrigir'), 'pode_ata', _audiencia_pode(f.id, 'resultado'),
          'fontes', (select jsonb_agg(jsonb_build_object('origem', s.origem, 'id', s.origem_id, 'disp', s.data_disponibilizacao,
                       'link', case when s.origem = 'cnj' then (select link from cnj_comunicacoes where id = s.origem_id::bigint) end))
                       from audiencia_fontes s where s.audiencia_id = f.id))
          order by f.data nulls first, f.hora nulls last, f.cnj), '[]') from filt f)));
end $$;
revoke all on function public.audiencias_painel(date, date, text, text, text) from public, anon;
grant execute on function public.audiencias_painel(date, date, text, text, text) to authenticated;

-- Intimação sem data de um processo que já tem audiência marcada (data a partir da disponibilização): vira só mais
-- uma fonte dela, em vez de uma segunda audiência "sem data" (caso real: 0001030-34.2026.8.16.0068, "paute audiência"
-- + audiência de 08/12). Trecho-âncora na _audiencias_ler (padrão 0033/0034).
do $$
declare v_def text; v_ancora text := $a$    n_aud := n_aud + 1;
    v_chave := f.cnj || '|' || coalesce(x->>'data', 'sem-data:' || f.disp) || '|' || coalesce(x->>'hora', '');$a$;
begin
  v_def := pg_get_functiondef('public._audiencias_ler(date)'::regprocedure);
  if position('0075: sem data' in v_def) > 0 then return; end if;
  if position(v_ancora in v_def) = 0 then raise exception '0075: trecho-âncora da _audiencias_ler não encontrado'; end if;
  v_def := replace(v_def, v_ancora, v_ancora || $n$
    if x->>'data' is null then   -- 0075: sem data, processo já com audiência marcada -> só mais uma fonte
      select a.id into v_id from audiencias a
       where a.cnj = f.cnj and a.situacao <> 'descartada' and a.data >= f.disp order by a.data limit 1;
      if v_id is not null then
        insert into audiencia_fontes (origem, origem_id, audiencia_id, achou, data_disponibilizacao) values (f.origem, f.origem_id, v_id, true, f.disp);
        insert into audiencia_eventos (audiencia_id, tipo, detalhe)
        values (v_id, 'nova_fonte', jsonb_build_object('origem', f.origem, 'id', f.origem_id, 'sem_data', true) || (x - 'trecho'));
        continue;
      end if;
    end if;$n$);
  execute v_def;
end $$;

-- Releitura das descartadas (últimos 60 dias, só as que citam audiência): tira a marca "lida sem audiência"
-- e lê de novo pela rotina de sempre.
delete from audiencia_fontes f
 where f.achou = false and f.audiencia_id is null
   and f.data_disponibilizacao >= hoje_brasilia() - 60
   and ((f.origem = 'cnj' and exists (select 1 from cnj_comunicacoes c where c.id::text = f.origem_id and position('AUDIENCIA' in _texto_norm(c.texto)) > 0))
     or (f.origem = 'webjur' and exists (select 1 from publicacoes p where p.id::text = f.origem_id and position('AUDIENCIA' in _texto_norm(p.teor)) > 0)));
select _audiencias_ler(null);
