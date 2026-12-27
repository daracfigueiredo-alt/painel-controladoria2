"""Testes da 0082 (27/12/2026): fotografia da base só vale inteira, importação mais rápida (índice por tarefa)
e uma leitura das tarefas do ADVBOX por vez. Banco LOCAL, dados FICTÍCIOS; nada toca o Supabase real.

Erros reais que motivaram: lote 59 parcial como base atual (parte 2 estourou o tempo limite) e duas leituras
do ADVBOX ao mesmo tempo em 21/12/2026 (o fechamento de uma apagou o que a outra gravou)."""
import json, subprocess, os, time, hashlib, random
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
MIG = sorted(os.path.join(MIGDIR, f) for f in os.listdir(MIGDIR) if f.endswith(".sql"))
M82 = [m for m in MIG if os.path.basename(m).startswith("0082")][0]
ANTES = [m for m in MIG if os.path.basename(m) < "0082"]
BASE, DA, DB_ = "ctrl_etapa36_base", "ctrl_etapa36_a", "ctrl_etapa36_b"; res = []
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
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))
def recusa(n, db, sql, trecho, uid=None, servico=False):
    c, o, e = run(db, sql, uid, servico)
    check(n, f"recusado ({trecho})", f"recusado ({trecho})" if c and trecho in e else f"aceito/outro: {(o or e)[:220]}")
def criar(db, template=None):
    subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {db}", "-c",
                           f"create database {db}" + (f" template {template}" if template else "")], check=True, capture_output=True)

# ------------------------------------------------------------------ dados fictícios (17 colunas do Excel do ADVBOX)
def linha(i, dia, extra=None, resp=None, concl="", obs=None, cnj=""):
    d = {"Prioridade": "NORMAL", "Data": dia, "Hora": "", "Término": "", "Hora Término": "", "Prazo fatal": dia,
         "Data Conclusão": concl, "Pontuação": "", "Compromisso": "PETIÇÃO FICTÍCIA", "Local": "", "Remetente": "REMETENTE FICTICIO",
         "Destinatário": resp or f"COLAB FICTICIO {i % 7}", "Partes": f"PARTE FICTICIA {i}", "Processo (CNJ)": cnj, "Protocolo": "",
         "Tipo de ação": "", "Observações": obs if obs is not None else f"Tarefa fictícia {i}"}
    d.update(extra or {}); return d
UUID = lambda i: "%08x-0000-4000-8000-%012x" % (i, i)
CNJ = lambda g: (lambda s: s + "-" + str(98 - int(s + "2026813002400") % 97).zfill(2) + ".2026.8.13.0024")(str(g).zfill(7))
def foto(k):
    """fotografia k: 120 do Excel (ADVBOX), 80 do Atlas; a partir da 3ª, 150 do ADVBOX pela API (as primeiras sem histórico)"""
    dia = lambda i: f"{10 + (i + k) % 15:02d}/01/2027" if i % 5 == 0 else f"{10 + i % 15:02d}/01/2027"   # 1 em 5 muda de data a cada foto
    ls = [linha(i, dia(i), resp=(f"COLAB FICTICIO {(i + k) % 7}" if i % 11 == 0 else None),
                obs=(f"Tarefa fictícia {i}" + (f"\nMG - 0{k}/01 - tarefa realocada a pedido do cliente" if i % 13 == 0 and k >= 2 else "")),
                concl=("05/01/2027 10:00" if i % 17 == 0 and k >= 3 else "")) for i in range(120)]
    ls += [linha(1000 + i, dia(i), {"_atlas_id": UUID(i + 1)}) for i in range(80)]
    if k >= 3: ls += [linha(5000 + i, dia(i), {"_advbox_id": str(700000 + i)}, cnj=CNJ(i + 1)) for i in range(150)]
    return ls
