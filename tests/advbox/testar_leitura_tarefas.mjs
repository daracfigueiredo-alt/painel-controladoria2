// Teste da leitura de tarefas da advbox-sync (18/12/2026). Simulador do ADVBOX e do banco, sem rede e sem dados reais.
//   node tests/advbox/testar_leitura_tarefas.mjs   (Node 22+; converte o TypeScript da função na hora)
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import mod from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url';
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fonte = fs.readFileSync(path.join(raiz, 'supabase/functions/advbox-sync/index.ts'), 'utf8');
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'advbox-')), 'advbox.mjs');
fs.writeFileSync(tmp, mod.stripTypeScriptTypes(fonte, { mode: 'transform' }));

let handler = null; const env = { ADVBOX_API_TOKEN: 'token-ficticio', ADVBOX_PAUSA_MS: '0', SUPABASE_URL: 'https://banco.local', SUPABASE_ANON_KEY: 'anon' };
globalThis.Deno = { env: { get: k => env[k] }, serve: h => { handler = h; }, createHttpClient: () => ({ close() {} }) };

let cenario = null; const banco = []; let bancoExtra = {};
globalThis.fetch = async (url, op = {}) => {
  const u = new URL(url);
  if (u.hostname === 'banco.local') {
    const nome = u.pathname.split('/').pop(); const args = JSON.parse(op.body || '{}'); banco.push({ nome, args });
    if (bancoExtra[nome]) { const [st, corpo] = bancoExtra[nome](args); return new Response(JSON.stringify(corpo), { status: st }); }
    const r = { advbox_conferir_acesso: { hoje: '2026-12-18', tarefas_desde: '2026-06-01', concluidas_dias: 90, tarefas_na_base: false, agendamentos_ativos: false },
                advbox_tarefas_fechar: { pendentes: 1, concluidas: 1, sem_responsavel: 0 } }[nome] ?? {};
    return new Response(JSON.stringify(r), { status: 200 });
  }
  if (u.pathname.endsWith('/posts')) {
    const limit = Number(u.searchParams.get('limit')), offset = Number(u.searchParams.get('offset'));
    const concl = u.searchParams.has('completed_start');
    // só a 1ª janela de datas (a partir de 01/06/2026) tem tarefas; a 2ª janela (2027) vem vazia
    if (!concl && u.searchParams.get('date_start') !== '2026-06-01') return new Response(JSON.stringify({ data: [], totalCount: 0 }), { status: 200 });
    return new Response(JSON.stringify(cenario(limit, offset, concl)), { status: 200 });
  }
  return new Response('{}', { status: 404 });
};
await import(pathToFileURL(tmp).href);

const res = []; const check = (n, e, o) => res.push([n, String(e), String(o), String(e) === String(o) ? 'OK' : 'FALHA']);
const ids = (de, n) => Array.from({ length: n }, (_, i) => ({ id: de + i, title: 'tarefa fictícia ' + (de + i) }));
async function lerTarefas(acao = 'tarefas') {
  banco.length = 0;
  const r = await handler(new Request('https://f/advbox-sync', { method: 'POST', headers: { Authorization: 'Bearer usuario', 'Content-Type': 'application/json' }, body: JSON.stringify({ acao }) }));
  return { status: r.status, j: await r.json(), gravadas: banco.filter(b => b.nome === 'advbox_tarefas_gravar').reduce((s, b) => s + b.args.p_posts.length, 0),
           exec: banco.find(b => b.nome === 'advbox_registrar_execucao')?.args };
}

// A) caso real: o total informado passa do que a listagem devolve (725 de 760); concluídas: 0
cenario = (limit, offset, concl) => concl ? { data: [], totalCount: 0 } : { data: offset === 0 ? ids(1, 725) : [], totalCount: 760 };
let x = await lerTarefas();
check('A) 725 de 760: grava em vez de descartar', '200|725|725', `${x.status}|${x.j.lidas}|${x.gravadas}`);
check('A) diferença de 35 registrada com aviso', 'true|35', `${/faltaram 35/.test(x.j.aviso)}|${x.j.leitura.diferenca}`);
check('A) tentou uma segunda passada para completar', 'true', x.j.leitura.segunda_passada);
check('A) diagnóstico por página guardado no histórico de execuções', 'true', Array.isArray(x.exec.p_resumo.diagnostico) && x.exec.p_resumo.diagnostico[0].paginas.length > 0);

