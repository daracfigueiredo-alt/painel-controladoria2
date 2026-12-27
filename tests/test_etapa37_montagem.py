"""Testes da 0083 (27/12/2026): fotografia montada no banco em chamadas curtas, vínculo sem remetente (0033) só com
linha candidata, tarefas unificadas pelos índices na comparação e tempo limite do service_role.
Banco LOCAL, dados FICTÍCIOS; nada toca o Supabase real.

Erro real que motivou: com a 0082, a advbox-sync parou por WallClockTime (150 s) na parte 7 de 13; partes de 500
levavam de 6 a 15 s no banco real."""
import json, subprocess, os, time, hashlib
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
MIG = sorted(os.path.join(MIGDIR, f) for f in os.listdir(MIGDIR) if f.endswith(".sql"))
M83 = [m for m in MIG if os.path.basename(m).startswith("0083")][0]
ATE82 = [m for m in MIG if os.path.basename(m) < "0083"]
BASE, DA, DB_ = "ctrl_etapa37_base", "ctrl_etapa37_a", "ctrl_etapa37_b"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; COLAB = "00000000-0000-0000-0000-00000000000c"
SERVICO = "set request.jwt.claims = '{\"role\":\"service_role\"}';\n"

def run(db, sql, uid=None, servico=False):
    pre = (f"set role authenticated; set request.jwt.claim.sub = '{uid}';\n" if uid else "") + (SERVICO if servico else "")
    p = subprocess.run(PSQL + ["-d", db], input=pre + sql, capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def q(db, sql, uid=None, servico=False):
    c, o, e = run(db, sql, uid, servico)
    if c: raise RuntimeError(sql[:300] + "\n" + e)
    return o.split("\n")[-1] if o else o
J = lambda db, sql: json.loads(q(db, sql, servico=True))
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))
def recusa(n, db, sql, trecho, uid=None, servico=False):
    c, o, e = run(db, sql, uid, servico)
    check(n, f"recusado ({trecho})", f"recusado ({trecho})" if c and trecho in e else f"aceito/outro: {(o or e)[:220]}")
def criar(db, template=None):
    subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {db}", "-c",
                           f"create database {db}" + (f" template {template}" if template else "")], check=True, capture_output=True)
def lit(x): return "'" + json.dumps(x, ensure_ascii=False).replace("'", "''") + "'::jsonb"

def linha(i, dia, extra=None, resp=None, rem="REMETENTE FICTICIO", concl="", obs=None, cnj=""):
    d = {"Prioridade": "NORMAL", "Data": dia, "Hora": "", "Término": "", "Hora Término": "", "Prazo fatal": dia,
         "Data Conclusão": concl, "Pontuação": "", "Compromisso": "PETIÇÃO FICTÍCIA", "Local": "", "Remetente": rem,
         "Destinatário": resp or f"COLAB FICTICIO {i % 7}", "Partes": f"PARTE FICTICIA {i}", "Processo (CNJ)": cnj, "Protocolo": "",
         "Tipo de ação": "", "Observações": obs if obs is not None else f"Tarefa fictícia {i}"}
    d.update(extra or {}); return d
UUID = lambda i: "%08x-0000-4000-8000-%012x" % (i, i)
CNJ = lambda g: (lambda s: s + "-" + str(98 - int(s + "2026813002400") % 97).zfill(2) + ".2026.8.13.0024")(str(g).zfill(7))
def foto(k):
    """k: 120 do Excel (1 em 5 muda de data; 1 em 9 encaminhada = troca o Remetente na 5ª), 80 do Atlas, 700 da API do ADVBOX (da 3ª em diante; 900 linhas = 2 partes)"""
    dia = lambda i: f"{10 + (i + k) % 15:02d}/01/2027" if i % 5 == 0 else f"{10 + i % 15:02d}/01/2027"
    ls = [linha(i, dia(i), rem=("OUTRO REMETENTE" if i % 9 == 0 and k >= 5 else "REMETENTE FICTICIO"),
                obs=(f"Tarefa fictícia {i}" + (f"\nMG - 0{k}/01 - tarefa realocada a pedido do cliente" if i % 13 == 0 and k >= 2 else "")),
                concl=("05/01/2027 10:00" if i % 17 == 0 and k >= 3 else "")) for i in range(120)]
    ls += [linha(1000 + i, dia(i), {"_atlas_id": UUID(i + 1)}) for i in range(80)]
    if k >= 3: ls += [linha(5000 + i, dia(i), {"_advbox_id": str(700000 + i)}, cnj=CNJ(i + 1)) for i in range(700)]
    return ls