def sha(s): return hashlib.sha256(s.encode()).hexdigest()
def importar(db, linhas, nome, lote=None, bloco=100):
    """como as Edge Functions: partes de `bloco` linhas no mesmo lote; devolve o lote"""
    for i in range(0, len(linhas), bloco):
        parte = json.dumps(linhas[i:i + bloco], ensure_ascii=False).replace("'", "''")
        r = json.loads(q(db, f"select importar_arquivo('{nome} parte {i // bloco + 1}', '{sha(nome + str(i))}', '{parte}'::jsonb, "
                             f"{lote if lote else 'null'}, '2027-01-0{min(9, 1 + i // 1000)} 18:00-03', true)", servico=True))
        if r.get("status") != "concluida": raise RuntimeError(r)
        lote = r["lote_id"]
    return lote

# ------------------------------------------------------------------ banco base: todas as migrações até a 0081 + 4 fotografias
criar(BASE)
for f in [os.path.join(HERE, "00_stub_supabase_local.sql")] + ANTES:
    r = subprocess.run(PSQL + ["-d", BASE, "-f", f], capture_output=True, text=True)
    if r.returncode: raise SystemExit(f + "\n" + r.stderr)
q(BASE, f"""insert into colaboradores(nome_advbox, origem) values ('OUTRO','administrativo');
  insert into auth.users (id, email) values ('{ADMIN}','admin@x.invalid'),('{COLAB}','c@x.invalid');
  insert into perfis values ('{ADMIN}','admin',null),('{COLAB}','colaborador',(select id from colaboradores where nome_advbox='OUTRO'));""")
for k in range(1, 5): importar(BASE, foto(k), f"historico {k}")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"select pg_terminate_backend(pid) from pg_stat_activity where datname = '{BASE}'"], capture_output=True)

# A = sem a 0082 (caminho antigo); B = com a 0082 (caminho novo)
criar(DA, BASE); criar(DB_, BASE)
r = subprocess.run(PSQL + ["-d", DB_, "-f", M82], capture_output=True, text=True)
check("0082 aplica", "ok", "ok" if r.returncode == 0 else r.stderr[-300:])
r = subprocess.run(PSQL + ["-d", DB_, "-f", M82], capture_output=True, text=True)
check("0082 aplica de novo sem erro (idempotente)", "ok", "ok" if r.returncode == 0 else r.stderr[-300:])
check("0082: importar_arquivo alterada uma vez só", "1", q(DB_, "select (length(d) - length(replace(d, '0082: em montagem', ''))) / length('0082: em montagem') from (select pg_get_functiondef('importar_arquivo'::regproc) d) z"))
check("0082: gravar e fechar do ADVBOX com a trava, uma vez só", "1|1",
      "|".join(q(DB_, f"select (length(d) - length(replace(d, '0082: uma leitura', ''))) / length('0082: uma leitura') from (select pg_get_functiondef('{f}'::regproc) d) z")
               for f in ("advbox_tarefas_gravar", "advbox_tarefas_fechar")))
lote_ant = q(DB_, "select lote_id from v_lote_atual")
check("Índice por tarefa criado", "1", q(DB_, "select count(*) from pg_indexes where indexname = 'linhas_importadas_tarefa_lote_idx'"))

# ------------------------------------------------------------------ mesma fotografia nos dois: resultado igual
nova = foto(5)
lote_a = importar(DA, nova, "nova")
lote_b = int(q(DB_, "select importacao_lote_abrir('2027-01-05 18:00-03', 'teste')", servico=True))
importar(DB_, nova[:200], "nova", lote_b)
check("Durante a montagem a base atual continua a anterior (lote em montagem não vale)", lote_ant, q(DB_, "select lote_id from v_lote_atual"))
check("Durante a montagem as telas mostram a fotografia anterior inteira", q(DA, f"select count(*) from linhas_importadas where lote_id = {lote_ant} and situacao = 'valida'"),
      q(DB_, "set request.jwt.claims = '{\"role\":\"service_role\"}'; select count(*) from v_tarefas_atuais"))
