// Teste da leitura de tarefas da advbox-sync (18/12/2026). Simulador do ADVBOX e do banco, sem rede e sem dados reais.
//   node tests/advbox/testar_leitura_tarefas.mjs   (Node 22+; converte o TypeScript da função na hora)
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import mod from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url';
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fonte = fs.readFileSync(path.join(raiz, 'supabase/functions/advbox-sync/index.ts'), 'utf8');
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'advbox-')), 'advbox.mjs');
fs.writeFileSync(tmp, mod.stripTypeScriptTypes(fonte, { mode: 'transform' }));

let handler = null; const env = { ADVBOX_API_TOKEN: 'token-ficticio', ADVBOX_PAUSA_MS: '0', SUPABASE_URL: 'https://banco.local', SUPABASE_ANON_KEY: 'anon' };
globalThis.Deno = { env: { get: k => env[k] }, serve: h => { handler = h; }, createHttpClient: () => ({ close() {} }) };

let cenario = null; const banco = [];
globalThis.fetch = async (url, op = {}) => {
  const u = new URL(url);
  if (u.hostname === 'banco.local') {
    const nome = u.pathname.split('/').pop(); const args = JSON.parse(op.body || '{}'); banco.push({ nome, args });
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
async function lerTarefas() {
  banco.length = 0;
  const r = await handler(new Request('https://f/advbox-sync', { method: 'POST', headers: { Authorization: 'Bearer usuario', 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: 'tarefas' }) }));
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

for (const [n, e, o, s] of res) console.log(`[${s}] ${n}` + (s === 'OK' ? '' : `\n    esperado: ${e}\n    obtido:   ${o}`));
const falhas = res.filter(r => r[3] !== 'OK').length; console.log(`\n${res.length - falhas}/${res.length} verificações OK`);
process.exit(falhas ? 1 : 0);
