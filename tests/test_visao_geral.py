"""Testes da 0078 (Visão geral com os 4 relatórios diários, 23/12/2026). Banco LOCAL, dados FICTÍCIOS.
Tarefas do Atlas (pela conversão real da atlas-sync, mapear.js), do ADVBOX na base (mesma importação) e do ADVBOX
lido pela API que ainda não está na base (advbox_tarefas_cache). Dia de referência fixo: quarta, 16/12/2026."""
import json, subprocess, hashlib, os
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
MIG = sorted(os.path.join(MIGDIR, f) for f in os.listdir(MIGDIR)); DB = "ctrl_visao_geral"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; COLAB = "00000000-0000-0000-0000-00000000000c"
LIDER = "00000000-0000-0000-0000-0000000000d1"; DIR = "00000000-0000-0000-0000-0000000000d9"
U = {"ana": "11111111-1111-4111-8111-111111111111", "bruno": "22222222-2222-4222-8222-222222222222"}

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
lit = lambda o: "$J$" + json.dumps(o, ensure_ascii=False) + "$J$::jsonb"

subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}", "-c", f"create database {DB}"], check=True, capture_output=True)
for f in [os.path.join(HERE, "00_stub_supabase_local.sql")] + MIG:
    r = subprocess.run(PSQL + ["-d", DB, "-f", f], capture_output=True, text=True)
    if r.returncode: raise SystemExit(f + "\n" + r.stderr)
check("0078 aplica de novo sem erro (idempotente)", "0", subprocess.run(PSQL + ["-d", DB, "-f", os.path.join(MIGDIR, "0078_visao_geral_relatorios.sql")], capture_output=True).returncode)
# a reaplicação da 0078 devolve as funções dela; as migrações seguintes (0079, 0080…) são reaplicadas para voltar ao estado final
for f in [m for m in MIG if os.path.basename(m) > "0078_visao_geral_relatorios.sql"]:
    subprocess.run(PSQL + ["-d", DB, "-f", f], capture_output=True, check=True)

q(f"""insert into colaboradores (nome_advbox, origem, equipe_id, advbox_user_id) values
    ('ANA ADVOGADA','administrativo',(select id from equipes where nome='Celeste'), null),
    ('BRUNO ADVOGADO','administrativo',(select id from equipes where nome='Gold'), null),
    ('CAIO ADVBOX','administrativo',(select id from equipes where nome='Gold'), 501);
  insert into auth.users (id, email) values ('{ADMIN}','a@x.invalid'),('{COLAB}','c@x.invalid'),('{LIDER}','l@x.invalid'),('{DIR}','d@x.invalid');
  insert into perfis values ('{ADMIN}','admin',null), ('{COLAB}','colaborador',(select id from colaboradores where nome_advbox='ANA ADVOGADA')),
    ('{LIDER}','lider',null), ('{DIR}','diretoria',null);
  insert into lideres_equipes (user_id, equipe_id) values ('{LIDER}', (select id from equipes where nome='Gold'));""")

D = "2026-12-16"   # quarta
def resp(u, nome, concl=None): return {"user_id": U[u], "name": nome, "is_principal": True, "completed_at": concl}
def at(n, titulo, u, nome, fatal, status="todo", concl=None, due=None):
    return {"id": f"a0000000-0000-4000-8000-{n:012d}", "title": titulo, "description": "tarefa fictícia", "status": status,
            "due_date": due or fatal or D, "fatal_date": fatal, "assignees": [resp(u, nome, concl)]}
atlas = [
  at(1, "Contestação A1", "ana", "ANA ADVOGADA", D, "done", "2026-12-16T18:00:00Z"),          # cumprido no dia (15:00)
  at(2, "Recurso A2", "ana", "ANA ADVOGADA", D),                                              # em aberto no dia
  at(3, "Manifestação A3", "bruno", "BRUNO ADVOGADO", D, "done", "2026-12-17T13:00:00Z"),      # cumprido com atraso
  at(4, "Embargos A4", "bruno", "BRUNO ADVOGADO", "2026-12-17"),                               # PF do dia seguinte
  at(5, "Impugnação A5", "ana", "ANA ADVOGADA", "2026-12-14"),                                 # vencido em aberto
  at(6, "Petição simples A6", "bruno", "BRUNO ADVOGADO", None, "done", "2026-12-17T01:30:00Z"),# concluída 16/12 22:30 (Brasília), sem prazo
  at(7, "Réplica A7", "ana", "ANA ADVOGADA", "2026-12-21"),                                    # a vencer
]
nomes = {U["ana"]: "ANA ADVOGADA", U["bruno"]: "BRUNO ADVOGADO"}
linhas = json.loads(subprocess.run(["node", os.path.join(HERE, "atlas", "linhas_ficticias.mjs"), "json", json.dumps(nomes), json.dumps(atlas)],
                                   capture_output=True, text=True, check=True).stdout)