recusa("Fechar com partes faltando: recusado, nada muda", DB_, f"select importacao_lote_fechar({lote_b}, {len(nova)})",
       f"Fotografia incompleta (lote {lote_b}): 200 de {len(nova)} linhas", servico=True)
check("Depois da recusa a base atual continua a anterior", lote_ant, q(DB_, "select lote_id from v_lote_atual"))
check("Processos só entram no fechamento (lote em montagem)", "0",
      q(DB_, f"select count(*) from processos where cnj in (select normalizar_cnj(processo_cnj) from linhas_importadas where lote_id = {lote_b})"))
importar(DB_, nova[200:], "nova200", lote_b)
r = json.loads(q(DB_, f"select importacao_lote_fechar({lote_b}, {len(nova)})", servico=True))
check("Fechar com todas as partes: lote liberado", f"{lote_b}|{len(nova)}|4", f"{r['lote_id']}|{r['linhas']}|{r['partes']}")
check("Depois do fechamento o lote novo é a base atual", str(lote_b), q(DB_, "select lote_id from v_lote_atual"))
check("Fechar de novo não faz nada", "True", json.loads(q(DB_, f"select importacao_lote_fechar({lote_b}, 1)", servico=True)).get("ja_fechado"))
check("Mesmo número de lote nos dois caminhos", str(lote_a), str(lote_b))

COLS = "chave_dedupe || '|' || tipo || '|' || coalesce(tarefa_id::text,'') || '|' || coalesce(valor_anterior::text,'') || '|' || coalesce(valor_novo::text,'') || '|' || classificacao || '|' || coalesce(estado_trava,'')"
ev = {d: q(d, f"select count(*) || '|' || md5(string_agg({COLS}, ',' order by chave_dedupe)) from eventos where tipo <> 'importacao'") for d in (DA, DB_)}
check("Eventos da comparação iguais nos dois caminhos (mesma quantidade e conteúdo)", ev[DA], ev[DB_])
check("A fotografia nova gerou eventos de comparação (o teste exercita a comparação)", "True",
      int(q(DB_, f"select count(*) from eventos e join linhas_importadas l on l.id = e.linha_id where l.lote_id = {lote_b} and e.origem = 'comparacao_importacoes'")) > 10)
lin = {d: q(d, f"select md5(string_agg(coalesce(tarefa_id::text,'-') || metodo_vinculo, ',' order by numero_linha, importacao_id)) from linhas_importadas where lote_id = {lote_a}") for d in (DA, DB_)}
check("Vínculo de cada linha com a tarefa igual nos dois caminhos", lin[DA], lin[DB_])
pr = {d: q(d, "select count(*) || '|' || md5(string_agg(cnj, ',' order by cnj)) from processos") for d in (DA, DB_)}
check("Processos registrados iguais nos dois caminhos (B no fechamento)", pr[DA], pr[DB_])
tv = {d: q(d, "set request.jwt.claims = '{\"role\":\"service_role\"}'; select count(*) || '|' || md5(string_agg(linha_id::text, ',' order by linha_id)) from v_tarefas_atuais") for d in (DA, DB_)}
check("Base atual igual nos dois caminhos depois do fechamento", tv[DA], tv[DB_])

# lote abandonado (função interrompida no meio): nunca vira base, e a próxima fotografia inteira vale
lote_x = int(q(DB_, "select importacao_lote_abrir(now(), 'interrompida')", servico=True))
importar(DB_, foto(6)[:100], "interrompida", lote_x)
check("Fotografia interrompida não vira base atual", str(lote_b), q(DB_, "select lote_id from v_lote_atual"))
lote_y = int(q(DB_, "select importacao_lote_abrir(now(), 'seguinte')", servico=True))
importar(DB_, foto(6), "seguinte", lote_y); q(DB_, f"select importacao_lote_fechar({lote_y}, {len(foto(6))})", servico=True)
check("A fotografia inteira seguinte vira a base atual (passa por cima da interrompida)", str(lote_y), q(DB_, "select lote_id from v_lote_atual"))

