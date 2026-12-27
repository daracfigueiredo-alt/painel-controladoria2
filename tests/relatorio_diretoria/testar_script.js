// Teste do script do Gmail (integracoes/apps_script/relatorio_diretoria.gs) com Gmail e função SIMULADOS (dados fictícios).
const fs = require('fs'), vm = require('vm'), path = require('path');
const code = fs.readFileSync(path.join(__dirname, '../../integracoes/apps_script/relatorio_diretoria.gs'), 'utf8');
let ok = 0, falhas = 0;
const check = (n, e, o) => { const a = JSON.stringify(e), b = JSON.stringify(o); if (a === b) { ok++; console.log('OK  ', n); } else { falhas++; console.log('FALHA', n, '\n   esperado', a, '\n   obtido  ', b); } };

function cenario({ dow = 3, resposta, rascunhosExistentes = [], enviados = [], http = 200 }) {
  const s = { chamadas: [], criados: [], marcados: [], gatilhos: [] };
  const msg = sub => ({ getSubject: () => sub });
  const ctx = { console: { log: () => {}, error: () => {} }, JSON, Object, Number, String, Error,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => ' segredo ' }) },
    Utilities: { formatDate: (d, tz, f) => (f === 'u' ? String(dow) : ''), base64Decode: b => Buffer.from(b, 'base64'),
                 newBlob: (bytes, tipo, nome) => ({ nome, tipo, texto: Buffer.from(bytes).toString('utf8') }) },
    GmailApp: {
      getUserLabelByName: n => ({ n }), createLabel: n => ({ n }),
      getDrafts: () => rascunhosExistentes.map(x => ({ getMessage: () => msg(x) })),
      search: q => { s.busca = q; return [{ getMessages: () => enviados.map(msg) }]; },
      createDraft: (para, assunto, texto, op) => { s.criados.push({ para, assunto, texto, cc: op.cc, html: op.htmlBody, anexos: op.attachments });
        return { getMessage: () => ({ getThread: () => ({ addLabel: l => s.marcados.push([assunto, l.n]) }) }) }; } },
    UrlFetchApp: { fetch: (u, o) => { const b = JSON.parse(o.payload); s.chamadas.push({ url: u, segredo: o.headers['x-relatorio-secret'], corpo: b });
      const r = b.acao === 'conteudo' ? resposta : { ok: true };
      return { getResponseCode: () => (b.acao === 'conteudo' ? http : 200), getContentText: () => JSON.stringify(r) }; } },
    ScriptApp: { WeekDay: { MONDAY: 'SEG', TUESDAY: 'TER', WEDNESDAY: 'QUA', THURSDAY: 'QUI', FRIDAY: 'SEX' }, getProjectTriggers: () => [{ getHandlerFunction: () => 'rascunharRelatorioDiretoria', id: 'velho' }],
      deleteTrigger: t => s.gatilhos.push('apagou ' + t.id),
      newTrigger: f => { const g = { f }; const enc = { timeBased: () => enc, onWeekDay: d => { g.dia = d; return enc; }, atHour: h => { g.hora = h; return enc; },
        inTimezone: z => { g.fuso = z; return enc; }, create: () => s.gatilhos.push(`${g.f} ${g.dia} ${g.hora}h ${g.fuso}`) }; return enc; } } };
  vm.createContext(ctx); vm.runInContext(code, ctx);
  return { ctx, s };
}
const b64 = t => Buffer.from(t, 'utf8').toString('base64');
const email = (assunto) => ({ assunto, html: '<p>corpo</p>', texto: 'corpo', anexos: [{ nome: 'produtividade_2026-12-16.csv', tipo: 'text/csv', base64: b64('\ufeffEquipe;Colaborador') }] });
const resp = (extra) => Object.assign({ ok: true, dia: '2026-12-16', rascunhar: true, motivo: null, para: ['d1@exemplo.invalid', 'd2@exemplo.invalid'], copia: [], modo: 'unico',
  emails: [email('Relatórios diários da controladoria — 16/12/2026')] }, extra);

