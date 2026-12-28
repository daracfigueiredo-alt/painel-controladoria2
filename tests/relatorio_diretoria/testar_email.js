// Teste do gerador do e-mail da diretoria (supabase/functions/relatorio-diretoria/relatorio_email.js). Dados FICTÍCIOS.
// Uso: node tests/relatorio_diretoria/testar_email.js [dados.json]
//   com o arquivo (gerado por tests/test_etapa34_relatorio_diretoria.py): confere o e-mail das tarefas fictícias do banco local;
//   sempre: escape de HTML, limite de linhas, modo "separados", planilhas e tamanho com muitas tarefas.
const fs = require('fs'), path = require('path');
require(path.join(__dirname, '../../supabase/functions/relatorio-diretoria/relatorio_email.js'));
const R = globalThis.OCRelatorioDiretoria;
let ok = 0, falhas = 0;
const check = (n, e, o) => { const a = JSON.stringify(e), b = JSON.stringify(o); if (a === b) { ok++; console.log('OK  ', n); } else { falhas++; console.log('FALHA', n, '\n   esperado', a, '\n   obtido  ', b); } };
const csvDe = a => Buffer.from(a.base64, 'base64').toString('utf8');
const semTags = h => h.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const arq = process.argv[2];
if (arq) {
  const d = JSON.parse(fs.readFileSync(arq, 'utf8'));
  const emails = R.montar(d);
  check('0080: um e-mail por sistema (Atlas Gestor e ADVBOX), assunto com o sistema', ['Relatórios diários da controladoria — Atlas Gestor — 16/12/2026',
    'Relatórios diários da controladoria — ADVBOX — 16/12/2026'], emails.map(e => e.assunto));
  check('planilhas com o sistema no nome', ['produtividade_atlas_2026-12-16.csv', 'prazos_em_aberto_atlas_2026-12-16.csv',
    'prazos_fatais_dia_seguinte_atlas_2026-12-16.csv', 'cumprimento_prazos_fatais_atlas_2026-12-16.csv'], emails[0].anexos.map(a => a.nome));
  for (const [k, e] of emails.entries()) {
    const r = d.relatorios[k].relatorio, outro = d.relatorios[1 - k].relatorio, t = semTags(e.html), sis = d.relatorios[k].sistema;
    const todas = x => [...x.produtividade, ...x.em_aberto, ...x.pf_seguinte, ...x.pf_do_dia];
    check(`${sis}: só tarefas do próprio sistema no relatório`, true, todas(r).every(x => x.origem === (sis === 'ADVBOX' ? 'ADVBOX' : 'Atlas')));
    check(`${sis}: nenhuma tarefa do outro sistema no corpo nem nas planilhas`, true,
      todas(outro).every(x => !t.includes(x.compromisso) && e.anexos.every(a => !csvDe(a).includes(x.compromisso))));
    // layout de 28/12/2026: um resumo por relatório, "Por equipe e colaborador" (faixa por equipe, colaboradores abaixo)
    const equipes = [...new Set(todas(r).map(x => x.equipe))];
    check(`${sis}: os 4 relatórios, com o resumo por equipe e colaborador em cada, e todas as equipes`, [4, 4, true],
      [['1. Produtividade diária', '2. Prazos em aberto', '3. Prazos fatais do dia seguinte', '4. Cumprimento dos prazos fatais do dia'].filter(x => t.includes(x)).length,
       (t.match(/Por (equipe e )?colaborador/g) || []).length, equipes.every(q => t.includes(q))]);
    check(`${sis}: cada tarefa concluída no dia aparece`, true, r.produtividade.every(x => t.includes(x.compromisso)));
    const nao = r.pf_do_dia.filter(x => x.situacao !== 'cumprido');
    check(`${sis}: não cumpridos com a justificativa ou "Sem justificativa"`, true,
      nao.every(x => t.includes(x.compromisso)) && nao.every(x => x.justificativa ? t.includes(x.justificativa.texto) : t.includes('Sem justificativa')));
    check(`${sis}: planilhas com uma linha por tarefa`, [r.produtividade.length, r.em_aberto.length, r.pf_seguinte.length, r.pf_do_dia.length],
      e.anexos.map(a => csvDe(a).split('\r\n').length - 1));
    check(`${sis}: corpo diz "somente com as tarefas do ${sis}"`, true, t.includes('somente com as tarefas do ' + sis));
  }
  check('planilha do cumprimento: BOM, ";" e cabeçalho do painel', '\ufeffEquipe;Colaborador;Sistema;Tarefa;Processo;Partes;Prazo fatal;Situação;Concluída em;Justificativa;Origem da justificativa;Justificado por;Justificado em',
    csvDe(emails[0].anexos[3]).split('\r\n')[0]);
  check('links das tarefas do Atlas no corpo', true, d.relatorios[0].relatorio.produtividade.filter(x => x.link).every(x => emails[0].html.includes(x.link.replace(/&/g, '&amp;'))));
  const semAdv = { ...d, relatorios: [d.relatorios[0], { sistema: 'ADVBOX', relatorio: { ...d.relatorios[1].relatorio, fontes: { atlas: 0, advbox: 0 } } }] };
  check('sistema sem nenhuma tarefa: sem rascunho dele', ['Atlas Gestor'], R.montar(semAdv).map(e => e.sistema));
  check('modo separados com 2 sistemas: 8 e-mails', 8, R.montar({ ...d, modo: 'separados' }).length);
}

