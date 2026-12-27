// Teste da Edge Function relatorio-diretoria (função conteudo) com o banco SIMULADO. Roda no Node 22 (tipos removidos)
// ou no Deno: node tests/relatorio_diretoria/testar_funcao.mjs
globalThis.Deno ??= { env: { get: () => '' } };
const { conteudo } = await import('../../supabase/functions/relatorio-diretoria/index.ts');
let ok = 0, falhas = 0;
const check = (n, e, o) => { const a = JSON.stringify(e), b = JSON.stringify(o); if (a === b) { ok++; console.log('OK  ', n); } else { falhas++; console.log('FALHA', n, '\n   esperado', a, '\n   obtido  ', b); } };
const rel = { dia: '2026-12-19', hoje: '2026-12-21', gerado_em: '2026-12-21T12:00:00Z', seguinte: { de: '2026-12-20', ate: '2026-12-21' }, fontes: {},
  produtividade: [], em_aberto: [], pf_seguinte: [], pf_do_dia: [] };
const banco = (d) => { const chamadas = []; const f = async (nome, args) => { chamadas.push([nome, args]); return { dia: '2026-12-19', modo: 'unico', max_linhas: 50, copia: [], relatorio: rel, ...d }; }; f.chamadas = chamadas; return f; };

let b = banco({ rascunhar: true, motivo: null, ativo: true, para: ['d@exemplo.invalid'] });
let r = await conteudo({ dia: '2026-12-16' }, b);
check('dia de rascunho: chama relatorio_diretoria_dados e devolve 1 e-mail', [[['relatorio_diretoria_dados', { p_dia: '2026-12-16', p_anterior: false }]], 1, true], [b.chamadas, r.emails.length, r.rascunhar]);
b = banco({ rascunhar: true, motivo: null, ativo: true, para: ['d@exemplo.invalid'] }); await conteudo({ dia: "2026-12-16'; drop", anterior: true }, b);
check('dia fora do formato vira hoje; "anterior" repassado', { p_dia: null, p_anterior: true }, b.chamadas[0][1]);
r = await conteudo({}, banco({ rascunhar: false, motivo: 'Sábado ou domingo: sem rascunho.', ativo: true, para: ['d@exemplo.invalid'] }));
check('fim de semana sem forcar: nenhum e-mail', [false, 0, 'Sábado ou domingo: sem rascunho.'], [r.rascunhar, r.emails.length, r.motivo]);
r = await conteudo({ forcar: true }, banco({ rascunhar: false, motivo: 'Sábado ou domingo: sem rascunho.', ativo: true, para: ['d@exemplo.invalid'] }));
check('fim de semana com forcar (pedido à mão): monta o e-mail', [true, 1], [r.rascunhar, r.emails.length]);
r = await conteudo({ forcar: true }, banco({ rascunhar: false, motivo: 'Rascunho diário desligado.', ativo: false, para: ['d@exemplo.invalid'] }));
check('desligado: nem com forcar', [false, 0], [r.rascunhar, r.emails.length]);
r = await conteudo({ forcar: true }, banco({ rascunhar: false, motivo: 'Nenhum destinatário.', ativo: true, para: [] }));
check('sem destinatário: nem com forcar', [false, 0], [r.rascunhar, r.emails.length]);
console.log(`\n${ok}/${ok + falhas} OK`); if (falhas) process.exit(1);
