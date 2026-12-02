"""Testes da 0076 (menu Financeiro: honorários contratuais por equipe e por membro).
Banco LOCAL, clientes e valores FICTÍCIOS. Nenhum teste toca o Supabase real."""
import json, subprocess, os
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
MIG = sorted(os.path.join(MIGDIR, f) for f in os.listdir(MIGDIR)); DB = "ctrl_etapa25"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; DIR = "00000000-0000-0000-0000-00000000000d"
LIDER = "00000000-0000-0000-0000-000000000005"; PETIC = "00000000-0000-0000-0000-00000000000c"

def run(sql, uid=None):
    pre = f"set role authenticated; set request.jwt.claim.sub = '{uid}';\n" if uid else ""
    p = subprocess.run(PSQL + ["-d", DB], input=pre + sql, capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def q(sql, uid=None):
    c, o, e = run(sql, uid)
    if c: raise RuntimeError(sql[:300] + "\n" + e)
    return o.split("\n")[-1] if o else o
def j(sql, uid=None): return json.loads(q(sql, uid))
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))
def erro(sql, uid=None):
    c, o, e = run(sql, uid)
    return "sem erro" if c == 0 else e
def lit(s): return "'" + s.replace("'", "''") + "'"

subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}", "-c", f"create database {DB}"], check=True, capture_output=True)
for f in [os.path.join(HERE, "00_stub_supabase_local.sql")] + MIG:
    r = subprocess.run(PSQL + ["-d", DB, "-f", f], capture_output=True, text=True)
    if os.path.basename(f) >= "0076": check(f"Migração aplica: {os.path.basename(f)}", "ok", "ok" if r.returncode == 0 else r.stderr.strip()[-300:])
    if r.returncode: raise SystemExit(r.stderr)