// ---------------------------------------------------------------- dados sintéticos
const it = (i, extra) => Object.assign({ chave: 'AT:' + i, origem: i % 2 ? 'Atlas' : 'ADVBOX', compromisso: 'Tarefa ' + i, processo: '000000' + i, partes: 'Fulano x Banco',
  responsavel: ['ANA', 'BRUNO', 'CAIO'][i % 3], equipe: ['Gold', 'Celeste', 'Sem equipe'][i % 3], prazo_fatal: '2026-12-18', prazo_origem: 'PF Judicial',
  concluida_em: null, link: null }, extra);
const base = (n, extra) => ({ dia: '2026-12-18', modo: 'unico', max_linhas: 50, relatorio: {
  dia: '2026-12-18', hoje: '2026-12-18', gerado_em: '2026-12-18T22:00:00Z', seguinte: { de: '2026-12-19', ate: '2026-12-21' },
  fontes: { atlas: n, advbox: n, atlas_atualizado_em: '2026-12-18T21:00:00Z', advbox_lido_em: null },
  produtividade: Array.from({ length: n }, (_, i) => it(i, { concluida_em: '2026-12-18T15:00:00Z' })),
  em_aberto: Array.from({ length: n }, (_, i) => it(i, { situacao: ['vencido', 'no_dia', 'a_vencer'][i % 3], prazo_fatal: '2026-12-1' + (i % 3 + 7) })),
  pf_seguinte: Array.from({ length: n }, (_, i) => it(i, { situacao: i % 4 ? 'pendente' : 'concluido', prazo_fatal: '2026-12-21' })),
  pf_do_dia: Array.from({ length: n }, (_, i) => it(i, { situacao: ['cumprido', 'cumprido_atraso', 'em_aberto'][i % 3],
    justificativa: i % 5 === 0 ? { texto: 'Audiência no mesmo dia', origem: 'Justificativa', por: 'Líder', em: '2026-12-18T20:00:00Z' } : null })), ...extra } });

const x = base(3); x.relatorio.produtividade[0].compromisso = '<script>alert(1)</script> & "x"';
const [ex] = R.montar(x);
check('HTML escapado (título com <script>)', [false, true], [ex.html.includes('<script>'), ex.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;')]);
check('de sexta: dia seguinte vai até segunda', true, ex.html.includes('19/12/2026 a 21/12/2026') && ex.html.includes('inclui o fim de semana'));
check('"Sem equipe" por último na tabela por equipe', 'Sem equipe', R.resumos(x.relatorio.produtividade, [['t', () => true]]).equipes.slice(-1)[0].equipe);

const sep = R.montar({ ...base(3), modo: 'separados' });
check('modo separados: 4 e-mails, 1 planilha cada', [4, [1, 1, 1, 1]], [sep.length, sep.map(e => e.anexos.length)]);
check('modo separados: assunto com o relatório e o dia', '4. Cumprimento dos prazos fatais do dia — 18/12/2026', sep[3].assunto);

const muito = base(3000); const [em] = R.montar(muito);
// layout de 28/12/2026: o corpo mostra até k linhas por colaborador e avisa que a lista completa está na planilha
check('3.000 tarefas: corpo cortado com aviso da planilha (relatórios 1, 2, 3 e 4)', true, ['produtividade_', 'prazos_em_aberto_', 'prazos_fatais_dia_seguinte_', 'cumprimento_prazos_fatais_']
  .every(n => em.html.includes('A lista completa está na planilha <b>' + n)));
check('3.000 tarefas: corpo abaixo de 102 KB (o Gmail corta acima disso)', true, Buffer.byteLength(em.html) < 102 * 1024);
console.log('   (tamanho do corpo com 3.000 tarefas por relatório: ' + Math.round(Buffer.byteLength(em.html) / 1024) + ' KB)');
check('3.000 tarefas: planilhas completas', [3001, 3001, 3001, 3001], em.anexos.map(a => csvDe(a).split('\r\n').length));
const zero = base(0); zero.relatorio.pf_do_dia = [];
check('relatório de hoje: avisa que é o retrato da última leitura', true, ex.html.includes('O que mudou depois disso não entra neste e-mail.'));
check('dia passado: sem o aviso de retrato', false, R.montar({ ...base(1), relatorio: { ...base(1).relatorio, hoje: '2026-12-21' } })[0].html.includes('O que mudou depois disso'));
check('dia sem prazo fatal: mensagem própria', true, R.montar(zero)[0].html.includes('Nenhum prazo fatal neste dia.'));

console.log(`\n${ok}/${ok + falhas} OK`); if (falhas) process.exit(1);