def sha(s): return hashlib.sha256(s.encode()).hexdigest()
def importar_antigo(db, linhas, nome, bloco=500):
    """caminho da 0082 (Edge Function manda cada parte): abre, importa as partes, fecha"""
    lote = int(q(db, "select importacao_lote_abrir('2027-01-05 18:00-03', 'teste')", servico=True))
    for i in range(0, len(linhas), bloco):
        r = J(db, f"select importar_arquivo('{nome} {i}', '{sha(nome + str(i))}', {lit(linhas[i:i + bloco])}, {lote}, '2027-01-05 18:00-03', true)")
        if r.get("status") != "concluida": raise RuntimeError(r)
    q(db, f"select importacao_lote_fechar({lote}, {len(linhas)})", servico=True); return lote
def carregar(db, lote, linhas, total=None):
    for i in range(0, len(linhas), 2000):
        q(db, f"select importacao_lote_carregar({lote}, {i + 1}, {lit(linhas[i:i + 2000])}, {total or len(linhas)})", servico=True)

# ------------------------------------------------------------------ banco base: migrações até a 0082 + 4 fotografias + uma unificação
subprocess.run(PSQL + ["-d", "postgres", "-c", "do $$ begin if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if; end $$"], capture_output=True)
criar(BASE)
for f in [os.path.join(HERE, "00_stub_supabase_local.sql")] + ATE82:
    r = subprocess.run(PSQL + ["-d", BASE, "-f", f], capture_output=True, text=True)
    if r.returncode: raise SystemExit(f + "\n" + r.stderr)
q(BASE, f"""insert into colaboradores(nome_advbox, origem) values ('OUTRO','administrativo');
  insert into auth.users (id, email) values ('{ADMIN}','admin@x.invalid'),('{COLAB}','c@x.invalid');
  insert into perfis values ('{ADMIN}','admin',null),('{COLAB}','colaborador',(select id from colaboradores where nome_advbox='OUTRO'));""")
for k in range(1, 5): importar_antigo(BASE, foto(k), f"historico {k}")
# tarefa unificada: a do Excel nº 3 passa a apontar para a nº 4 (a comparação procura a linha anterior no grupo)
q(BASE, """update tarefas set unificada_em = (select tarefa_id from linhas_importadas where dados_brutos->>'Partes' = 'PARTE FICTICIA 4' limit 1)
            where id = (select tarefa_id from linhas_importadas where dados_brutos->>'Partes' = 'PARTE FICTICIA 3' limit 1)""")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"select pg_terminate_backend(pid) from pg_stat_activity where datname = '{BASE}'"], capture_output=True)

criar(DA, BASE); criar(DB_, BASE)
for i in (1, 2):
    r = subprocess.run(PSQL + ["-d", DB_, "-f", M83], capture_output=True, text=True)
    check("0083 aplica" + (" de novo sem erro (idempotente)" if i == 2 else ""), "ok", "ok" if r.returncode == 0 else r.stderr[-300:])
for f, m in (("_importar_arquivo_base", "0083: só com candidata"), ("_gerar_eventos_importacao", "0083: pelos índices")):
    check(f"0083: {f} alterada uma vez só", "1", q(DB_, f"select (length(d) - length(replace(d, '{m}', ''))) / length('{m}') from (select pg_get_functiondef('{f}'::regproc) d) z"))
check("0083: service_role com tempo limite de 60 s", "True", "statement_timeout=60s" in q(DB_, "select coalesce(array_to_string(rolconfig, ','), '') from pg_roles where rolname = 'service_role'"))