linhas = [l for l in linhas if l.get("_atlas_id", "").startswith("a0000000")]   # só as tarefas deste teste
def post(i, task, deadline, users, notes=""):
    return {"id": str(i), "task": task, "date": "2026-12-10 09:00:00", "date_deadline": deadline, "notes": notes,
            "created_at": "2026-12-01 10:00:00", "users": users, "lawsuit": {"process_number": "0000001-02.2026.8.13.0024"}}
caio = lambda concl="": {"id": "501", "name": "CAIO ADVBOX", "completed": concl}
p1 = post(9001, "Protocolo B1", D, [caio("2026-12-16 10:00:00")])                    # ADVBOX na base E no retrato: conta uma vez
p2 = post(9002, "Contrarrazões B2", "2026-12-17", [caio()])                           # só no retrato: PF do dia seguinte
p3 = post(9003, "Apelação B3", D, [{"id": "777", "name": "bruno advogado", "completed": ""}])   # nome sem acento/caixa diferente
p4 = post(9004, "Agravo B4", "2026-12-19", [caio()], "PF: 17/12/2026 conforme publicação")      # PF Judicial na observação vale
linha_b1 = J(f"select _advbox_post_para_linha({lit(p1)})", None)
todas = linhas + [linha_b1]
J(f"select atlas_mapear_usuarios({lit([{'id': U['ana'], 'name': 'ANA ADVOGADA'}, {'id': U['bruno'], 'name': 'BRUNO ADVOGADO'}])})")
J(f"select importar_arquivo('Atlas + ADVBOX visão geral','{hashlib.sha256(json.dumps(todas).encode()).hexdigest()}',{lit(todas)},null,now(),false)")
J(f"select advbox_tarefas_gravar(now(), {lit([p1, p2, p3, p4])})")

r = J(f"select visao_geral_relatorio('{D}')")
ch = lambda lista: sorted(x["compromisso"] for x in lista)
check("Fontes: Atlas e ADVBOX juntos, sem repetir a tarefa que está na base e no retrato", "7|4", f"{r['fontes']['atlas']}|{r['fontes']['advbox']}")
check("Dia seguinte de uma quarta = quinta", "2026-12-17|2026-12-17", f"{r['seguinte']['de']}|{r['seguinte']['ate']}")
check("1. Produtividade: concluídas no dia (Atlas e ADVBOX; 22:30 de Brasília conta no dia)", "['Contestação A1', 'Petição simples A6', 'Protocolo B1']", ch(r["produtividade"]))
check("1. Produtividade separada por equipe e colaborador", "[('Celeste', 'ANA ADVOGADA'), ('Gold', 'BRUNO ADVOGADO'), ('Gold', 'CAIO ADVBOX')]",
      sorted({(x["equipe"], x["responsavel"]) for x in r["produtividade"]}))
ab = {x["compromisso"]: x["situacao"] for x in r["em_aberto"]}
check("2. Prazos em aberto ao fim do dia (inclui o cumprido só depois)", "{'Agravo B4': 'a_vencer', 'Apelação B3': 'no_dia', 'Contrarrazões B2': 'a_vencer', "
      "'Embargos A4': 'a_vencer', 'Impugnação A5': 'vencido', 'Manifestação A3': 'no_dia', 'Recurso A2': 'no_dia', 'Réplica A7': 'a_vencer'}", dict(sorted(ab.items())))
check("2. Cada prazo com responsável e data", "True", all(x["responsavel"] and x["prazo_fatal"] for x in r["em_aberto"]))
check("ADVBOX pelo nome (sem ID ligado): responsável e equipe encontrados", "BRUNO ADVOGADO|Gold",
      next(f"{x['responsavel']}|{x['equipe']}" for x in r["em_aberto"] if x["compromisso"] == "Apelação B3"))
check("ADVBOX: PF Judicial da observação vale mais que o prazo da tarefa", "2026-12-17|PF Judicial",
      next(f"{x['prazo_fatal']}|{x['prazo_origem']}" for x in r["em_aberto"] if x["compromisso"] == "Agravo B4"))
