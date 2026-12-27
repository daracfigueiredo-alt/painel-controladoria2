# Etapa 37 — Fotografia da base montada no banco, em chamadas curtas (27/12/2026, migração 0083)

## O erro real (27/12/2026, depois da 0082 e das funções novas)

Medido pela controladoria no banco de homologação:

- a `advbox-sync` parou por **WallClockTime** (150 s, o limite da Edge Function) na **parte 7 de 13** da fotografia;
- o lote 60 ficou "em montagem" e não virou base, como a 0082 previa;
- o lote 59, que estava pela metade, continuou como base atual;
- leitura do ADVBOX e retrato: **75 s**;
- `importar_arquivo`: **de 6 a 15 s** por parte de 500 linhas;
- a consulta do vínculo sem remetente (0033), sozinha: **7,3 s**;
- `advbox_tarefas_gravar`: **de 9 a 14 s** por 2.000 tarefas. O `service_role` não tem tempo limite próprio e herda os **8 s** do `authenticator`. Por isso a rotina automática das 16:30 falharia.

## O que mudou

1. **Vínculo sem remetente (0033) só quando há linha candidata.** A consulta varre o histórico inteiro, mas só serve a linhas do Excel do ADVBOX (método `chave_estavel`) sem tarefa conhecida. As linhas do Atlas (`atlas_id`) e da API do ADVBOX (`advbox_id`) nunca são candidatas. Agora o trecho só roda se existir pelo menos uma linha candidata. O resultado não muda; o teste compara.
2. **Comparação com a importação anterior.** Para cada linha, as tarefas unificadas eram procuradas percorrendo a tabela de tarefas inteira. Agora a busca usa os índices. O conjunto encontrado é o mesmo, e os eventos saem iguais no teste.
3. **Montagem no banco.**
   1. A Edge Function abre o lote (0082).
   2. Ela carrega as linhas no banco, sem processar: `importacao_lote_carregar`, até 2.000 por chamada, em menos de 1 s cada.
   3. Ela chama `importacao_lote_processar` várias vezes. Cada chamada importa partes de 500 por até 4 s e devolve a resposta. A última fecha o lote, que só então vira a base atual.
   - Se a função ficar sem tempo, ela responde com aviso. A rotina **`controladoria_lotes_montagem`** (pg_cron, a cada minuto, só age quando há lote carregado à espera) termina e fecha o lote em um ou dois minutos.
     - Para a sincronização do Atlas, a rotina também registra o "em andamento" (0058).
     - Se uma parte der erro, ela tenta até 5 vezes e grava o erro no log de integração (origem `sistema`, operação `montagem_fotografia`) e em `lotes_importacao.montagem_erro`.
   - Partes já importadas não se repetem: o nome e o hash são fixos por lote e parte.
   - Se duas chamadas processarem o mesmo lote, a segunda responde "ocupado" e espera.
   - Até o fechamento, a base atual continua a anterior.
4. **Leitura separada da fotografia.**
   - Na `advbox-sync`, a ação `tarefas` agora só lê o ADVBOX e grava o retrato. Com "Tarefas do ADVBOX na base" ligado, ela responde `base_pendente`.
   - O painel (botão "Ler tarefas") chama em seguida a ação nova **`fotografia`**, que monta a base.
   - Se a fotografia falhar, a mensagem diz que as tarefas foram lidas e que a base atual continua a anterior.
5. **Retrato em partes de 500** (antes 2.000) em `advbox_tarefas_gravar`.
6. **`service_role` com tempo limite de 60 s** (`alter role service_role set statement_timeout = '60s'`, seguido de `notify pgrst, 'reload config'`). Se o Supabase não deixar mudar o papel, a migração só avisa e segue. As partes menores já ficam abaixo dos 8 s.
7. **Compatibilidade:**
   - funções novas com o banco sem a 0083: mandam as partes de 500 como na 0082. Exceção: a ação `fotografia` não existe antes da 0083, por isso a 0083 vem primeiro;
   - banco sem a 0082: como antes.

## Medidas no banco local (dados fictícios, não é teste real)

Parte de 500 linhas do ADVBOX pela API, histórico de 246.000 linhas:

| | 11.700 tarefas | 61.700 tarefas |
|---|---|---|
| Com a 0082 | 1,8 s | 2,7 s |
| Com a 0083 | — | 0,36 s |

Sem a 0083, o tempo da parte cresce com o número de tarefas (a busca das unificadas). No banco local, a consulta da 0033 não ficou lenta: com a lista de candidatas vazia, o plano parou cedo. Os 7,3 s são a medida da controladoria no banco real. Com a guarda, a consulta não roda, seja qual for o plano.

Teste de carga da suíte: 6.263 linhas (563 do Atlas e 5.700 do ADVBOX) foram carregadas em 0,2 s (4 chamadas) e processadas em 2 chamadas. A mais longa levou 5 s.

## Para entrar em uso

1. Aplicar a **0083** no SQL Editor do `controladoria-homologacao`.
2. Conferir a rotina e o tempo limite:
   ```sql
   select jobname, schedule, active from cron.job where jobname = 'controladoria_lotes_montagem';
   select rolname, rolconfig from pg_roles where rolname in ('service_role', 'authenticator', 'authenticated');
   ```
   Se o `service_role` não aparecer com `statement_timeout=60s`, a migração não teve permissão. As partes menores continuam abaixo dos 8 s.
3. Publicar a **`advbox-sync`** e a **`atlas-sync`** (Verify JWT ligado, como antes).
4. Publicar o painel (vai pela Vercel com o `main`).
5. No painel › ADVBOX (API), clicar em **"Ler tarefas"**. A mensagem diz se a base foi atualizada ou se o banco ainda está terminando.
6. Conferir:
   ```sql
   select l.id, l.em_montagem, l.fechado_em, l.montagem_total, l.montagem_erro, count(li.*) as linhas
     from lotes_importacao l left join linhas_importadas li on li.lote_id = l.id
    where l.id >= 59 group by l.id order by l.id;
   select * from v_lote_atual;
   ```
   - O lote 60 continua em montagem e é ignorado. Ele não tem linhas carregadas na área de espera, por isso a rotina não mexe nele.
   - O lote novo, inteiro, passa a ser a base atual no lugar do 59.

## Testes automatizados (dados fictícios; nenhum toca o Supabase real)

| Suíte | Verificações |
|---|---|
| `tests/test_etapa37_montagem.py`: mesma fotografia pelo caminho da 0082 e pela montagem no banco (eventos, vínculos, vínculo sem remetente, processos e base iguais); base anterior durante a montagem; rotina do banco termina sem repetir parte; carga incompleta; parte com erro (5 tentativas, log); "ocupado"; permissões; tempo com 246.000 linhas de histórico | 40 |
| `tests/advbox/testar_leitura_tarefas.mjs`: retrato em partes de 500 e `base_pendente`; carga em 4 chamadas; processamento até o fim; sem tempo (aviso); banco sem a 0083; opção desligada; sem retrato | 30 |
| `tests/atlas/testar_edge.js`: sincronização montada no banco | 28 |

**Teste real (27/12/2026, informado pela controladoria):** a 0083 foi aplicada no `controladoria-homologacao`, a `advbox-sync` e a `atlas-sync` foram publicadas, e tudo está funcionando bem. Não foram registrados o número do lote, os tempos nem as contagens.