# ------------------------------------------------------------------ mesma fotografia: caminho da 0082 (A) x montagem no banco (B)
nova = foto(5)
lote_ant = q(DB_, "select lote_id from v_lote_atual")
lote_a = importar_antigo(DA, nova, "nova")
lote_b = int(q(DB_, "select importacao_lote_abrir('2027-01-05 18:00-03', 'teste')", servico=True))
check("Mesmo número de lote nos dois caminhos", str(lote_a), str(lote_b))
recusa("Processar antes de carregar tudo: recusado", DB_, f"select importacao_lote_processar({lote_b})", "linhas ainda não carregadas", servico=True)
carregar(DB_, lote_b, nova)
q(DB_, f"select importacao_lote_carregar({lote_b}, 1, {lit(nova[:10])}, {len(nova)})", servico=True)
check("Carregar de novo o mesmo trecho não duplica", str(len(nova)), q(DB_, f"select count(*) from lotes_montagem_linhas where lote_id = {lote_b}"))
chamadas, r = 0, {"final": False}
while not r["final"]:
    r = J(DB_, f"select importacao_lote_processar({lote_b}, 0)"); chamadas += 1   # 0 s: uma parte por chamada
    if not r["final"]: check(f"Chamada {chamadas}: base atual continua a anterior", lote_ant, q(DB_, "select lote_id from v_lote_atual"))
check("Uma parte por chamada (orçamento 0 s): 2 chamadas para 2 partes", "2|2|2", f"{chamadas}|{r['partes']}|{r['feitas']}")
check("Na última chamada o lote fecha e vira a base atual", f"{lote_b}|{lote_b}", f"{r['fechamento']['lote_id']}|{q(DB_, 'select lote_id from v_lote_atual')}")
check("Área de espera esvaziada no fechamento", "0", q(DB_, f"select count(*) from lotes_montagem_linhas where lote_id = {lote_b}"))
check("Processar de novo depois de fechado: nada a fazer", "True", J(DB_, f"select importacao_lote_processar({lote_b})").get("ja_fechado"))

COLS = "chave_dedupe || '|' || tipo || '|' || coalesce(tarefa_id::text,'') || '|' || coalesce(valor_anterior::text,'') || '|' || coalesce(valor_novo::text,'') || '|' || classificacao || '|' || coalesce(estado_trava,'')"
ev = {d: q(d, f"select count(*) || '|' || md5(string_agg({COLS}, ',' order by chave_dedupe)) from eventos where tipo <> 'importacao'") for d in (DA, DB_)}
check("Eventos iguais nos dois caminhos (comparação com as tarefas unificadas pelos índices)", ev[DA], ev[DB_])
lin = {d: q(d, f"select md5(string_agg(coalesce(tarefa_id::text,'-') || metodo_vinculo, ',' order by numero_linha, importacao_id)) from linhas_importadas where lote_id = {lote_a}") for d in (DA, DB_)}
check("Vínculo de cada linha com a tarefa igual nos dois caminhos", lin[DA], lin[DB_])
fb = {d: q(d, "select count(*) || '|' || coalesce(sum(jsonb_array_length(detalhe->'linhas')), 0) from log_integracao where operacao = 'vinculo_sem_remetente'") for d in (DA, DB_)}
check("Vínculo sem remetente (0033) igual nos dois caminhos", fb[DA], fb[DB_])
check("O teste exercita o vínculo sem remetente (encaminhadas ligadas à tarefa anterior)", "True", int(fb[DB_].split("|")[1]) > 0)
pr = {d: q(d, "select count(*) || '|' || md5(string_agg(cnj, ',' order by cnj)) from processos") for d in (DA, DB_)}
check("Processos registrados iguais nos dois caminhos", pr[DA], pr[DB_])
tv = {d: q(d, SERVICO + "select count(*) || '|' || md5(string_agg(linha_id::text, ',' order by linha_id)) from v_tarefas_atuais") for d in (DA, DB_)}
check("Base atual igual nos dois caminhos", tv[DA], tv[DB_])