# importação do Excel pelo painel (sem lote em montagem): continua igual
excel = [linha(9000 + i, "20/01/2027", cnj=CNJ(2000 + i)) for i in range(30)]
lote_e = importar(DB_, excel, "excel do painel", bloco=1000)
check("Excel pelo painel: vira a base atual na hora, como antes", str(lote_e), q(DB_, "select lote_id from v_lote_atual"))
check("Excel pelo painel: processos registrados na hora, como antes", "30",
      q(DB_, f"select count(*) from processos where cnj in (select normalizar_cnj(processo_cnj) from linhas_importadas where lote_id = {lote_e})"))

# permissões
for f, a in (("importacao_lote_abrir", "now(), null"), ("importacao_lote_fechar", f"{lote_y}, 1"),
             ("advbox_leitura_iniciar", "now()"), ("advbox_leitura_liberar", "now()")):
    recusa(f"Colaborador não usa {f}", DB_, f"select {f}({a})", "Somente", uid=COLAB)
recusa("_advbox_leitura_tomar fechada ao usuário", DB_, "select _advbox_leitura_tomar(now())", "permission denied", uid=ADMIN)

# ------------------------------------------------------------------ uma leitura do ADVBOX por vez
POST = lambda i: json.dumps([{"id": 800000 + i, "date": "2027-01-10 00:00:00", "users": [{"name": "COLAB FICTICIO 1", "completed": ""}], "lawsuits_id": None}])
TA, TB, TC = "2027-01-10 16:30:00-03", "2027-01-10 16:31:00-03", "2027-01-10 17:00:00-03"
check("Leitura A começa", "True", json.loads(q(DB_, f"select advbox_leitura_iniciar('{TA}')", servico=True))["ok"])
recusa("Leitura B, ao mesmo tempo, é recusada já no início", DB_, f"select advbox_leitura_iniciar('{TB}')",
       "Outra leitura das tarefas do ADVBOX está em andamento (começou às 16:30)", servico=True)
recusa("Leitura B (advbox-sync antiga, sem iniciar) não grava", DB_, f"select advbox_tarefas_gravar('{TB}', '{POST(2)}')", "Outra leitura", servico=True)
recusa("Leitura B não fecha (não apaga o que A gravou)", DB_, f"select advbox_tarefas_fechar('{TB}')", "Outra leitura", servico=True)
q(DB_, f"select advbox_tarefas_gravar('{TA}', '{POST(1)}')", servico=True)
r = json.loads(q(DB_, f"select advbox_tarefas_fechar('{TA}')", servico=True))
check("Leitura A grava e fecha; retrato só com o que A leu", "1", r["total"])
check("O fechamento libera a vaga", "0", q(DB_, "select count(*) from advbox_leitura_tarefas"))
q(DB_, f"select advbox_tarefas_gravar('{TB}', '{POST(2)}')", servico=True)
vaga = q(DB_, "select count(*) from advbox_leitura_tarefas")
total = json.loads(q(DB_, f"select advbox_tarefas_fechar('{TB}')", servico=True))["total"]
check("Sem leitura em andamento, a advbox-sync antiga (sem iniciar) continua funcionando (toma a vaga ao gravar)", "1|1", f"{vaga}|{total}")
q(DB_, f"select advbox_leitura_iniciar('{TC}')", servico=True)
check("Em erro, a função libera a vaga", "True", json.loads(q(DB_, f"select advbox_leitura_liberar('{TC}')", servico=True))["liberada"])
q(DB_, f"select advbox_leitura_iniciar('{TA}')", servico=True)
q(DB_, "update advbox_leitura_tarefas set desde = now() - interval '16 minutes' where true")
check("Vaga presa há mais de 15 minutos (função interrompida) pode ser tomada", "True", json.loads(q(DB_, f"select advbox_leitura_iniciar('{TC}')", servico=True))["ok"])
check("Liberar com o carimbo de outra leitura não solta a vaga", "False", json.loads(q(DB_, f"select advbox_leitura_liberar('{TA}')", servico=True))["liberada"])
q(DB_, f"select advbox_leitura_liberar('{TC}')", servico=True)

