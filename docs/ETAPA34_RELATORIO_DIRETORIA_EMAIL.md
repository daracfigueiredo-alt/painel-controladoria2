# Etapa 34 — Rascunho diário dos relatórios para a diretoria (27/12/2026)

## O pedido

Os 4 relatórios da Visão geral (Etapa 33, migração 0078) vão por e-mail à diretoria de segunda a sexta:

1. produtividade diária;
2. prazos em aberto;
3. prazos fatais do dia seguinte;
4. cumprimento dos prazos fatais do dia.

A ferramenta **rascunha** esses e-mails sozinha às 17h, de segunda a sexta, na conta **mayra.gomes.oecadv@gmail.com**. Ela nunca envia: a controladoria abre o rascunho, confere e clica em Enviar.

## Como funciona

- **Script do Google** (`integracoes/apps_script/relatorio_diretoria.gs`), na conta mayra.gomes.oecadv@gmail.com:
  - roda de segunda a sexta às 17h, horário de Brasília. O Google executa dentro da hora escolhida, entre 17h00 e 17h59;
  - pede o conteúdo à Edge Function `relatorio-diretoria`;
  - cria o rascunho no Gmail já com os destinatários e as 4 planilhas anexas;
  - marca a conversa com "Controladoria/Relatório diretoria";
  - não cria outro rascunho se já houver um rascunho, ou um e-mail enviado nos últimos 10 dias, com o mesmo assunto.
- **Edge Function `relatorio-diretoria`** (Verify JWT ligado, como as outras):
  - só responde com o segredo `RELATORIO_DIRETORIA_SECRET`;
  - lê os dados por `relatorio_diretoria_dados` com a chave de serviço;
  - monta o e-mail com `relatorio_email.js`;
  - registra no log de integração, origem `relatorio_diretoria`: rascunho criado, dia sem rascunho e erro.
- **Banco (0079):**
  - `relatorio_diretoria_dados(dia, anterior)` devolve os destinatários, se é dia de rascunho e os mesmos dados da Visão geral (`visao_geral_relatorio`);
  - só a rotina automática e a controladoria chamam essa função.

## O e-mail

**Desde a 0080 (27/12/2026), Atlas e ADVBOX vêm em rascunhos separados.** Saem dois rascunhos por dia, um com as tarefas do Atlas Gestor e outro com as do ADVBOX; os dois sistemas nunca aparecem no mesmo relatório. Se um sistema não tiver nenhuma tarefa no relatório, por exemplo o ADVBOX ainda sem leitura pela API, o rascunho dele não é criado.

- **Assunto:** "Relatórios diários da controladoria — Atlas Gestor — 23/12/2026" e "Relatórios diários da controladoria — ADVBOX — 23/12/2026".
- **Corpo:** os 4 relatórios, cada um com:
  - os números do dia;
  - as tabelas **Por equipe** e **Por colaborador**;
  - as tarefas em destaque, agrupadas por equipe e colaborador, com link para a tarefa no Atlas:
    - 1: as concluídas;
    - 2: as vencidas e as que vencem no dia;
    - 3: as pendentes;
    - 4: as não cumpridas, com a justificativa ou "Sem justificativa".
- **Planilhas anexas:** as 4 planilhas (CSV) de cada sistema, iguais às do botão "Baixar planilha" do painel e com todas as tarefas; o nome traz o sistema (`produtividade_atlas_2026-12-23.csv`, `produtividade_advbox_2026-12-23.csv`).
- **Limite do corpo:** cada lista mostra no máximo 50 tarefas (parâmetro `relatorio_diretoria_max_linhas`); o resto fica só na planilha. Assim o e-mail fica abaixo do limite em que o Gmail corta a mensagem (102 KB). Com 3.000 tarefas por relatório, o corpo ficou em 47 KB.
- **Horário do retrato:** às 17h o dia ainda não acabou, e o e-mail avisa: "Retrato do dia até as 17:xx". O que for concluído depois aparece na Visão geral do painel, que pode ser impressa ou baixada a qualquer hora.

## Parâmetros (Configurações › Parâmetros, com motivo)

| Parâmetro | Começa com | Para que serve |
|---|---|---|
| `relatorio_diretoria_destinatarios` | os 3 e-mails da diretoria (de `acessos_previstos`), **provisório** | "Para" do rascunho |
| `relatorio_diretoria_copia` | vazio | "Cc" do rascunho |
| `relatorio_diretoria_modo` | `"unico"`, **provisório** | `"unico"` = um e-mail por sistema com os 4 relatórios; `"separados"` = um e-mail por relatório e por sistema (até 8) |
| `relatorio_diretoria_ativo` | `true` | `false` suspende os rascunhos sem mexer no script |
| `relatorio_diretoria_max_linhas` | `50` | tarefas por lista no corpo do e-mail |
| `relatorio_diretoria_pular_feriados` | `true` | não rascunha em feriado nacional |

- **Dias sem rascunho:** sábado, domingo e feriado nacional do calendário.
- **Recesso forense:** não impede o rascunho, porque o escritório trabalha nele. A regra de dia útil dos prazos trata o recesso como não útil, por isso ela não é usada aqui.