# ------------------------------------------------------------------ rotina do banco termina a montagem que a função não terminou
f6 = foto(6)
lote_c = int(q(DB_, "select importacao_lote_abrir(now(), 'interrompida')", servico=True))
carregar(DB_, lote_c, f6)
J(DB_, f"select importacao_lote_processar({lote_c}, 0)")   # a função fez 1 parte e parou (tempo de parede)
check("Função parou no meio: base atual continua a anterior", str(lote_b), q(DB_, "select lote_id from v_lote_atual"))
r = json.loads(q(DB_, "select public._importacao_lotes_continuar()"))   # como o pg_cron: sem login, sem chave
check("Rotina do banco continua de onde parou e fecha (sem repetir a parte já feita)", f"True|1",
      f"{r[0]['final']}|{r[0]['nesta_chamada']}")
check("Depois da rotina, o lote vira a base atual", str(lote_c), q(DB_, "select lote_id from v_lote_atual"))
check("Nenhuma parte importada duas vezes", "2", q(DB_, f"select count(*) from importacoes where lote_id = {lote_c}"))
check("Rotina sem nada pendente: não faz nada", "[]", q(DB_, "select public._importacao_lotes_continuar()"))

# carga incompleta: a rotina não mexe
lote_d = int(q(DB_, "select importacao_lote_abrir(now(), 'carga incompleta')", servico=True))
q(DB_, f"select importacao_lote_carregar({lote_d}, 1, {lit(f6[:100])}, {len(f6)})", servico=True)
check("Carga incompleta: a rotina não processa", "[]", q(DB_, "select public._importacao_lotes_continuar()"))
recusa("Carregar com outro total: recusado", DB_, f"select importacao_lote_carregar({lote_d}, 101, {lit(f6[100:110])}, 999)", "foi aberto para", servico=True)
recusa("Mais de 2.000 linhas por chamada: recusado", DB_, f"select importacao_lote_carregar({lote_d}, 1, {lit(f6 * 7)}, 3000)", "No máximo 2.000", servico=True)
recusa("Carregar em lote já fechado: recusado", DB_, f"select importacao_lote_carregar({lote_c}, 1, {lit(f6[:1])}, {len(f6)})", "não está em montagem", servico=True)

# parte com erro: a rotina registra e desiste depois de 5 tentativas; a base não muda
lote_e = int(q(DB_, "select importacao_lote_abrir(now(), 'com erro')", servico=True))
ruim = [{k: v for k, v in l.items() if k != "Destinatário"} for l in f6[:600]]   # sem a coluna Destinatário: parte rejeitada
carregar(DB_, lote_e, ruim)
for _ in range(6): q(DB_, "select public._importacao_lotes_continuar()")
check("Parte com erro: 5 tentativas, erro guardado, a base não muda", f"5|True|{lote_c}",
      f"{q(DB_, f'select montagem_tentativas from lotes_importacao where id = {lote_e}')}|"
      f"{'Colunas ausentes' in q(DB_, f'select montagem_erro from lotes_importacao where id = {lote_e}') or 'rejeitada' in q(DB_, f'select montagem_erro from lotes_importacao where id = {lote_e}')}|"
      f"{q(DB_, 'select lote_id from v_lote_atual')}")
check("Erro da montagem no log de integração", "True", int(q(DB_, "select count(*) from log_integracao where operacao = 'montagem_fotografia'")) >= 5)