{ const { ctx, s } = cenario({ resposta: resp() }); const r = ctx.rascunharRelatorioDiretoria();
  check('quarta: pede o conteúdo do dia com o segredo (sem espaços)', [{ acao: 'conteudo' }, 'segredo', true],
    [s.chamadas[0].corpo, s.chamadas[0].segredo, s.chamadas[0].url.endsWith('/functions/v1/relatorio-diretoria')]);
  check('cria 1 rascunho para a diretoria, com corpo HTML e a planilha', ['d1@exemplo.invalid,d2@exemplo.invalid', 'Relatórios diários da controladoria — 16/12/2026', '<p>corpo</p>', 'produtividade_2026-12-16.csv', '\ufeffEquipe;Colaborador', undefined],
    [s.criados[0].para, s.criados[0].assunto, s.criados[0].html, s.criados[0].anexos[0].nome, s.criados[0].anexos[0].texto, s.criados[0].cc]);
  check('marca a conversa e registra no sistema', [[['Relatórios diários da controladoria — 16/12/2026', 'Controladoria/Relatório diretoria']], { acao: 'registrar', dia: '2026-12-16', rascunhos: ['Relatórios diários da controladoria — 16/12/2026'], ignorados: [] }],
    [s.marcados, s.chamadas[1].corpo]);
  check('resumo devolvido', { dia: '2026-12-16', rascunhos: ['Relatórios diários da controladoria — 16/12/2026'], ignorados: [] }, r);
  check('nunca envia: o script não tem sendEmail nem draft.send', [false, false], [/sendEmail\s*\(/.test(code), /\.send\s*\(/.test(code)]); }

{ const { ctx, s } = cenario({ dow: 6, resposta: resp() }); ctx.rascunharRelatorioDiretoria();
  check('sábado: nem chama o sistema', [0, 0], [s.chamadas.length, s.criados.length]); }

{ const { ctx, s } = cenario({ resposta: resp({ rascunhar: false, motivo: 'Feriado nacional: sem rascunho.', emails: [] }) }); ctx.rascunharRelatorioDiretoria();
  check('feriado (o sistema diz que não): nenhum rascunho, nada registrado', [0, 1], [s.criados.length, s.chamadas.length]); }

{ const { ctx, s } = cenario({ resposta: resp(), rascunhosExistentes: ['Relatórios diários da controladoria — 16/12/2026'] }); const r = ctx.rascunharRelatorioDiretoria();
  check('já existe rascunho com o mesmo assunto: não repete', [0, ['Relatórios diários da controladoria — 16/12/2026']], [s.criados.length, r.ignorados]); }

{ const { ctx, s } = cenario({ resposta: resp(), enviados: ['Relatórios diários da controladoria — 16/12/2026'] }); ctx.rascunharRelatorioDiretoria();
  check('já enviado (marca, últimos 10 dias): não repete', [0, 'in:sent newer_than:10d label:"Controladoria/Relatório diretoria"'], [s.criados.length, s.busca]); }

{ const sep = ['1. Produtividade diária — 16/12/2026', '2. Prazos em aberto — 16/12/2026'];
  const { ctx, s } = cenario({ resposta: resp({ modo: 'separados', copia: ['c@exemplo.invalid'], emails: sep.map(email) }), rascunhosExistentes: [sep[0]] }); ctx.rascunharDia('2026-12-19');
  check('à mão para um dia (sábado): pede com forcar; separados; só o que falta; cópia', [{ dia: '2026-12-19', forcar: true, acao: 'conteudo' }, [sep[1]], 'c@exemplo.invalid'],
    [s.chamadas[0].corpo, s.criados.map(c => c.assunto), s.criados[0].cc]); }

{ const { ctx } = cenario({ resposta: resp() }); let m = '';
  try { ctx.rascunharDia('19/12/2026'); } catch (e) { m = e.message; }
  check('dia em formato errado: avisa', true, m.includes('AAAA-MM-DD')); }

{ const { ctx, s } = cenario({ resposta: { erro: 'Não autorizado.', motivo: 'segredo diferente do guardado na função' }, http: 401 }); let m = '';
  try { ctx.rascunharRelatorioDiretoria(); } catch (e) { m = e.message; }
  check('segredo errado: erro claro e nenhum rascunho', ['HTTP 401: segredo diferente do guardado na função', 0], [m, s.criados.length]); }

{ const { ctx, s } = cenario({ resposta: resp() }); ctx.instalarAgendamento();
  check('agendamento: apaga o antigo e cria segunda a sexta às 17h (Brasília)', ['apagou velho', 'rascunharRelatorioDiretoria SEG 17h America/Sao_Paulo', 'rascunharRelatorioDiretoria TER 17h America/Sao_Paulo',
    'rascunharRelatorioDiretoria QUA 17h America/Sao_Paulo', 'rascunharRelatorioDiretoria QUI 17h America/Sao_Paulo', 'rascunharRelatorioDiretoria SEX 17h America/Sao_Paulo'], s.gatilhos); }

console.log(`\n${ok}/${ok + falhas} OK`); if (falhas) process.exit(1);