check("3. Prazos fatais do dia seguinte, com responsável", "[('Agravo B4', 'CAIO ADVBOX'), ('Contrarrazões B2', 'CAIO ADVBOX'), ('Embargos A4', 'BRUNO ADVOGADO')]",
      sorted((x["compromisso"], x["responsavel"]) for x in r["pf_seguinte"]))
dd = {x["compromisso"]: x["situacao"] for x in r["pf_do_dia"]}
check("4. Cumprimento dos prazos fatais do dia", "{'Apelação B3': 'em_aberto', 'Contestação A1': 'cumprido', 'Manifestação A3': 'cumprido_atraso', "
      "'Protocolo B1': 'cumprido', 'Recurso A2': 'em_aberto'}", dict(sorted(dd.items())))
check("4. Em aberto sem justificativa registrada", "None", next(x["justificativa"] for x in r["pf_do_dia"] if x["compromisso"] == "Recurso A2"))
check("Link do Atlas na tarefa do Atlas", "True", next(x["link"] for x in r["pf_do_dia"] if x["compromisso"] == "Recurso A2").startswith("https://"))

# sexta -> inclui sábado, domingo e segunda
r2 = J("select visao_geral_relatorio('2026-12-18')")
check("Dia seguinte de uma sexta vai até segunda", "2026-12-19|2026-12-21", f"{r2['seguinte']['de']}|{r2['seguinte']['ate']}")
check("De sexta: PF de segunda entra (Agravo B4 tem PF Judicial em 17/12, fica fora)", "['Réplica A7']", ch(r2["pf_seguinte"]))

# filtros
check("Filtro por equipe (Gold)", "['Protocolo B1', 'Petição simples A6']".replace("'Protocolo B1', 'Petição simples A6'", "'Petição simples A6', 'Protocolo B1'"),
      ch(J(f"select visao_geral_relatorio('{D}', (select id from equipes where nome='Gold'))")["produtividade"]))
check("Filtro por colaborador", "['Contestação A1']",
      ch(J(f"select visao_geral_relatorio('{D}', null, (select id from colaboradores where nome_advbox='ANA ADVOGADA'))")["produtividade"]))

# visibilidade
rc = J(f"select visao_geral_relatorio('{D}')", COLAB)
check("Peticionador vê só as próprias tarefas", "{'ANA ADVOGADA'}", {x["responsavel"] for k in ("produtividade", "em_aberto", "pf_seguinte", "pf_do_dia") for x in rc[k]})
rl = J(f"select visao_geral_relatorio('{D}')", LIDER)
check("Líder vê só a equipe dele (Gold), Atlas e ADVBOX", "{'Gold'}|4|3", f"{ {x['equipe'] for x in rl['em_aberto']} }|{rl['fontes']['advbox']}|{rl['fontes']['atlas']}")
check("Diretoria vê tudo", "7|4", "{}|{}".format(*[J(f"select visao_geral_relatorio('{D}')", DIR)["fontes"][k] for k in ("atlas", "advbox")]))
recusa("Sem perfil: recusado", f"select visao_geral_relatorio('{D}')", "00000000-0000-0000-0000-0000000000ff", "Acesso restrito")
recusa("Função interna fechada ao usuário", "select * from _vg_tarefas()", ADMIN, "permission denied")
recusa("Tabela de justificativas sem acesso direto", "select * from prazo_justificativas", ADMIN, "permission denied")

# justificativas
chave = lambda nome: next(x["chave"] for x in r["pf_do_dia"] if x["compromisso"] == nome)
j = J(f"select prazo_justificar('{chave('Recurso A2')}', '{D}', 'Cliente não enviou os documentos a tempo')", COLAB)
check("Responsável registra a justificativa do próprio prazo", "Cliente não enviou os documentos a tempo|Registrada no painel|ANA ADVOGADA",
      f"{j['justificativa']['texto']}|{j['justificativa']['origem']}|{j['justificativa']['por']}")
check("Justificativa aparece no relatório", "Cliente não enviou os documentos a tempo",
      next(x["justificativa"]["texto"] for x in J(f"select visao_geral_relatorio('{D}')")["pf_do_dia"] if x["compromisso"] == "Recurso A2"))
