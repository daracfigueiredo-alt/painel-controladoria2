"""Testes da 0079 (rascunho diário do e-mail da diretoria, 27/12/2026). Banco LOCAL, dados FICTÍCIOS.
Usa o banco do test_visao_geral.py (rodado aqui com MANTER=1): mesmas tarefas fictícias do Atlas e do ADVBOX, dia 16/12/2026.
Depois monta o e-mail com o mesmo gerador da Edge Function (relatorio_email.js) e confere o conteúdo (Node)."""
import json, subprocess, os, sys
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
DB = "ctrl_visao_geral"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; COLAB = "00000000-0000-0000-0000-00000000000c"; DIR = "00000000-0000-0000-0000-0000000000d9"
SERVICO = "set request.jwt.claims = '{\"role\":\"service_role\"}';\n"

def run(sql, uid=None, servico=False, sistema=None):
    pre = (f"set role authenticated; set request.jwt.claim.sub = '{uid}';\n" if uid else "") + (SERVICO if servico else "") + \
          (f"set request.headers = '{{\"x-sistema\":\"{sistema}\"}}';\n" if sistema else "")
    p = subprocess.run(PSQL + ["-d", DB], input=pre + sql, capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def q(sql, uid=None, servico=False, sistema=None):
    c, o, e = run(sql, uid, servico, sistema)
    if c: raise RuntimeError(sql[:300] + "\n" + e)
    return o.split("\n")[-1] if o else o
J = lambda sql, uid=None, servico=True, sistema=None: json.loads(q(sql, uid, servico, sistema))
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))
def recusa(n, sql, uid, trecho):
    c, o, e = run(sql, uid); check(n, f"recusado ({trecho})", f"recusado ({trecho})" if c and trecho in e else f"aceito/outro: {(o or e)[:200]}")

# banco com as tarefas fictícias da Visão geral (inclui todas as migrações, a 0079 também)
p = subprocess.run([sys.executable, os.path.join(HERE, "test_visao_geral.py")], env={**os.environ, "MANTER": "1"}, capture_output=True, text=True)
check("Banco da Visão geral montado (test_visao_geral.py)", "0", p.returncode)
if p.returncode: print(p.stdout[-2000:], p.stderr[-2000:]); raise SystemExit(1)
check("0079 e 0080 aplicam de novo, em ordem, sem erro (idempotentes)", "0 0", " ".join(str(
      subprocess.run(PSQL + ["-d", DB, "-f", os.path.join(MIGDIR, m)], capture_output=True).returncode)
      for m in ("0079_relatorio_diretoria_email.sql", "0080_sistema_atlas_advbox_separados.sql")))
# tira as 20.000 tarefas do teste de desempenho para conferir o conteúdo
q("delete from advbox_tarefas_cache where advbox_id ~ '^1[0-9]{5}$'")

lin = subprocess.run(PSQL + ["-d", DB, "-c", "select chave, valor::text, confirmado from parametros where chave like 'relatorio_diretoria%' order by chave"],
                     capture_output=True, text=True).stdout.strip().split("\n")
par = {l.split("|")[0]: (l.split("|")[1], l.split("|")[2]) for l in lin}
check("Destinatários começam com a diretoria de acessos_previstos, provisórios",
      ('["anacaillauxoecadv@gmail.com", "barbaracastrooecadv@gmail.com", "marianacamiloadv@gmail.com"]', "f"),
      (json.dumps(sorted(json.loads(par["relatorio_diretoria_destinatarios"][0]))), par["relatorio_diretoria_destinatarios"][1]))
check("Modo começa em um e-mail único (provisório); ligado; 50 tarefas por lista; pula feriado",
      "('\"unico\"', 'f')|true|50|true", f"{par['relatorio_diretoria_modo']}|{par['relatorio_diretoria_ativo'][0]}|{par['relatorio_diretoria_max_linhas'][0]}|{par['relatorio_diretoria_pular_feriados'][0]}")

d = J("select relatorio_diretoria_dados('2026-12-16')")
va = J("select visao_geral_relatorio('2026-12-16')", sistema="atlas"); vb = J("select visao_geral_relatorio('2026-12-16')", sistema="advbox")
check("Quarta 16/12: dia de rascunho, para a diretoria, modo único", "True|None|3|unico|50", f"{d['rascunhar']}|{d['motivo']}|{len(d['para'])}|{d['modo']}|{d['max_linhas']}")
sem = lambda r: {k: x for k, x in r.items() if k != "gerado_em"}
check("0080: um relatório por sistema, Atlas e ADVBOX separados", "['Atlas Gestor', 'ADVBOX']|7 0|0 4",
      f"{[x['sistema'] for x in d['relatorios']]}|{d['relatorios'][0]['relatorio']['fontes']['atlas']} {d['relatorios'][0]['relatorio']['fontes']['advbox']}|"
      f"{d['relatorios'][1]['relatorio']['fontes']['atlas']} {d['relatorios'][1]['relatorio']['fontes']['advbox']}")