// B) a API corta a página em 100 e a ordem muda a cada chamada (repete umas, pula outras)
let chamada = 0;
const todas760 = ids(1, 760);
cenario = (limit, offset, concl) => {
  if (concl) return { data: [], totalCount: 0 };
  chamada++; const rot = (chamada * 37) % 760;
  const embaralhado = [...todas760.slice(rot), ...todas760.slice(0, rot)];
  return { data: embaralhado.slice(offset, offset + 100), totalCount: 760 };
};
x = await lerTarefas();
check('B) ordem instável: junta sem duplicar', 'true', x.j.lidas <= 760 && x.gravadas === x.j.lidas);
check('B) repetidas descartadas e contadas', 'true', x.j.leitura.repetidos > 0);
check('B) segunda passada completa (ou fica dentro da tolerância)', 'true', x.status === 200 && 760 - x.j.lidas <= 40);

// C) diferença grande (725 de 1.000): continua sem gravar e com a mensagem de antes
cenario = (limit, offset, concl) => concl ? { data: [], totalCount: 0 } : { data: offset === 0 ? ids(1, 725) : [], totalCount: 1000 };
x = await lerTarefas();
check('C) acima da tolerância: erro 502 com a mesma mensagem', '502|ADVBOX: /posts: lidos 725 de 1000. Nada foi gravado.'.replace('ADVBOX: ', ''), `${x.status}|${x.j.erro}`);
check('C) nada gravado', '0', x.gravadas);
check('C) diagnóstico guardado mesmo no erro', 'true', !!x.exec.p_resumo.diagnostico?.paginas?.length);

// D) tudo certo: 760 de 760, sem aviso
cenario = (limit, offset, concl) => concl ? { data: ids(5000, 10), totalCount: 10 } : { data: offset === 0 ? ids(1, 760) : [], totalCount: 760 };
x = await lerTarefas();
check('D) completo: 770 gravadas (760 por data + 10 concluídas), sem aviso', '200|770|770|undefined', `${x.status}|${x.j.lidas}|${x.gravadas}|${x.j.aviso}`);

// E) caso real de 18/12/2026 (concluídas 19/09–18/12): 5.020 de 5.152 e a segunda passada igual à primeira
cenario = (limit, offset, concl) => {
  if (!concl) return { data: offset === 0 ? ids(1, 760) : [], totalCount: 760 };
  const todas = ids(100000, 5020); return { data: todas.slice(offset, offset + Math.min(limit, 1000)), totalCount: 5152 };
};
x = await lerTarefas();
check('E) 5.020 de 5.152 com leitura estável (2,6%): grava 760 + 5.020', '200|5780|5780', `${x.status}|${x.j.lidas}|${x.gravadas}`);
check('E) releitura de conferência não conta como repetida', '0', x.j.leitura.repetidos);
check('E) aviso diz que a segunda leitura foi igual', 'true|true', `${/faltaram 132/.test(x.j.aviso)}|${/exatamente as mesmas/.test(x.j.aviso)}`);
check('E) diagnóstico marca a leitura como estável, tolerância 258 (5%)', 'true|258', `${x.j.diagnostico.at(-1).estavel}|${x.j.diagnostico.at(-1).tolerancia}`);

// F) mesma diferença, mas a segunda passada traz tarefa nova (leitura instável): continua o erro
let passadaF = 0;
cenario = (limit, offset, concl) => {
  if (!concl) return { data: offset === 0 ? ids(1, 760) : [], totalCount: 760 };
  if (offset === 0) passadaF++;
  const todas = passadaF === 1 ? ids(100000, 5000) : [...ids(100000, 4999), { id: 999999 }];
  return { data: todas.slice(offset, offset + 1000), totalCount: 5152 };
};
x = await lerTarefas();
check('F) leitura instável com 2,9% faltando: erro, nada gravado', '502|0', `${x.status}|${x.gravadas}`);

// G) leitura estável, mas faltando mais de 5% (4.800 de 5.152): continua o erro
cenario = (limit, offset, concl) => concl ? { data: ids(100000, 4800).slice(offset, offset + 1000), totalCount: 5152 } : { data: offset === 0 ? ids(1, 760) : [], totalCount: 760 };
x = await lerTarefas();
check('G) estável, mas 6,8% faltando: erro 502', '502|lidos 4800 de 5152', `${x.status}|${(x.j.erro.match(/lidos \d+ de \d+/) || [''])[0]}`);