## Passo a passo da instalação (controladoria)

1. **Aplicar a migração** `supabase/migrations/0079_relatorio_diretoria_email.sql` no SQL Editor. A 0078 já precisa estar aplicada.
2. **Gerar o segredo.** No SQL Editor, rode:

   ```sql
   select encode(extensions.gen_random_bytes(32), 'hex');
   ```

   Copie o resultado, que tem 64 letras e números.
3. **Guardar o segredo.** Em Edge Functions › Secrets › Add new secret:
   - Name: `RELATORIO_DIRETORIA_SECRET`;
   - Value: o valor copiado.

   Depois, clique em Save.
4. **Publicar a função.** Em Edge Functions, crie a função com o nome `relatorio-diretoria` e cole os dois arquivos da pasta `supabase/functions/relatorio-diretoria/`:
   - `index.ts`;
   - `relatorio_email.js`.

   Deixe o Verify JWT ligado.
5. **Criar o script.** Entre em https://script.google.com **com a conta mayra.gomes.oecadv@gmail.com**.
   - Clique em Novo projeto e dê o nome "Relatório diretoria".
   - Apague o conteúdo, cole o arquivo `integracoes/apps_script/relatorio_diretoria.gs` e clique em Salvar.
6. **Guardar o segredo no script.** Clique na engrenagem (Configurações do projeto) › Propriedades do script › Adicionar propriedade:
   - Propriedade: `RELATORIO_SECRET`;
   - Valor: o mesmo valor do passo 2.
7. **Testar.** No editor, escolha `testarConexao` e clique em Executar.
   - O aviso "app não verificado" é esperado, porque o script é da própria conta: clique em Avançado › Acessar.
   - O registro de execução deve mostrar "Conexão com o sistema da controladoria funcionando."
8. **Conferir os destinatários** em Configurações › Parâmetros (`relatorio_diretoria_destinatarios` e `relatorio_diretoria_modo`) e confirmá-los.
9. **Primeiro rascunho à mão:** escolha `rascunharAgora` e clique em Executar. O rascunho aparece na pasta Rascunhos do Gmail. Confira o conteúdo e **apague o rascunho** se não for enviar.
10. **Agendar:** escolha `instalarAgendamento` e clique em Executar. A partir daí, sai um rascunho de segunda a sexta às 17h.

**Outras funções do script:**
- `rascunharDia('2026-12-23')`: rascunho de um dia passado;
- `diagnosticoSegredo()`: mostra só o tamanho e o início do resumo do segredo, para comparar com a função quando ela recusar.

## Testes automatizados (dados fictícios; nenhum toca o Supabase real nem o Gmail)

| Suíte | Verificações |
|---|---|
| `tests/test_etapa34_relatorio_diretoria.py` (banco local, com as tarefas fictícias do `test_visao_geral.py`): parâmetros, dias de rascunho, feriado, recesso, dia anterior, permissões, destinatários, desligado; inclui o gerador do e-mail com os dados do banco | 20 |
| `tests/relatorio_diretoria/testar_email.js` (Node): corpo, planilhas, escape, modo separados, limite e tamanho com 3.000 tarefas, aviso do retrato | 21 com o banco / 11 sozinho |
| `tests/relatorio_diretoria/testar_script.js` (Node, Gmail simulado): rascunho, nunca envia, sábado, feriado, não repete, dia à mão, segredo errado, agendamento às 17h | 13 |
| `tests/relatorio_diretoria/testar_funcao.mjs` (Node 22 ou Deno, banco simulado): dia de rascunho, forçar, desligado, sem destinatário | 6 |

## Layout refeito (28/12/2026)

A controladoria refez o visual do e-mail e publicou a função `relatorio-diretoria` no Supabase (versão 4; a versão 3, do mesmo dia, foi substituída). Só o `relatorio_email.js` mudou; o `index.ts` é o mesmo.

- **Visual sem `<style>`:** todo o visual vai em atributos e em estilos dentro das células, porque o Gmail descarta o `<style>` quando o rascunho é aberto e enviado.
- **Topo:** painel com um número por relatório (no e-mail único).
- **Números de cada relatório:** numa linha só.
- **Resumo:** uma tabela "Por equipe e colaborador", com uma faixa por equipe e o total no fim. Antes eram duas tabelas.
- **Listas:**
  - por colaborador, numa tabela só;
  - tarefas iguais juntas numa linha, com a quantidade;
  - nomes e tarefas em caixa normal (as planilhas continuam como no sistema);
  - se não couber, até N linhas por colaborador, com aviso de que a lista completa está na planilha.
- **Tamanho:** o corpo diminui sozinho até caber em 95 KB, porque o Gmail corta acima de cerca de 102 KB. Os prazos têm prioridade: primeiro encolhe a lista de tarefas concluídas (até 1 linha por colaborador), depois as listas de prazos e, por último, tira a de concluídas.
- **Coluna "Sistema":** sai quando o e-mail traz um sistema só.

Os testes automatizados foram ajustados aos textos novos: `testar_email.js` 11/11 e `test_etapa34_relatorio_diretoria.py` 21/21.

**Teste real:** ainda não feito. Será registrado aqui depois do passo 9.