# ---------------------------------------------------------------- cenário fictício
q(f"""
insert into auth.users (id, email) select u::uuid, u || '@x.invalid' from unnest(array['{ADMIN}','{DIR}','{PETIC}',
  '00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000004','{LIDER}']) u;
insert into colaboradores (id, nome_advbox) overriding system value values (910,'LIDER PRIME'),(911,'ASSIST PRIME'),(920,'LIDER GOLD'),(921,'ASSIST GOLD'),
  (930,'LIDER CELESTE'),(931,'ASSIST CELESTE'),(940,'LIDER DELTA'),(941,'ASSIST DELTA'),(950,'LIDER EXITOS'),(951,'ASSIST EXITOS');
insert into perfis (user_id, papel, colaborador_id) values ('{ADMIN}','admin',null),('{DIR}','diretoria',null),('{PETIC}','colaborador',911),
  ('00000000-0000-0000-0000-000000000001','lider',910),('00000000-0000-0000-0000-000000000002','lider',920),
  ('00000000-0000-0000-0000-000000000003','lider',930),('00000000-0000-0000-0000-000000000004','lider',940),('{LIDER}','lider',950);
insert into lideres_equipes (user_id, equipe_id) values ('00000000-0000-0000-0000-000000000001',1),('00000000-0000-0000-0000-000000000002',2),
  ('00000000-0000-0000-0000-000000000003',3),('00000000-0000-0000-0000-000000000004',4),('{LIDER}',5);
insert into equipes_assistentes (equipe_id, colaborador_id) values (1,911),(2,921),(3,931),(4,941),(5,951);
insert into atlas_clientes (id, nome, codigo, nome_norm) select gen_random_uuid(), * from (values
  ('C910 - Fulano Teste - ALFA MIX DISTRIBUIDORA LTDA','C910','FULANO TESTE ALFA MIX DISTRIBUIDORA LTDA'),
  ('D916 - BELTRANO - CLUBE FICTICIO LTDA','D916','BELTRANO CLUBE FICTI CIO LTDA'),
  ('G961 - PADARIA GIRASSOL LTDA','G961','PADARIA GIRASSOL LTDA'),
  ('E900 - Oficina Andorinha','E900','OFICINA ANDORINHA'),
  ('Nayara - P913 - Confeccoes Beija Flor', null, 'NAYARA P913 CONFECCOES BEIJA FLOR'),
  ('D930 - VIDRACARIA HORIZONTE','D930','VIDRACARIA HORIZONTE'),
  ('P930 - VIDRACARIA HORIZONTE FILIAL','P930','VIDRACARIA HORIZONTE FILIAL'),
  ('G989 - P J COMERCIO DE GAS LTDA','G989','P J COMERCIO DE GAS LTDA'),
  ('D950 - AMANDA CAROLINA DA SILVA - ALLURE','D950','AMANDA CAROLINA DA SILVA ALLURE MODAS'),
  ('P983 - TECTERRA GEOTECNOLOGIAS E MEIO AMBIENTE','P983','TECTERRA GEOTECNOLOGIAS E MEIO AMBIENTE')) v;
""")
LINHAS = [
  {"codigo":"I910","cliente":"Alfa Mix Distribuidora Ltda - Fulano Teste","carteira":"Imperium","entrada":2000,"mensalidade":1000,"mensalidades_12m":12000,"data_formalizacao":"2026-05-18"},
  {"codigo":"I908","cliente":"Clube Fictício - Beltrano","carteira":"Imperium","entrada":1200,"mensalidade":600,"mensalidades_12m":7200,"data_formalizacao":"2026-06-10"},
  {"codigo":"A961","cliente":"Padaria Girassol Ltda","carteira":"Alfa","entrada":3000,"mensalidade":1500,"mensalidades_12m":18000,"data_formalizacao":"2026-10-20"},
  {"codigo":"E900","cliente":"Oficina Andorinha","carteira":"Exitos","entrada":1000,"mensalidade":500,"mensalidades_12m":6000,"entradas_aditivos":250,"data_formalizacao":"2026-11-15"},
  {"codigo":"I913","cliente":"Confecções Beija Flor","carteira":"Imperium","entrada":1500,"mensalidade":4500,"mensalidades_12m":54000,"data_formalizacao":"2026-05-25"},
  {"codigo":"X1","cliente":"Cliente desconhecido qualquer","carteira":"Prime 2","entrada":100,"mensalidade":100,"mensalidades_12m":1200,"data_formalizacao":"2026-09-11"},
  {"codigo":"D999","cliente":"Sem contrato anexado","carteira":"Delta","data_formalizacao":"2026-05-28","pendencias":["Ausência de elementos suficientes para o cálculo"]},
  {"codigo":"G989","cliente":"P & J Comércio de Gás - Amanda Carolina de Lima","carteira":"Gold","entrada":100,"mensalidade":100,"mensalidades_12m":1200,"data_formalizacao":"2026-11-23"},
  {"codigo":"D973","cliente":"Tektra Rastreamento, Telemetria e Meio Ambiente - Walter Eustáquio","carteira":"Delta","entrada":100,"mensalidade":100,"mensalidades_12m":1200,"data_formalizacao":"2026-07-10"},
  {"codigo":"C930","cliente":"Vidraçaria Horizonte","carteira":"Celeste","entrada":500,"mensalidade":500,"mensalidades_12m":6000,"extraordinarios":300,"data_formalizacao":"2026-07-01"},
]
JL = lit(json.dumps(LINHAS, ensure_ascii=False))

# ---------------------------------------------------------------- acesso
for nome, uid in [("Peticionador", PETIC), ("Líder", LIDER)]:
    for f in ["fin_resumo(2026)", "fin_contratos_listar()", f"fin_importar_contratos({JL},'planilha','motivo suficiente aqui')",
              "fin_definir_equipe(array[1::bigint],1,'motivo suficiente aqui')", "fin_confirmar_equipes(array[1::bigint],'motivo suficiente aqui')"]:
        check(f"{nome} recusado: {f.split('(')[0]}", True, "Acesso restrito à diretoria e ao administrador" in erro(f"select {f}", uid))
check("Tabela fin_contratos fechada para leitura direta", True, "permission denied" in erro("select * from fin_contratos", DIR))
check("Tabela fin_contratos fechada para escrita direta", True, "permission denied" in erro("update fin_contratos set equipe_id = 1 where true", ADMIN))
check("Função interna fechada (_fin_membros)", True, "permission denied" in erro("select * from _fin_membros()", ADMIN))
check("Anônimo sem acesso", True, "permission denied" in erro("set role anon; select fin_resumo(2026)"))