// ---------------------------------------------------------------- 0082: uma leitura por vez e fotografia inteira
const ordem = () => banco.map(b => b.nome).filter(n => /leitura|gravar|fechar|importacao_lote|importar_arquivo/.test(n));
let lidasPosts = 0; const contar = c => (limit, offset, concl) => { lidasPosts++; return c(limit, offset, concl); };
const simples = (limit, offset, concl) => concl ? { data: [], totalCount: 0 } : { data: offset === 0 ? ids(1, 760) : [], totalCount: 760 };

// H) leitura certa: toma a vaga antes de ler o ADVBOX, grava e fecha com o mesmo carimbo, não precisa liberar
cenario = simples; x = await lerTarefas();
const ini = banco.find(b => b.nome === 'advbox_leitura_iniciar');
check('H) toma a vaga antes de ler; grava e fecha com o mesmo carimbo; sem liberar', 'advbox_leitura_iniciar|advbox_tarefas_gravar|advbox_tarefas_fechar|true',
  [...new Set(ordem())].join('|') + '|' + banco.filter(b => /gravar|fechar/.test(b.nome)).every(b => b.args.p_carimbo === ini.args.p_carimbo));

// I) outra leitura em andamento: recusa logo, sem ler o ADVBOX e sem gravar nada
bancoExtra = { advbox_leitura_iniciar: () => [400, { message: 'Outra leitura das tarefas do ADVBOX está em andamento (começou às 16:30). Espere ela terminar e tente de novo; nada foi gravado por esta.' }] };
lidasPosts = 0; cenario = contar(simples); x = await lerTarefas();
check('I) outra leitura em andamento: 409, mensagem do banco, nada lido nem gravado', '409|true|0|0',
  `${x.status}|${/Outra leitura das tarefas do ADVBOX está em andamento/.test(x.j.erro)}|${lidasPosts}|${x.gravadas}`);

// J) leitura que falha depois de tomar a vaga: libera a vaga com o próprio carimbo
bancoExtra = {};
cenario = (limit, offset, concl) => concl ? { data: [], totalCount: 0 } : { data: offset === 0 ? ids(1, 725) : [], totalCount: 1000 };
x = await lerTarefas();
const lib = banco.find(b => b.nome === 'advbox_leitura_liberar');
check('J) erro na leitura: libera a vaga com o próprio carimbo', '502|true', `${x.status}|${!!lib && lib.args.p_carimbo === banco.find(b => b.nome === 'advbox_leitura_iniciar').args.p_carimbo}`);

// K) banco sem a 0082 (função não existe, 404): lê como antes
bancoExtra = { advbox_leitura_iniciar: () => [404, { message: 'Could not find the function' }] };
cenario = simples; x = await lerTarefas();
check('K) banco sem a 0082: lê e grava como antes', '200|760', `${x.status}|${x.gravadas}`);

// L) 0083: com as tarefas na base, "tarefas" só lê e grava o retrato (em partes de 500) e responde base_pendente;
//    a fotografia é a ação "fotografia", noutra chamada (as duas juntas passaram dos 150 s em 27/12/2026)
const linhasBase = n => Array.from({ length: n }, (_, i) => ({ Data: '01/01/2027', _advbox_id: String(i + 1) }));
const naBase = { advbox_conferir_acesso: () => [200, { hoje: '2026-12-18', tarefas_desde: '2026-06-01', concluidas_dias: 90, tarefas_na_base: true, agendamentos_ativos: false }],
  advbox_linhas_atlas_da_base: () => [200, linhasBase(563)], advbox_linhas_para_base: () => [200, linhasBase(5700)] };
bancoExtra = { ...naBase };
cenario = simples; x = await lerTarefas();
const grav = banco.filter(b => b.nome === 'advbox_tarefas_gravar');
check('L) "tarefas" com a base ligada: grava o retrato em partes de 500, não monta a base, responde base_pendente', '200|2|500|0|true',
  `${x.status}|${grav.length}|${Math.max(...grav.map(g => g.args.p_posts.length))}|${banco.filter(b => /importacao_lote|importar_arquivo|linhas_para_base/.test(b.nome)).length}|${x.j.base_pendente}`);

// M) "fotografia": carrega no banco (até 2.000 por chamada, posições certas) e processa até o fim
let proc = 0;
bancoExtra = { ...naBase, importacao_lote_abrir: () => [200, 77], importacao_lote_carregar: a => [200, { carregadas: a.p_inicio + a.p_linhas.length - 1 }],
  importacao_lote_processar: a => { proc++; return [200, proc < 4 ? { lote_id: 77, partes: 13, feitas: proc * 4, final: false } : { lote_id: 77, partes: 13, feitas: 13, final: true, novas: 5, rejeitadas: 0, fechamento: { lote_id: 77 } }]; } };
