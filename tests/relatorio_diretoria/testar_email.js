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
  const d = JSON.parse(fs.readFileSync(arq, 'utf8')), r = d.relatorio;
  const [e] = R.montar(d);
  check('um e-mail (modo único) com assunto do dia', 'Relatórios diários da controladoria — 16/12/2026', e.assunto);
  check('4 planilhas anexas, mesmos nomes do painel', ['produtividade_2026-12-16.csv', 'prazos_em_aberto_2026-12-16.csv',
    'prazos_fatais_dia_seguinte_2026-12-16.csv', 'cumprimento_prazos_fatais_2026-12-16.csv'], e.anexos.map(a => a.nome));
  const t = semTags(e.html);
  check('os 4 relatórios no corpo, com "Por equipe" e "Por colaborador" em cada', [4, 4, 4],
    [['1. Produtividade diária', '2. Prazos em aberto', '3. Prazos fatais do dia seguinte', '4. Cumprimento dos prazos fatais do dia'].filter(x => t.includes(x)).length,
     (t.match(/Por equipe/g) || []).length, (t.match(/Por colaborador/g) || []).length]);
  check('cada colaborador do dia aparece no corpo', true, ['ANA ADVOGADA', 'BRUNO ADVOGADO', 'CAIO ADVBOX'].every(c => t.includes(c)));
  check('cada tarefa concluída no dia aparece', true, r.produtividade.every(x => t.includes(x.compromisso)));
  const nao = r.pf_do_dia.filter(x => x.situacao !== 'cumprido');
  check('não cumpridos do dia: cada um com a justificativa ou "Sem justificativa"', true,
    nao.length > 0 && nao.every(x => t.includes(x.compromisso)) && nao.every(x => x.justificativa ? t.includes(x.justificativa.texto) : t.includes('Sem justificativa')));
  const csv4 = csvDe(e.anexos[3]);
  check('planilha do cumprimento: BOM, ";" e cabeçalho do painel', '\ufeffEquipe;Colaborador;Sistema;Tarefa;Processo;Partes;Prazo fatal;Situação;Concluída em;Justificativa;Origem da justificativa;Justificado por;Justificado em',
    csv4.split('\r\n')[0]);
  check('planilhas com uma linha por tarefa', [r.produtividade.length, r.em_aberto.length, r.pf_seguinte.length, r.pf_do_dia.length],
    e.anexos.map(a => csvDe(a).split('\r\n').length - 1));
  check('texto simples com o resumo por colaborador', true, e.texto.includes('Concluídas no dia: ' + r.produtividade.length) && e.texto.includes('ANA ADVOGADA'));
  check('links das tarefas do Atlas no corpo', true, r.produtividade.filter(x => x.link).every(x => e.html.includes(x.link.replace(/&/g, '&amp;'))));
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
check('3.000 tarefas: corpo com no máximo 50 por lista e aviso da planilha', true, em.html.includes('Mostrando 50 de 3.000') && em.html.includes('Mostrando 50 de 2.000'));
check('3.000 tarefas: corpo abaixo de 102 KB (o Gmail corta acima disso)', true, Buffer.byteLength(em.html) < 102 * 1024);
console.log('   (tamanho do corpo com 3.000 tarefas por relatório: ' + Math.round(Buffer.byteLength(em.html) / 1024) + ' KB)');
check('3.000 tarefas: planilhas completas', [3001, 3001, 3001, 3001], em.anexos.map(a => csvDe(a).split('\r\n').length));
const zero = base(0); zero.relatorio.pf_do_dia = [];
check('relatório de hoje: avisa que é o retrato até a hora gerada (17h)', true, ex.html.includes('Retrato do dia até as 19:00'));
check('dia passado: sem o aviso de retrato', false, R.montar({ ...base(1), relatorio: { ...base(1).relatorio, hoje: '2026-12-21' } })[0].html.includes('Retrato do dia'));
check('dia sem prazo fatal: mensagem própria', true, R.montar(zero)[0].html.includes('Nenhum prazo fatal neste dia.'));

console.log(`\n${ok}/${ok + falhas} OK`); if (falhas) process.exit(1);
