# Etapa 36 — Fotografia da base só vale inteira; uma leitura do ADVBOX por vez (27/12/2026, migração 0082)

## Os erros reais

1. **Lote 59 pela metade (27/12/2026).** Com "Tarefas do ADVBOX na base do painel" ligado, a fotografia da base passou a ter cerca de 6.300 linhas: 563 do Atlas e as do ADVBOX. A importação vai em partes. A parte 2 estourou o tempo limite do banco, e o lote 59 ficou como base atual só com a parte 1: 563 Atlas + 437 ADVBOX.
2. **Duas leituras do ADVBOX ao mesmo tempo (21/12/2026).** O fechamento de uma leitura apaga do retrato o que não veio nela. Quando duas leituras rodaram juntas, o fechamento de uma apagou o que a outra tinha gravado.

## A causa da lentidão

Para cada linha, a importação procura a última linha da mesma tarefa em lotes anteriores, para comparar data, prazo e responsável. Não havia índice por tarefa. Quando a tarefa não tem histórico, a busca varre o histórico inteiro, linha por linha. É o caso das tarefas do ADVBOX que entram na base pela primeira vez.

Reproduzido no banco local, com dados fictícios (40 fotografias de 6.000 linhas = 240.000 linhas de histórico):

| | parte 1 | parte 2 | parte mais lenta |
|---|---|---|---|
| Antes (blocos de 1.000) | 16 s | **34 s** (acima do limite de 30 s) | 34 s |
| Com o índice (blocos de 1.000) | 1,7 s | 1,8 s | 2,7 s |
| Com o índice (blocos de 500, como ficou) | 0,6 s | 0,6 s | 1,7 s |

A função de comparação não mudou: o resultado é o mesmo, só mais rápido. O teste compara os eventos gerados com e sem a 0082, e eles saem iguais.

## O que mudou

- **Índice** `linhas_importadas_tarefa_lote_idx` (tarefa, lote, linha), só nas linhas válidas.
- **Blocos de 500** na `atlas-sync` (sincronização e fim do expediente) e na `advbox-sync` (fotografia depois de "Ler tarefas"). Antes eram de 1.000.
- **Fotografia inteira:**
  1. a função abre o lote "em montagem" (`importacao_lote_abrir`);
  2. manda as partes nele;
  3. no fim, chama `importacao_lote_fechar`, que confere se o total de linhas é o enviado e só então libera o lote.
  - Lote em montagem nunca é a base atual (`v_lote_atual`).
  - Se uma parte falhar, ou se a função for interrompida, a base continua a fotografia anterior, inteira. A mensagem de erro diz isso.
  - A próxima fotografia inteira passa por cima da que ficou pela metade.
- **No fechamento:** a unificação pelo ID do ADVBOX e o registro de processos olham o lote todo, por isso passaram a rodar no fechamento. Antes rodavam a cada parte, com o lote ainda incompleto.
- **Importação do Excel pelo painel:** não muda. O lote vale na hora, como antes.
- **Uma leitura do ADVBOX por vez:**
  - `advbox_leitura_tarefas` guarda a leitura em andamento;
  - a `advbox-sync` toma a vaga (`advbox_leitura_iniciar`) antes de ler o ADVBOX. Outra leitura é recusada logo, antes de ler, com "Outra leitura das tarefas do ADVBOX está em andamento (começou às HH:MM)";
  - gravar e fechar só aceitam a leitura que tem a vaga. Assim, mesmo a `advbox-sync` antiga fica protegida;
  - o fechamento libera a vaga. Em erro, a função libera (`advbox_leitura_liberar`). Se a função for interrompida, a vaga vence sozinha em 15 minutos.
- **Compatibilidade:** se as funções novas forem publicadas antes da 0082, elas funcionam como antes; as funções do banco que não existem são tratadas como ausentes.

## Para entrar em uso

1. Aplicar a **0082** no SQL Editor. Ela cria um índice numa tabela grande; pode levar alguns segundos.
2. Publicar a **`atlas-sync`** e a **`advbox-sync`**.
3. Rodar uma sincronização. A fotografia nova, inteira, passa a ser a base atual no lugar do lote 59.
4. Conferir:
   ```sql
   select l.id, l.em_montagem, l.fechado_em, count(li.*) as linhas,
          count(li.*) filter (where li.dados_brutos ? '_atlas_id') as atlas,
          count(li.*) filter (where li.dados_brutos ? '_advbox_id') as advbox
     from lotes_importacao l join linhas_importadas li on li.lote_id = l.id
    where l.id >= 59 group by l.id order by l.id;
   select * from v_lote_atual;
   ```

## Testes automatizados (dados fictícios; nenhum toca o Supabase real)

| Suíte | Verificações |
|---|---|
| `tests/test_etapa36_fotografia.py`: base atual durante a montagem; fechamento recusado com partes faltando; eventos, vínculos, processos e base iguais aos do caminho antigo; fotografia interrompida; Excel pelo painel; permissões; uma leitura por vez (inclusive a função antiga e a vaga vencida); tempo com 240.000 linhas de histórico | 41 |
| `tests/advbox/testar_leitura_tarefas.mjs`: vaga antes de ler, recusa sem ler, liberação no erro, banco sem a 0082, fotografia em partes de 500 e sem fechamento quando uma parte falha | 23 |
| `tests/atlas/testar_edge.js`: sincronização em partes de 500, fechada e só então base atual | 27 |

**Teste real (27/12/2026, controladoria):** a 0082 segurou a base (o lote 60 ficou em montagem e não virou base), mas a `advbox-sync` parou por tempo (150 s) na parte 7 de 13. Correção na Etapa 37 (`docs/ETAPA37_MONTAGEM_NO_BANCO.md`, 0083).
