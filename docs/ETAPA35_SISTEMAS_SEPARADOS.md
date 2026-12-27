# Etapa 35 — Atlas e ADVBOX separados nas telas (27/12/2026, migração 0080)

## O pedido

"Em todos os menus, é necessário que as informações do ADVBOX sejam separadas do Atlas. Elas não podem aparecer no mesmo relatório. Deve existir um campo que selecione qual sistema deve ser apresentado na tela."

## Como ficou no painel

| Tela | Sistema |
|---|---|
| Visão geral (os 4 relatórios e os indicadores recolhidos) | campo **Sistema** |
| Indicadores por colaborador | campo **Sistema** |
| Prazos em risco | campo **Sistema** |
| Reagendamentos | campo **Sistema** |
| Tratativa | campo **Sistema** |
| Painel da diretoria | sempre **Atlas Gestor**: o painel é todo do Atlas (produtividade, double check Webjur × Atlas, solicitações) |
| Grupo Atlas Gestor (Minha pauta, Workflows, Solicitações, Sincronização, Cadastro de processos) | sempre **Atlas Gestor** |
| Grupo ADVBOX (API, Importação do Excel, Double check ADVBOX) | já eram só do ADVBOX; sem mudança |
| Publicações e intimações, Audiências, Documentos do cliente, Financeiro, Administração | não são tarefas de um dos dois sistemas; sem mudança |

- **O campo "Sistema"** é o primeiro da barra de filtros e tem só duas opções, Atlas Gestor e ADVBOX, sem "Todos". A tela abre no Atlas Gestor.
- **A escolha fica guardada** no navegador e vale ao trocar de tela.
- **Trocar o sistema redesenha a tela inteira**, inclusive o bloco "Relatório gerencial". Os filtros e o dia escolhido na Visão geral continuam os mesmos.
- **Planilhas:** as da Visão geral trazem o sistema no nome (`cumprimento_prazos_fatais_atlas_2026-12-16.csv`).
- **Produtividade:** saíram as colunas "No Atlas" e "No ADVBOX", que perderam o sentido.

## Como funciona no banco

- **Cabeçalho `x-sistema`:** o painel manda `atlas` ou `advbox` em cada pedido de dados (`/rest/v1/`). As chamadas às Edge Functions não levam o cabeçalho.
- **`sistema_painel()`:** lê o cabeçalho (o PostgREST o entrega em `request.headers`). **Sem cabeçalho, nada muda**: extensão, rotinas agendadas, double check e Edge Functions continuam vendo tudo, como antes.
- **Origem de cada registro:**
  - linha da base com `_atlas_id` (gravada pela sincronização do Atlas) = Atlas;
  - tarefa com `atlas_id` = Atlas;
  - o resto = ADVBOX: exportação do Excel, linha da API do ADVBOX e retrato da API (`advbox_tarefas_cache`).
- **Filtram:**
  - `v_tarefas_atuais` e tudo o que sai dela: alertas, prazos em risco, tratativa, indicadores, pauta e relatório gerencial;
  - `v_reagendamentos`, `v_travas` e `v_tarefas_sem_linha_atual`;
  - os eventos de `indicadores_registros`;
  - a Visão geral (`_vg_tarefas`).
- **Acesso:** o cabeçalho só restringe o que a pessoa já podia ver; não amplia acesso nenhum.
- **E-mail da diretoria (0079):** a rotina escolhe o sistema por `controladoria.sistema` e gera um relatório de cada (ver `ETAPA34_RELATORIO_DIRETORIA_EMAIL.md`).
- **Se o navegador recusar o pedido com o cabeçalho:** o painel repete o pedido sem ele e mostra, ao lado do campo, o aviso "O filtro de sistema não pôde ser aplicado; os dados podem estar misturados". Isso não aconteceu nos testes locais, mas no Supabase real ainda precisa ser conferido.

## Cuidados

- **Reaplicar a 0078 depois da 0080** devolve a Visão geral sem o filtro. Se for preciso reaplicar a 0078, reaplique em seguida a 0079 e a 0080.
- **Desempenho:** com 60.000 eventos fictícios no banco local, os indicadores levaram 6,3 s sem escolha e 2,9 s com um sistema escolhido. Cada sistema traz menos dados, então a consulta fica mais rápida. No Supabase real, medir antes de dar por encerrado (limite de 30 s).
- **`tarefa_e_atlas`:** só diz se a tarefa é do Atlas, e só a quem tem perfil (sem perfil, responde "não"). Fica como exceção conhecida na auditoria (`test_etapa9.py`), como `tratativas_visiveis`.

## Testes automatizados (dados fictícios; nenhum toca o Supabase real)

| Suíte | Verificações |
|---|---|
| `tests/test_etapa35_sistemas.py` (banco local): cada visão e função com Atlas, com ADVBOX e sem escolha (Atlas + ADVBOX = o de antes, linha por linha); Visão geral; colaborador; sem perfil; valor desconhecido; rotina do e-mail; relatório gerencial | 21 |
| `tests/e2e/testar_indicadores.js` (Chromium, base do Excel do ADVBOX): telas conferidas com o ADVBOX; com o Atlas, nenhuma pendente | 33 |
| `tests/e2e/testar_visao_geral.js` (Chromium): campo Sistema, tela do Atlas sem nada do ADVBOX e vice-versa, dia mantido ao trocar, escolha guardada, planilha com o sistema no nome | 26 |
| `tests/test_etapa34_relatorio_diretoria.py` + `tests/relatorio_diretoria/testar_email.js`: um rascunho por sistema, sem tarefa do outro sistema no corpo nem nas planilhas | 21 + 31 |

**Comparação com o `main` sem a 0080:** todas as suítes do banco e os testes de tela deram o mesmo resultado, exceto os ajustados acima. Já falhavam antes, pela data de hoje ou por causa do ambiente: `test_etapa12` 22/27, `test_etapa22` 36/38, `test_calendario` 12/13, `testar_cnj` 13/15 e `testar_painel` 25/27.

**Teste real:** ainda não feito. Depois de aplicar a 0080 e publicar o painel, conferir no Supabase real que:
- o campo "Sistema" muda os números das telas;
- não aparece o aviso de filtro recusado.
