"""Testes da 0074 (cadastro no Atlas pela API do ADVBOX em partes, 02/12/2026) e das migrações 0066–0073 da Dara
(rodam sobre as do repositório). Banco LOCAL, dados FICTÍCIOS: 3.000 processos, metade com 3 clientes (> 5.000 linhas)."""
import json, subprocess, os
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
MIG = sorted(os.path.join(MIGDIR, f) for f in os.listdir(MIGDIR)); DB = "ctrl_etapa23"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; COLAB = "00000000-0000-0000-0000-00000000000c"

def run(sql, uid=None):
    pre = f"set role authenticated; set request.jwt.claim.sub = '{uid}';\n" if uid else ""
    p = subprocess.run(PSQL + ["-d", DB], input=pre + sql, capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def q(sql, uid=None):
    c, o, e = run(sql, uid)
    if c: raise RuntimeError(sql[:300] + "\n" + e)
    return o.split("\n")[-1] if o else o
J = lambda sql, uid=ADMIN: json.loads(q(sql, uid))
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))
def recusa(n, sql, uid, trecho):
    c, o, e = run(sql, uid); check(n, f"recusado ({trecho})", f"recusado ({trecho})" if c and trecho in e else f"aceito/outro: {(o or e)[:200]}")

subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}", "-c", f"create database {DB}"], check=True, capture_output=True)
for f in [os.path.join(HERE, "00_stub_supabase_local.sql")] + MIG:
    r = subprocess.run(PSQL + ["-d", DB, "-f", f], capture_output=True, text=True)
    check(f"Migração aplica: {os.path.basename(f)}", "ok", "ok" if r.returncode == 0 else r.stderr.strip()[-200:]) if os.path.basename(f) >= "0066" else None
    if r.returncode: raise SystemExit(r.stderr)
q(f"""insert into colaboradores(nome_advbox, origem) values ('OUTRO','administrativo');
  insert into auth.users (id, email) values ('{ADMIN}','admin@x.invalid'),('{COLAB}','c@x.invalid');
  insert into perfis values ('{ADMIN}','admin',null),('{COLAB}','colaborador',(select id from colaboradores where nome_advbox='OUTRO'));
  -- 3.000 processos fictícios com CNJ válido; metade tem 3 clientes (pessoa + duas empresas)
  insert into advbox_processos (id, cnj, process_number, tipo, grupo, clientes, dados)
  select g, x.cnj, x.cnj, 'AÇÃO REVISIONAL', 'BANCÁRIO',
         case when g % 2 = 0 then jsonb_build_array(jsonb_build_object('name','C' || g || ' - CLIENTE ' || g,'identification','000.000.000-' || lpad((g%100)::text,2,'0')),
                                                   jsonb_build_object('name','EMPRESA A ' || g),jsonb_build_object('name','EMPRESA B ' || g))
              else jsonb_build_array(jsonb_build_object('name','C' || g || ' - CLIENTE ' || g)) end, '{{}}'
    from generate_series(1, 3000) g
    cross join lateral (select lpad(g::text,7,'0') || '-' || lpad((98 - ((lpad(g::text,7,'0') || '2026813002400')::numeric % 97))::text,2,'0') || '.2026.8.13.0024' cnj) x;""")
check("Base fictícia: 3.000 processos válidos", "3000", q("select count(*) from advbox_processos where cnj_digito_valido(cnj)"))
check("Do jeito da 0072 seriam 6.000 linhas", "6000", q("select count(*) from advbox_processos p cross join lateral jsonb_array_elements(p.clientes) c"))
recusa("O erro real se repete com o envio de uma vez só (0072)", """select atlas_cadastro_importar((select jsonb_agg(jsonb_build_object('Nome do cliente', c->>'name', 'Número do processo', p.process_number))
    from advbox_processos p cross join lateral jsonb_array_elements(p.clientes) c), 'teste', true)""", ADMIN, "No máximo 5.000 linhas por envio")
check("0074: uma linha por processo", "3000", q("select count(*) from _advbox_linhas_cadastro()"))

# por partes (como a advbox-sync nova)
partes, inicio, tot = 0, 0, {"novos": 0, "atualizados": 0}
while inicio is not None:
    r = J(f"select advbox_processos_para_cadastro({inicio}, 1000)")
    partes += 1; tot["novos"] += r["novos"]; tot["atualizados"] += r["atualizados"]
    inicio = None if r["final"] else r["proximo"]
check("Em partes: 3 partes de até 1.000 processos", "3", partes)
check("Em partes: 3.000 processos novos no cadastro, nenhum repetido", "3000|0", f"{tot['novos']}|{tot['atualizados']}")
check("Processo com 3 clientes guarda os 3 (não ficou dividido entre partes)", "3",
      q("select cardinality(string_to_array(cliente_advbox, ';')) from atlas_cadastro where cnj = (select cnj from advbox_processos where id = 998)"))
check("CPF citado entre parênteses vira documento do cliente", "True",
      q("select cardinality(docs) > 0 from atlas_cadastro where cnj = (select cnj from advbox_processos where id = 998)") in ("t", "True"))
check("A última parte fica registrada no histórico (processos 2001 a 3000)", "1", q("select count(*) from atlas_cadastro_eventos where tipo = 'importacao' and (detalhe->>'da_carteira') is not null and detalhe->>'arquivo' like '%2001 a 3000%'"))

# versão antiga (sem parâmetros), usada pela advbox-sync de 01/12: agora não dá mais o erro
r = J("select advbox_processos_para_cadastro()")
check("Versão sem parâmetros: faz as 3 partes sozinha, sem o erro de 5.000 linhas", "3|3000|0|3000", f"{r['partes']}|{r['total_processos']}|{r['novos']}|{r['atualizados']}")
check("Reenvio não duplica nada", "3000", q("select count(*) from atlas_cadastro where origem = 'advbox'"))

recusa("Peticionador não envia ao cadastro", "select advbox_processos_para_cadastro(0, 1000)", COLAB, "Somente a controladoria")
recusa("Função interna fechada ao usuário", "select * from _advbox_linhas_cadastro()", ADMIN, "permission denied")
recusa("Parte fora do intervalo", "select advbox_processos_para_cadastro(5000, 1000)", ADMIN, "Parte fora do intervalo")
c, o, e = run("set role anon; select wf_fluxos_por_origem('cnj', array['1'])")
check("wf_fluxos_por_origem fechada para quem não fez login (anon)", "recusado", "recusado" if c and "permission denied" in e else f"aceito/outro: {(o or e)[:150]}")

for n_, e, o, s_ in res: print(f"[{s_}] {n_}" + ("" if s_ == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
falhas = sum(1 for r in res if r[3] != "OK"); print(f"\n{len(res) - falhas}/{len(res)} verificações OK")
if not os.environ.get("MANTER"): subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database {DB}"], capture_output=True)
raise SystemExit(1 if falhas else 0)