# outra chamada já processando o mesmo lote: responde "ocupado" em vez de importar a mesma parte
lote_f = int(q(DB_, "select importacao_lote_abrir(now(), 'concorrência')", servico=True))
carregar(DB_, lote_f, f6)
trava = subprocess.Popen(PSQL + ["-d", DB_, "-c", f"select pg_advisory_lock(hashtext('controladoria_lote_montagem'), {lote_f}); select pg_sleep(4);"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
check("Outra chamada processando o mesmo lote: responde ocupado", "True", J(DB_, f"select importacao_lote_processar({lote_f})").get("ocupado"))
trava.wait()
check("Depois, a montagem segue normalmente", "True", J(DB_, f"select importacao_lote_processar({lote_f}, 30)")["final"])

# permissões
for f, a in (("importacao_lote_carregar", f"{lote_d}, 1, '[{{}}]'::jsonb, 1"), ("importacao_lote_processar", f"{lote_d}, 1")):
    recusa(f"Colaborador não usa {f}", DB_, f"select {f}({a})", "Somente", uid=COLAB)
recusa("_importacao_lotes_continuar fechada ao usuário", DB_, "select _importacao_lotes_continuar()", "permission denied", uid=ADMIN)
recusa("Área de espera fechada ao usuário", DB_, "select count(*) from lotes_montagem_linhas", "permission denied", uid=ADMIN)

# ------------------------------------------------------------------ tempo com histórico do tamanho do real
q(DB_, """insert into colaboradores (nome_advbox) select 'COLAB CARGA ' || g from generate_series(1,60) g on conflict do nothing;
  create temporary table _ci as select coalesce(max(id), 0) m from tarefas;
  insert into tarefas (chave_identificacao, metodo) select 'E:' || md5('carga'||g), 'chave_estavel' from generate_series(1,5437) g;
  insert into tarefas (chave_identificacao, metodo, atlas_id, advbox_id) select 'AT:' || u, 'atlas_id', u::uuid, u
    from (select md5('carga-a'||g)::uuid::text u from generate_series(1,563) g) z;
  do $$ declare lo bigint; im bigint; v_ini bigint := (select m from _ci); begin
    for k in 1..40 loop
      insert into lotes_importacao (data_exportacao) values (now() - ((41-k) || ' days')::interval) returning id into lo;
      insert into importacoes (lote_id, nome_arquivo, hash_arquivo, status) values (lo, 'carga '||k, md5('c'||k)||md5('d'||k), 'concluida') returning id into im;
      insert into linhas_importadas (importacao_id, lote_id, numero_linha, dados_brutos, hash_linha, situacao, tarefa_id, metodo_vinculo, data_agenda, pf_tarefa, responsavel_id, observacoes, chave_estavel)
      select im, lo, row_number() over (), case when t.atlas_id is not null then jsonb_build_object('_atlas_id', t.atlas_id) else '{}'::jsonb end, md5(k||'|'||t.id), 'valida',
             t.id, t.metodo, current_date + (t.id % 30)::int, current_date + (t.id % 30)::int + 3, (select id from colaboradores where nome_advbox = 'COLAB CARGA ' || (1 + t.id % 60)),
             'Observação fictícia ' || t.id, substr(t.chave_identificacao, 3)
        from tarefas t where t.id > v_ini;
    end loop; end $$;
  insert into tarefas (chave_identificacao, metodo) select 'E:' || md5('extra'||g), 'chave_estavel' from generate_series(1,50000) g;
  analyze;""")
import uuid
carga = [linha(i, "15/01/2027", {"_atlas_id": str(uuid.UUID(hashlib.md5(f"carga-a{i + 1}".encode()).hexdigest()))}) for i in range(563)]
carga += [linha(60000 + i, "15/01/2027", {"_advbox_id": str(900000 + i)}) for i in range(5700)]
check("Carga: mais de 240.000 linhas de histórico e mais de 55.000 tarefas", "True|True",
      f"{int(q(DB_, 'select count(*) from linhas_importadas')) > 240000}|{int(q(DB_, 'select count(*) from tarefas')) > 55000}")
lote_g = int(q(DB_, "select importacao_lote_abrir(now(), 'carga')", servico=True))
t0 = time.time(); carregar(DB_, lote_g, carga); t_carga = time.time() - t0
tempos, r = [], {"final": False}
while not r["final"]:
    t0 = time.time(); r = J(DB_, f"select importacao_lote_processar({lote_g}, 4)"); tempos.append(time.time() - t0)
check(f"Carga: as 6.263 linhas carregadas em {t_carga:.1f} s (4 chamadas)", "True", t_carga < 10)
check(f"Carga: {len(tempos)} chamadas de processar, a mais longa com {max(tempos):.1f} s (abaixo dos 8 s que o service_role tinha)", "True", max(tempos) < 8)
check("Carga: fotografia inteira vira a base atual", f"{lote_g}|{len(carga)}", q(DB_, "select lote_id || '|' || linhas_validas from v_lote_atual"))

for d in (DA, DB_, BASE):
    if not os.environ.get("MANTER"): subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {d}"], capture_output=True)
for n, e, o, s in res: print(f"[{s}] {n}" + ("" if s == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
print(f"\n{sum(1 for *_, s in res if s == 'OK')}/{len(res)} verificações OK")