x = await lerTarefas('fotografia');
const carg = banco.filter(b => b.nome === 'importacao_lote_carregar');
check('M) fotografia: 4 cargas de até 2.000 (1, 2001, 4001, 6001; total 6.263), sem importar_arquivo daqui', '4|1,2001,4001,6001|6263|2000|0',
  `${carg.length}|${carg.map(c => c.args.p_inicio).join(',')}|${carg[0].args.p_total}|${Math.max(...carg.map(c => c.args.p_linhas.length))}|${banco.filter(b => b.nome === 'importar_arquivo').length}`);
check('M) processa em chamadas curtas até o fim e devolve o lote fechado', '200|4|4|true|77|5|563|5700',
  `${x.status}|${proc}|${x.j.chamadas}|${x.j.concluida}|${x.j.fechamento.lote_id}|${x.j.novas}|${x.j.linhas_atlas}|${x.j.linhas_advbox}`);
check('M) a execução registrada é a da fotografia', 'fotografia|true', `${x.exec.p_acao}|${x.exec.p_ok}`);

// N) tempo da função acabando: para de chamar o processamento e avisa que o banco termina sozinho
env.ADVBOX_LIMITE_MONTAGEM_MS = '0';
proc = 0; x = await lerTarefas('fotografia');
check('N) sem tempo: uma chamada de processar, resposta ok com aviso (o banco termina, a base anterior vale até lá)', '200|1|false|true',
  `${x.status}|${proc}|${x.j.concluida}|${/O banco termina o resto sozinho/.test(x.j.aviso)}`);

// O) banco sem a 0083 (carregar dá 404): partes de 500 mandadas daqui, no mesmo lote, e fechamento com o total
bancoExtra = { ...naBase, importacao_lote_abrir: () => [200, 77], importacao_lote_carregar: () => [404, { message: 'Could not find the function' }],
  importar_arquivo: a => [200, { status: 'concluida', lote_id: a.p_lote_id, tarefas_novas: 0 }],
  importacao_lote_fechar: a => [200, { lote_id: a.p_lote, linhas: a.p_linhas_esperadas }] };
x = await lerTarefas('fotografia');
const partes = banco.filter(b => b.nome === 'importar_arquivo');
check('O) banco sem a 0083: 13 partes de até 500 no mesmo lote e fecha com 6.263', '200|13|500|true|6263',
  `${x.status}|${partes.length}|${Math.max(...partes.map(p => p.args.p_linhas.length))}|${partes.every(p => p.args.p_lote_id === 77)}|${banco.find(b => b.nome === 'importacao_lote_fechar').args.p_linhas_esperadas}`);
bancoExtra.importar_arquivo = a => a.p_nome_arquivo.includes('parte 3') ? [500, { message: 'canceling statement due to statement timeout' }] : [200, { status: 'concluida', lote_id: a.p_lote_id }];
x = await lerTarefas('fotografia');
check('O) parte 3 falha: não fecha o lote (a base atual continua a anterior)', 'true|0', `${x.status >= 400}|${banco.filter(b => b.nome === 'importacao_lote_fechar').length}`);
env.ADVBOX_LIMITE_MONTAGEM_MS = undefined;

// P) fotografia sem a opção ligada, ou sem retrato: recusada sem abrir lote
bancoExtra = {}; x = await lerTarefas('fotografia');
check('P) opção desligada: recusada, nenhum lote aberto', 'true|0', `${x.status >= 400}|${banco.filter(b => b.nome === 'importacao_lote_abrir').length}`);
bancoExtra = { ...naBase, advbox_linhas_para_base: () => [200, []] }; x = await lerTarefas('fotografia');
check('P) sem retrato do ADVBOX: recusada, nenhum lote aberto', 'true|0', `${x.status >= 400}|${banco.filter(b => b.nome === 'importacao_lote_abrir').length}`);
bancoExtra = {};

for (const [n, e, o, s] of res) console.log(`[${s}] ${n}` + (s === 'OK' ? '' : `\n    esperado: ${e}\n    obtido:   ${o}`));
const falhas = res.filter(r => r[3] !== 'OK').length; console.log(`\n${res.length - falhas}/${res.length} verificações OK`);
process.exit(falhas ? 1 : 0);
