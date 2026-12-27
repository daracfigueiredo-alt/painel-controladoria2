"""Testes da 0080 (Atlas e ADVBOX separados nas telas do painel, 27/12/2026). Banco LOCAL, dados FICTÍCIOS.
Usa o banco do test_visao_geral.py (rodado aqui com MANTER=1): 7 tarefas do Atlas, 1 do ADVBOX na base e 3 só no retrato
da API do ADVBOX. O painel manda o cabeçalho x-sistema; aqui ele é simulado com request.headers, como o PostgREST faz."""
import json, subprocess, os, sys
PSQL = ["psql", "-h", os.environ.get("PGHOST", "/tmp"), "-p", os.environ.get("PGPORT", "5433"), "-U", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1"]
HERE = os.path.dirname(os.path.abspath(__file__)); MIGDIR = os.path.join(HERE, "..", "supabase", "migrations")
DB = "ctrl_visao_geral"; res = []
ADMIN = "00000000-0000-0000-0000-00000000000a"; COLAB = "00000000-0000-0000-0000-00000000000c"
D = "2026-12-16"

def run(sql, uid=ADMIN, sistema=None):
    pre = (f"set role authenticated; set request.jwt.claim.sub = '{uid}';\n" if uid else "") + \
          (f"set request.headers = '{{\"x-sistema\":\"{sistema}\"}}';\n" if sistema else "")
    p = subprocess.run(PSQL + ["-d", DB], input=pre + sql, capture_output=True, text=True)
    return p.returncode, p.stdout.strip(), p.stderr.strip()
def q(sql, uid=ADMIN, sistema=None):
    c, o, e = run(sql, uid, sistema)
    if c: raise RuntimeError(sql[:300] + "\n" + e)
    return o.split("\n")[-1] if o else o
def check(n, e, o): res.append((n, str(e), str(o), "OK" if str(e) == str(o) else "FALHA"))

p = subprocess.run([sys.executable, os.path.join(HERE, "test_visao_geral.py")], env={**os.environ, "MANTER": "1"}, capture_output=True, text=True)
check("Banco da Visão geral montado (test_visao_geral.py)", "0", p.returncode)
if p.returncode: print(p.stdout[-2000:], p.stderr[-2000:]); raise SystemExit(1)
check("0080 aplica de novo sem erro (idempotente)", "0",
      subprocess.run(PSQL + ["-d", DB, "-f", os.path.join(MIGDIR, "0080_sistema_atlas_advbox_separados.sql")], capture_output=True).returncode)
q("delete from advbox_tarefas_cache where advbox_id ~ '^1[0-9]{5}$'", None)

# eventos fictícios de reagendamento e de trava: um numa tarefa do Atlas, outro na tarefa do ADVBOX que está na base
q("""insert into eventos (chave_dedupe, tipo, precisao_ocorrido, origem, historico_recuperado, classificacao, tarefa_id, linha_id, ocorrido_em, justificativa, estado_trava)
     select 'teste0080-' || k || '-' || l.id, k, 'minuto', 'extensao', false, 'confirmado', l.tarefa_id, l.id, '2026-12-15 10:00-03', 'teste',
            case when k = 'tentativa_conclusao' then 'bloqueio_efetivo' end
       from (select id, tarefa_id, dados_brutos ? '_atlas_id' a, row_number() over (partition by dados_brutos ? '_atlas_id' order by id) n
               from linhas_importadas where situacao = 'valida' and lote_id = (select lote_id from v_lote_atual)) l
       cross join (values ('pedido_reagendamento'), ('tentativa_conclusao')) v(k)
      where l.n = 1""", None)

# ---------------------------------------------------------------- cada visão / função: Atlas + ADVBOX = tudo, sem misturar
ORIG = "public.tarefa_e_atlas(tarefa_id, linha_id)"
CASOS = [
  ("v_tarefas_atuais", "select count(*), count(*) filter (where " + ORIG + ") from v_tarefas_atuais"),
  ("v_alertas", "select count(*), count(*) filter (where " + ORIG + ") from v_alertas"),
  ("v_prazos_risco", "select count(*), count(*) filter (where " + ORIG + ") from v_prazos_risco"),
  ("v_tratativa", "select count(*), count(*) filter (where " + ORIG + ") from v_tratativa"),
  ("v_reagendamentos", "select count(*), count(*) filter (where " + ORIG + ") from v_reagendamentos"),
  ("v_travas", "select count(*), count(*) filter (where public.tarefa_e_atlas(tarefa_id, null)) from v_travas"),
  ("indicadores_registros", f"select count(*), count(*) filter (where {ORIG}) from indicadores_registros('2026-12-01','{D}')"),
]
for nome, sql in CASOS:
    tudo = q(sql); at = q(sql, sistema="atlas"); ab = q(sql, sistema="advbox")
    t, ta = map(int, tudo.split("|")); a, aa = map(int, at.split("|")); b, ba = map(int, ab.split("|"))
        # alertas: a única tarefa do ADVBOX na base já está concluída, então lá o ADVBOX tem 0 (sem alerta para filtrar)
    precisa_adv = nome not in ("v_alertas", "v_prazos_risco")
    check(f"{nome}: sem escolha = como antes; Atlas só Atlas; ADVBOX só ADVBOX; Atlas + ADVBOX = tudo" + ("" if precisa_adv else " (ADVBOX sem alerta)"),
          f"tem dados|{a}|0|{t}", f"{'tem dados' if t > 0 and a > 0 and (b > 0 or not precisa_adv) else f'faltam dados ({t}/{a}/{b})'}|{aa}|{ba}|{a + b}")

# conteúdo idêntico: sem escolha = união das duas escolhas (mesmas linhas, mesmos valores)
md5s = lambda sis: q("select coalesce(string_agg(md5(x::text), ',' order by md5(x::text)), '') from v_tarefas_atuais x", sistema=sis).split(",")
juntas = sorted(md5s("atlas") + md5s("advbox")); todas = sorted(md5s(None))
check("v_tarefas_atuais: linhas do Atlas + linhas do ADVBOX = linhas de antes (valores idênticos)", "True", juntas == todas)

# Visão geral
vg = {s: json.loads(q(f"select visao_geral_relatorio('{D}')", sistema=s)) for s in (None, "atlas", "advbox")}
check("Visão geral sem escolha: Atlas 7 e ADVBOX 4 juntos (como na 0078)", "7|4", f"{vg[None]['fontes']['atlas']}|{vg[None]['fontes']['advbox']}")
check("Visão geral com Atlas: só as 7 do Atlas", "7|0", f"{vg['atlas']['fontes']['atlas']}|{vg['atlas']['fontes']['advbox']}")
check("Visão geral com ADVBOX: só as 4 do ADVBOX (base + retrato da API)", "0|4", f"{vg['advbox']['fontes']['atlas']}|{vg['advbox']['fontes']['advbox']}")
lista = lambda r: [x["origem"] for k in ("produtividade", "em_aberto", "pf_seguinte", "pf_do_dia") for x in r[k]]
check("Visão geral: nenhuma tarefa do outro sistema em nenhum dos 4 relatórios", "{'Atlas'}|{'ADVBOX'}",
      f"{set(lista(vg['atlas']))}|{set(lista(vg['advbox']))}")
check("Visão geral: cada relatório de antes = Atlas + ADVBOX", "True",
      all(sorted(x["chave"] for x in vg[None][k]) == sorted(x["chave"] for x in vg["atlas"][k] + vg["advbox"][k])
          for k in ("produtividade", "em_aberto", "pf_seguinte", "pf_do_dia")))

# outros valores e perfis
check("Valor desconhecido no cabeçalho = sem filtro", q("select count(*) from v_tarefas_atuais"), q("select count(*) from v_tarefas_atuais", sistema="todos"))
check("Maiúsculas no cabeçalho valem", q("select count(*) from v_tarefas_atuais", sistema="atlas"), q("select count(*) from v_tarefas_atuais", sistema="ATLAS"))
col = {s: q("select count(*) from v_tarefas_atuais", COLAB, s) for s in (None, "atlas", "advbox")}
check("Colaborador: o cabeçalho só restringe o que ele já vê (Atlas + ADVBOX = o de antes)", col[None], int(col["atlas"]) + int(col["advbox"]))
check("Rotina do e-mail (controladoria.sistema) tem precedência e é desfeita no fim", "7|0|True",
      (lambda d: f"{d['relatorios'][0]['relatorio']['fontes']['atlas']}|{d['relatorios'][0]['relatorio']['fontes']['advbox']}|"
                 f"{q('select public.sistema_painel() is null', None) == 't'}")(json.loads(q(f"select relatorio_diretoria_dados('{D}')"))))
SEM = "00000000-0000-0000-0000-0000000000ee"
check("tarefa_e_atlas: com perfil diz a origem; sem perfil, falso", "t|f",
      (lambda t: q(f"select public.tarefa_e_atlas({t}, null)") + "|" + q(f"select public.tarefa_e_atlas({t}, null)", SEM))(
          q("select min(id) from tarefas where atlas_id is not null", None)))
rg = {s: json.loads(q(f"select relatorio_gerencial('prazos', '2026-12-01', '{D}')", sistema=s)) for s in (None, "atlas", "advbox")}
check("Relatório gerencial (Prazos em risco) responde nos três casos", "True", all(isinstance(rg[s], dict) for s in rg))

for n, e, o, s in res: print(f"[{s}] {n}" + ("" if s == "OK" else f"\n    esperado: {e}\n    obtido:   {o}"))
falhas = sum(1 for x in res if x[3] != "OK"); print(f"\n{len(res) - falhas}/{len(res)} verificações OK")
subprocess.run(PSQL + ["-d", "postgres", "-c", f"drop database if exists {DB}"], capture_output=True) if not os.environ.get("MANTER") else None
raise SystemExit(1 if falhas else 0)