recusa("Peticionador não justifica prazo de outro", f"select prazo_justificar('{chave('Manifestação A3')}', '{D}', 'tentativa indevida')", COLAB, "Prazo não encontrado")
recusa("Prazo cumprido não pede justificativa", f"select prazo_justificar('{chave('Contestação A1')}', '{D}', 'não precisa')", ADMIN, "foi cumprido")
recusa("Justificativa curta demais", f"select prazo_justificar('{chave('Recurso A2')}', '{D}', 'ok')", ADMIN, "pelo menos 5")
recusa("Data que não é o prazo fatal da tarefa", f"select prazo_justificar('{chave('Recurso A2')}', '2026-12-15', 'data errada aqui')", ADMIN, "Prazo não encontrado")
J(f"select prazo_justificar('{chave('Apelação B3')}', '{D}', 'Aguardando cálculo da contadoria')", LIDER)
check("Líder justifica prazo da equipe (tarefa do ADVBOX lida pela API)", "Aguardando cálculo da contadoria",
      next(x["justificativa"]["texto"] for x in J(f"select visao_geral_relatorio('{D}')")["pf_do_dia"] if x["compromisso"] == "Apelação B3"))
J(f"select prazo_justificar('{chave('Recurso A2')}', '{D}', 'Atualização: documentos chegaram às 17h')", ADMIN)
check("A mais recente vale (a anterior fica no histórico)", "Atualização: documentos chegaram às 17h|2",
      next(x["justificativa"]["texto"] for x in J(f"select visao_geral_relatorio('{D}')")["pf_do_dia"] if x["compromisso"] == "Recurso A2")
      + "|" + q(f"select count(*) from prazo_justificativas where chave = '{chave('Recurso A2')}'"))
recusa("Justificativa não pode ser alterada", "update prazo_justificativas set justificativa = 'outra' where true", None, "")
recusa("Justificativa não pode ser apagada", "delete from prazo_justificativas where true", None, "")
# pedido de reagendamento já existente vale como justificativa do atraso
tid = q("select tarefa_id from linhas_importadas where dados_brutos->>'_atlas_id' = 'a0000000-0000-4000-8000-000000000003' limit 1")
q(f"""insert into solicitacoes (tipo, status, solicitante, solicitante_papel, colaborador_id, dados, justificativa, exige_controladoria)
      values ('reagendamento','aguardando_lider','{LIDER}','lider',(select id from colaboradores where nome_advbox='BRUNO ADVOGADO'),
              jsonb_build_object('tarefa_id', {tid}), 'Audiência no mesmo dia; pedido reagendamento', false)""")
x = next(x for x in J(f"select visao_geral_relatorio('{D}')")["pf_do_dia"] if x["compromisso"] == "Manifestação A3")
check("Cumprido com atraso mostra o pedido de reagendamento como justificativa", "Audiência no mesmo dia; pedido reagendamento|Pedido de reagendamento (aguardando lider)",
      f"{x['justificativa']['texto']}|{x['justificativa']['origem']}")

# desempenho: 20.000 tarefas fictícias no retrato do ADVBOX
q("""insert into advbox_tarefas_cache (advbox_id, post, linha, pendente, visto_em)
     select (100000 + g)::text, '{}', jsonb_build_object('Compromisso','Fictícia '||g,'Destinatário','CAIO ADVBOX','Prazo fatal',
            to_char(date '2026-12-01' + (g % 40), 'DD/MM/YYYY'),'Data', '10/12/2026','Data Conclusão',
            case when g % 3 = 0 then '16/12/2026 11:00' else '' end,'Observações','','_advbox_responsaveis', jsonb_build_array(jsonb_build_object('id','501'))),
            g % 3 <> 0, now() from generate_series(1, 20000) g""")
c, o, e = run(f"\\timing on\nselect length(visao_geral_relatorio('{D}')::text);", ADMIN)
ms = float([l for l in o.split("\n") if l.startswith("Time:")][-1].split()[1])
check("20.000 tarefas do ADVBOX: relatório em menos de 10 s no banco local", "True", ms < 10000)
print(f"(tempo do relatório com 20.000 tarefas: {ms:.0f} ms)")

for n, e, o, s in res: print(f"[{s}] {n}" + ("" if s == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
falhas = sum(1 for x in res if x[3] != "OK"); print(f"\n{len(res) - falhas}/{len(res)} verificações OK")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}"], capture_output=True) if not os.environ.get("MANTER") else None
raise SystemExit(1 if falhas else 0)