# ---------------------------------------------------------------- importação
check("Motivo curto recusado", True, "motivo" in erro(f"select fin_importar_contratos({JL},'planilha','curto')", DIR))
check("Código repetido recusado", True, "repetidos" in erro("""select fin_importar_contratos('[{"codigo":"A","cliente":"x","data_formalizacao":"2026-01-01"},{"codigo":"A","cliente":"y","data_formalizacao":"2026-01-01"}]','planilha','carga de teste com repetição')""", DIR))
r = j(f"select fin_importar_contratos({JL},'planilha','Carga inicial do levantamento (teste)')", DIR)
check("Diretoria importa: 10 novos", "10|0", f"{r['novos']}|{r['atualizados']}")
row = lambda cod: q(f"select concat_ws('|', coalesce(e.nome,'-'), coalesce(c.equipe_origem,'-'), case when c.equipe_confirmada then 'true' else 'false' end, coalesce(c.atlas_codigo,'-')) from fin_contratos c left join equipes e on e.id=c.equipe_id where codigo='{cod}'")
check("Imperium com mesmo número no Atlas (C910) -> Celeste, a confirmar", "Celeste|atlas|false|C910", row("I910"))
check("Imperium achado pelo nome (D916) -> Delta", "Delta|atlas|false|D916", row("I908"))
check("Alfa -> Gold pelo Atlas (G961)", "Gold|atlas|false|G961", row("A961"))
check("Contrato e Atlas concordam: já confirmada (\"Exitos\" = \"Êxitos\")", "Êxitos|contrato_atlas|true|E900", row("E900"))
check("Código dentro do nome no Atlas (P913) -> Prime", "Prime|atlas|false|P913", row("I913"))
check("Prime 2 sem cadastro no Atlas: sem equipe", "-|-|false|-", row("X1"))
check("Cálculo pendente: equipe do contrato, sem total", "Delta|contrato|false|-|null",
      row("D999") + "|" + q("select coalesce(total_12m::text,'null') from fin_contratos where codigo='D999'"))
check("Empate entre letras diferentes no Atlas (D930 × P930): fica a do contrato", "Celeste|contrato|false|-", row("C930"))
check("Mesmo código no Atlas sem palavra em comum vale (G989), e não o homônimo parcial (D950)", "Gold|contrato_atlas|true|G989", row("G989"))
check("Só 2 de 6 palavras em comum (\"meio ambiente\") não basta: fica a do contrato", "Delta|contrato|false|-", row("D973"))
check("Total 12 meses = entrada + aditivos + extraordinários + mensalidades", "7250.00|6800.00",
      q("select string_agg(total_12m::text,'|' order by codigo desc) from fin_contratos where codigo in ('E900','C930')"))
check("Registro da importação com os números", "10|10|0", q("select linhas||'|'||novos||'|'||atualizados from fin_importacoes"))
check("Registro da importação é imutável", True, "imutável" in erro("update fin_importacoes set linhas = 0 where true"))

# ---------------------------------------------------------------- resumo por equipe e por membro
r26 = j("select fin_resumo(2026)", ADMIN); r27 = j("select fin_resumo(2027)", ADMIN)
eq = lambda r, n: next(e for e in r["equipes"] if e["nome"] == n)
mb = lambda r, n: next(m for m in r["membros"] if m["nome"] == n)
ex = eq(r26, "Êxitos")
check("Êxitos 2026: nov = entrada + aditivo (1.250), dez = 1ª mensalidade (500)", "1250|500|1750", f"{ex['mensal'][10]:g}|{ex['mensal'][11]:g}|{ex['total']:g}")
check("Êxitos 2027: 11 mensalidades (5.500)", "5500", f"{eq(r27, 'Êxitos')['total']:g}")
check("2026 + 2027 = total contratado de todos os contratos", True,
      abs(r26["total"]["total"] + r27["total"]["total"] - float(q("select sum(total_12m) from fin_contratos"))) < 0.01)
check("Total contratado (12 meses) por equipe: Prime = I913", "55500", f"{eq(r26, 'Prime')['contratado_12m']:g}")
check("Membro sem divisão: líder vê o valor da equipe (R$ 1.750)", "1750|Líder", f"{mb(r26,'LIDER EXITOS')['total']:g}|{mb(r26,'LIDER EXITOS')['papel']}")
check("Membro sem divisão: assistente vê o mesmo valor, mês a mês", "1250|1750", f"{mb(r26,'ASSIST EXITOS')['mensal'][10]:g}|{mb(r26,'ASSIST EXITOS')['total']:g}")
check("Divisão entre membros marcada como pendente", "pendente", r26["divisao_membros"])
check("Membro sem campo de percentual", False, "percentual" in mb(r26, "LIDER EXITOS"))
sem = [e for e in r26["equipes"] if e["equipe_id"] is None]
check("Linha \"Sem equipe definida\" com o cliente sem equipe", "1|1300", f"{sem[0]['clientes']}|{sem[0]['contratado_12m']:g}" if sem else "ausente")
check("Contadores: a confirmar, sem equipe, cálculo pendente", "7|1|1", f"{r26['total']['a_confirmar']}|{r26['total']['sem_equipe']}|{r26['total']['calculo_pendente']}")
check("Anos com lançamentos", "[2026, 2027]", str(r26["anos"]))
check("Ano inválido recusado", True, "Ano inválido" in erro("select fin_resumo(1900)", ADMIN))

