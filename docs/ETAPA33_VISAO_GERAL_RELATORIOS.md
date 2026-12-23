# Etapa 33 — Visão geral com os 4 relatórios do dia (23/12/2026)

Pedido da controladoria (23/12/2026): o menu **Visão geral** passa a mostrar quatro relatórios. Cada um pode ser impresso, salvo em PDF ou baixado como planilha. Todos separam as informações por equipe e por colaborador. Os dados vêm do **Atlas e do ADVBOX**.

Arquivos:
- `supabase/migrations/0078_visao_geral_relatorios.sql`
- `painel/js/visao_geral.js`
- estilos no fim de `painel/css/painel.css`

## Os 4 relatórios

| # | Relatório | O que entra |
|---|---|---|
| 1 | Produtividade diária | Tarefas com data de conclusão no dia, no horário de Brasília. |
| 2 | Prazos em aberto | Prazos fatais sem conclusão até o fim do dia, com responsável e data. A situação de cada um é "vencido", "vence no dia" ou "a vencer". A lista mostra primeiro os vencidos e os do dia; o seletor mostra também os a vencer. |
| 3 | Prazos fatais do dia seguinte | Todos os prazos fatais do dia seguinte, pendentes ou já concluídos, com o responsável. Se o dia escolhido é sexta, entram sábado, domingo e segunda. |
| 4 | Cumprimento dos prazos fatais do dia | Os prazos fatais do dia, em três situações: **cumprido** (concluído até o dia), **cumprido com atraso** (concluído depois) e **em aberto**. Os não cumpridos aparecem em destaque, com a justificativa e o responsável. |

Cada relatório tem:
- os números do dia;
- uma tabela **por equipe** e outra **por colaborador**;
- a lista de cada tarefa, separada por equipe e, dentro dela, por colaborador;
- **Imprimir / PDF**, que imprime só aquele relatório;
- **Baixar planilha (CSV)**, que abre no Excel.

O botão **Imprimir relatório completo** imprime os quatro de uma vez.

Os indicadores que a tela mostrava antes continuam no fim da página, recolhidos em "Outros indicadores (período, como antes)".

## De onde vêm os dados

A função interna `_vg_tarefas()` junta duas fontes:
- **a base atual**: tarefas do Atlas pela `atlas-sync` e, com a opção "Tarefas do ADVBOX na base" ligada, também as do ADVBOX;
- **o retrato do ADVBOX lido pela API** (`advbox_tarefas_cache`) que ainda não está na base.

Uma tarefa nunca é contada duas vezes: o ID do ADVBOX é a chave.

| Campo | Regra |
|---|---|
| Prazo fatal | PF Judicial: no Atlas, o prazo fatal dele; no ADVBOX, a anotação "PF:" das Observações, a mesma regra da importação. Sem PF Judicial, vale o "Prazo fatal" da tarefa. |
| Responsável no Atlas | O responsável principal. |
| Responsável no ADVBOX | O primeiro da tarefa. É ligado ao colaborador pelo ID do ADVBOX; sem ele, pelo nome. |
| Equipe | A equipe do colaborador. Quem não tem equipe aparece em "Sem equipe". |

**Dia passado:** vale o retrato de agora. "Em aberto" quer dizer "sem conclusão até o fim daquele dia".

## Justificativa do prazo não cumprido

Vale a mais recente entre três fontes:
1. a registrada na própria tela ("Registrar justificativa"), na tabela `prazo_justificativas`. A tabela é imutável: uma justificativa nova não apaga a anterior, que fica no histórico;
2. um pedido de reagendamento (`solicitacoes`) da tarefa;
3. uma exceção de D-4 ou um pedido de reagendamento registrado como evento.

Quem pode registrar a justificativa: a controladoria, a diretoria, o líder da equipe e o próprio responsável. A função é `prazo_justificar(chave, prazo, texto)`, com texto de 5 a 2.000 caracteres. Prazo cumprido não aceita justificativa.

## Quem vê o quê

A regra é a mesma das tarefas:
- **controladoria e diretoria:** veem tudo;
- **líder:** vê a sua equipe;
- **peticionador:** vê as próprias tarefas.

O filtro de equipe e colaborador aparece para a controladoria, a diretoria e os líderes.

## Testes

Todos usam o banco local, com dados fictícios.

- **`tests/test_visao_geral.py`: 35/35.** Cobre Atlas pela conversão real da `atlas-sync`, ADVBOX na base, ADVBOX só no retrato da API, a tarefa que está nas duas fontes (contada uma vez), os quatro relatórios, a sexta-feira, os filtros, a visibilidade, as justificativas e a imutabilidade. Com 20.000 tarefas fictícias do ADVBOX, o relatório leva cerca de 1,4 s.
- **`tests/e2e/testar_visao_geral.js`: 19/19.** Testa a tela no Chromium: os números, os resumos por colaborador, a planilha, a impressão de um relatório só, a justificativa registrada pelo peticionador, o líder e o celular.

Os testes que já existiam foram ajustados à tela nova:
- `tests/e2e/testar_indicadores.js` (32/32): agora abre os indicadores de antes, recolhidos;
- `tests/test_etapa9.py` (36/36): as duas funções novas entraram na lista das abertas ao peticionador.

**Aplicação no Supabase:** é a controladoria que aplica a 0078 pelo SQL Editor. Ainda não há teste real.