# ------------------------------------------------------------------ tempo com histórico do tamanho do real (40 fotos de 6.000 linhas)
q(DB_, """insert into colaboradores (nome_advbox) select 'COLAB CARGA ' || g from generate_series(1,60) g on conflict do nothing;
  create temporary table _carga_ini as select coalesce(max(id), 0) m from tarefas;
  insert into tarefas (chave_identificacao, metodo) select 'E:' || md5('carga'||g), 'chave_estavel' from generate_series(1,5437) g;
  insert into tarefas (chave_identificacao, metodo, atlas_id, advbox_id) select 'AT:' || u, 'atlas_id', u::uuid, u
    from (select md5('carga-a'||g)::uuid::text u from generate_series(1,563) g) z;
  do $$ declare lo bigint; im bigint; v_ini bigint := (select m from _carga_ini); begin
    for k in 1..40 loop
      insert into lotes_importacao (data_exportacao) values (now() - ((41-k) || ' days')::interval) returning id into lo;
      insert into importacoes (lote_id, nome_arquivo, hash_arquivo, status) values (lo, 'carga '||k, md5('c'||k)||md5('d'||k), 'concluida') returning id into im;
      insert into linhas_importadas (importacao_id, lote_id, numero_linha, dados_brutos, hash_linha, situacao, tarefa_id, metodo_vinculo, data_agenda, pf_tarefa, responsavel_id, observacoes, chave_estavel)
      select im, lo, row_number() over (), case when t.atlas_id is not null then jsonb_build_object('_atlas_id', t.atlas_id) else '{}'::jsonb end, md5(k||'|'||t.id), 'valida',
             t.id, t.metodo, current_date + (t.id % 30)::int, current_date + (t.id % 30)::int + 3, (select id from colaboradores where nome_advbox = 'COLAB CARGA ' || (1 + t.id % 60)),
             'Observação fictícia ' || t.id, substr(t.chave_identificacao, 3)
        from tarefas t where t.id > v_ini;
    end loop; end $$; analyze;""")
import uuid
carga = [linha(i, "15/01/2027", {"_atlas_id": str(uuid.UUID(hashlib.md5(f"carga-a{i + 1}".encode()).hexdigest()))}) for i in range(563)]
carga += [linha(60000 + i, "15/01/2027", {"_advbox_id": str(900000 + i)}) for i in range(5700)]
check("Histórico de carga: mais de 240.000 linhas", "True", int(q(DB_, "select count(*) from linhas_importadas")) > 240000)
lote_c = int(q(DB_, "select importacao_lote_abrir(now(), 'carga')", servico=True))
tempos = []
for i in range(0, len(carga), 500):
    t0 = time.time(); importar(DB_, carga[i:i + 500], f"carga parte {i}", lote_c, bloco=500); tempos.append(time.time() - t0)
q(DB_, f"select importacao_lote_fechar({lote_c}, {len(carga)})", servico=True)
check(f"Carga: {len(tempos)} partes de 500 (563 Atlas + 5.700 ADVBOX novas), a mais lenta abaixo de 5 s (foi {max(tempos):.1f} s; antes da 0082, 34 s em blocos de 1.000)",
      "True", max(tempos) < 5)
check("Carga: fotografia inteira vira a base atual", f"{lote_c}|{len(carga)}", q(DB_, "select lote_id || '|' || linhas_validas from v_lote_atual"))

for d in (DA, DB_, BASE):
    if not os.environ.get("MANTER"): subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {d}"], capture_output=True)
w = max(len(n) for n, *_ in res)
for n, e, o, s in res: print(f"[{s}] {n}" + ("" if s == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
print(f"\n{sum(1 for *_, s in res if s == 'OK')}/{len(res)} verificações OK")