# ---------------------------------------------------------------- atualizar equipe do cliente
ids = lambda *c: "array[" + ",".join(q(f"select id from fin_contratos where codigo='{x}'") for x in c) + "]::bigint[]"
check("Definir equipe exige motivo", True, "motivo" in erro(f"select fin_definir_equipe({ids('X1')},1,'x')", DIR))
check("Equipe inexistente recusada", True, "inexistente" in erro(f"select fin_definir_equipe({ids('X1')},999,'Carteira Prime 2 incorporada')", DIR))
check("Definir equipe: 1 cliente", "1", q(f"select fin_definir_equipe({ids('X1')},1,'Carteira Prime 2 foi incorporada pela Prime')", DIR))
check("Cliente passa para a Prime (manual, confirmada)", "Prime|manual|true|-", row("X1"))
check("Confirmar sugestões em lote", "2", q(f"select fin_confirmar_equipes({ids('I910','I908')},'Conferido com a diretoria em reunião')", DIR))
check("Sem equipe (null) = volta para 'Sem equipe definida', não confirmada", "-|manual|false",
      q(f"select fin_definir_equipe({ids('D999')},null,'Cliente em análise pela diretoria')", DIR) and "|".join(row("D999").split("|")[:3]))
check("Auditoria da troca de equipe com motivo e usuário", True,
      int(q(f"select count(*) from auditoria_configuracao where tabela='fin_contratos' and operacao='UPDATE' and motivo is not null and usuario='{DIR}'")) >= 4)
r = j("select fin_resumo(2026)", DIR)
check("Valores acompanham a nova equipe (Prime recebe X1)", "56800", f"{eq(r, 'Prime')['contratado_12m']:g}")

# ---------------------------------------------------------------- reimportação
LINHAS[0]["mensalidade"] = 1100; LINHAS[0]["mensalidades_12m"] = 13200
r = j(f"select fin_importar_contratos({lit(json.dumps(LINHAS, ensure_ascii=False))},'planilha','Reimportação com valores revistos (teste)')", ADMIN)
check("Reimportação: 10 atualizados", "0|10", f"{r['novos']}|{r['atualizados']}")
check("Reimportação muda valores e mantém a equipe confirmada", "1100.00|Celeste|atlas|true|C910",
      q("select mensalidade from fin_contratos where codigo='I910'") + "|" + row("I910"))
check("Reimportação não desfaz a equipe manual", "Prime|manual|true|-", row("X1"))
check("Reimportação refaz a sugestão de quem não foi confirmado", "Delta|contrato|false", "|".join(row("D999").split("|")[:3]))

# ---------------------------------------------------------------- listagens do painel
lst = j("select fin_contratos_listar()", DIR)
check("Lista 10 contratos e 6 equipes", "10|6", f"{len(lst['contratos'])}|{len(lst['equipes'])}")
c = next(x for x in lst["contratos"] if x["codigo"] == "I910")
check("Carteira extinta sinalizada (Imperium) e existente não (Celeste)", "True|False",
      f"{c['carteira_extinta']}|{next(x for x in lst['contratos'] if x['codigo']=='C930')['carteira_extinta']}")
check("Membros: 5 equipes × 2 (Negociações sem membros no teste)", "10", len(j("select fin_resumo(2026)", ADMIN)["membros"]))
check("Funções de divisão não existem", "0", q("select count(*) from pg_proc where proname in ('fin_definir_participacoes','fin_membros_listar')"))

ok = sum(1 for x in res if x[3] == "OK")
for n, e, o, s in res:
    if s != "OK": print(f"FALHA: {n}\n  esperado: {e}\n  obtido:   {o}")
print(f"\n{ok}/{len(res)} verificações OK")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}"], capture_output=True)
raise SystemExit(0 if ok == len(res) else 1)