check("Dados de cada sistema = os da Visão geral com o mesmo sistema escolhido", "True True",
      f"{sem(d['relatorios'][0]['relatorio']) == sem(va)} {sem(d['relatorios'][1]['relatorio']) == sem(vb)}")
check("Sábado: sem rascunho", "False|Sábado ou domingo: sem rascunho.", "{rascunhar}|{motivo}".format(**J("select relatorio_diretoria_dados('2026-12-19')")))
check("Natal (feriado nacional, sexta): sem rascunho", "False|Feriado nacional: sem rascunho.", "{rascunhar}|{motivo}".format(**J("select relatorio_diretoria_dados('2026-12-25')")))
check("Recesso forense (21/12, segunda) NÃO impede o rascunho", "True", J("select relatorio_diretoria_dados('2026-12-21')")["rascunhar"])
check("'Dia anterior' a partir da segunda 21/12 = sexta 18/12", "2026-12-18", J("select relatorio_diretoria_dados('2026-12-21', true)")["dia"])
check("'Dia anterior' a partir do sábado 26/12 pula o Natal = quinta 24/12", "2026-12-24", J("select relatorio_diretoria_dados('2026-12-26', true)")["dia"])

recusa("Colaborador não lê os dados do e-mail", "select relatorio_diretoria_dados('2026-12-16')", COLAB, "Somente a controladoria")
recusa("Diretoria não chama a rotina (recebe o e-mail)", "select relatorio_diretoria_dados('2026-12-16')", DIR, "Somente a controladoria")
check("Controladoria logada lê (para conferir)", "True", J("select relatorio_diretoria_dados('2026-12-16')", ADMIN, False)["rascunhar"])
recusa("Funções internas fechadas ao usuário", "select _rd_emails('relatorio_diretoria_destinatarios')", ADMIN, "permission denied")
recusa("Dia futuro recusado", "select relatorio_diretoria_dados(hoje_brasilia() + 1)", ADMIN, "Dia inválido")

# destinatários: e-mails inválidos e repetidos saem; desligado; sem destinatário
q("""update parametros set valor = '["Diretoria@Exemplo.invalid", "diretoria@exemplo.invalid", "sem-arroba", "", "outra@exemplo.invalid"]' where chave = 'relatorio_diretoria_destinatarios';
     update parametros set valor = '["copia@exemplo.invalid"]' where chave = 'relatorio_diretoria_copia'""")
d2 = J("select relatorio_diretoria_dados('2026-12-16')")
check("Destinatários: minúsculas, sem repetidos nem inválidos; cópia", "['diretoria@exemplo.invalid', 'outra@exemplo.invalid']|['copia@exemplo.invalid']", f"{d2['para']}|{d2['copia']}")
q("update parametros set valor = '[]' where chave = 'relatorio_diretoria_destinatarios'")
check("Sem destinatário: sem rascunho", "False|Nenhum destinatário válido em relatorio_diretoria_destinatarios.", "{rascunhar}|{motivo}".format(**J("select relatorio_diretoria_dados('2026-12-16')")))
q("update parametros set valor = '[\"diretoria@exemplo.invalid\"]' where chave = 'relatorio_diretoria_destinatarios'; update parametros set valor = 'false' where chave = 'relatorio_diretoria_ativo'")
check("Desligado: sem rascunho", "False|Rascunho diário desligado (parâmetro relatorio_diretoria_ativo).", "{rascunhar}|{motivo}".format(**J("select relatorio_diretoria_dados('2026-12-16')")))
q("update parametros set valor = 'true' where chave = 'relatorio_diretoria_ativo'")

# e-mail montado pelo gerador da Edge Function, com os dados reais deste banco fictício
d = J("select relatorio_diretoria_dados('2026-12-16')")
arq = os.path.join(HERE, "relatorio_diretoria", "_dados_teste.json")
os.makedirs(os.path.dirname(arq), exist_ok=True); json.dump(d, open(arq, "w"), ensure_ascii=False)
p = subprocess.run(["node", os.path.join(HERE, "relatorio_diretoria", "testar_email.js"), arq], capture_output=True, text=True)
print(p.stdout.strip()); os.remove(arq)
check("Gerador do e-mail (testar_email.js) com os dados do banco", "0", p.returncode)

for n, e, o, s in res: print(f"[{s}] {n}" + ("" if s == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
falhas = sum(1 for x in res if x[3] != "OK"); print(f"\n{len(res) - falhas}/{len(res)} verificações OK")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}"], capture_output=True) if not os.environ.get("MANTER") else None
raise SystemExit(1 if falhas else 0)
