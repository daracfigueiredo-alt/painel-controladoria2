/* Tela "Visão geral" (0078) no Chromium, contra o banco LOCAL com dados FICTÍCIOS (o de tests/test_visao_geral.py, MANTER=1).
 * O cliente do Supabase é trocado por um substituto que chama as funções do banco local como o usuário do teste
 * (set role authenticated + request.jwt.claim.sub): as permissões testadas são as do banco, não as da tela.
 * Uso: node tests/e2e/testar_visao_geral.js   (precisa de playwright, python3 e psql). Nenhum acesso ao Supabase real. */
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const { execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path');

const RAIZ = path.resolve(__dirname, '..', '..');
const PAINEL = path.join(RAIZ, 'painel');
const OUT = path.join(__dirname, 'out');
const PG = ['-h', process.env.PGHOST || '/tmp', '-p', process.env.PGPORT || '5433', '-U', 'postgres', '-At', '-q', '-v', 'ON_ERROR_STOP=1'];
const DB = 'ctrl_visao_geral';
const ADMIN = '00000000-0000-0000-0000-00000000000a', COLAB = '00000000-0000-0000-0000-00000000000c', LIDER = '00000000-0000-0000-0000-0000000000d1';
const psql = sql => execFileSync('psql', [...PG, '-d', DB], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const res = []; const check = (n, esperado, obtido) => res.push([n, String(esperado), String(obtido), String(esperado) === String(obtido)]);

// ---------------------------------------------------------------- banco local: o mesmo cenário do teste do banco, sem a carga de 20.000 tarefas
execFileSync('python3', [path.join(RAIZ, 'tests', 'test_visao_geral.py')], { env: { ...process.env, MANTER: '1' }, stdio: ['ignore', 'ignore', 'inherit'] });
psql("delete from advbox_tarefas_cache where advbox_id::bigint >= 100000");

// ---------------------------------------------------------------- servidor: painel + ponte para as funções do banco local
const CAST = { p_dia: 'date', p_equipe: 'bigint', p_colaborador: 'bigint', p_chave: 'text', p_prazo: 'date', p_justificativa: 'text',
               p_inicio: 'date', p_fim: 'date', p_area: 'text' };
const lit = v => "'" + String(v).replace(/'/g, "''") + "'";
const valorSql = (k, v) => v === null || v === undefined ? `null::${CAST[k] || 'text'}` : lit(v) + '::' + (CAST[k] || 'text');
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const servidor = http.createServer((req, resp) => {
  let corpo = ''; req.on('data', c => corpo += c);
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST') {
      const { uid, nome, args } = JSON.parse(corpo || '{}');
      if (!/^[a-z_]+$/.test(nome || '') || !/^[0-9a-f-]{36}$/.test(uid || '')) { resp.writeHead(400); return resp.end(); }
      let out;
      try {
        const sql = nome === '__perfil' ? `select coalesce((select row_to_json(p)::text from (select papel, colaborador_id from perfis where user_id='${uid}') p),'null')`
          : `set role authenticated; set request.jwt.claim.sub = '${uid}'; select coalesce(to_json(${nome}(${Object.entries(args || {}).map(([k, v]) => `${k} => ${valorSql(k, v)}`).join(', ')}))::text,'null')`;
        let txt;
        try { txt = psql(sql); }
        catch (e) {   // função que devolve linhas (returns table): como o PostgREST, vira uma lista
          if (!/set-returning/.test(String(e.stderr))) throw e;
          txt = psql(sql.replace(/select coalesce\(to_json\((.*)\)::text,'null'\)$/s, (m, chamada) => `select coalesce((select jsonb_agg(t) from ${chamada} t)::text,'[]')`));
        }
        out = { data: JSON.parse(txt.split('\n').pop()), error: null };
      } catch (e) { out = { data: null, error: { message: String(e.stderr || e.message).replace(/^.*ERROR:\s*/s, '').split('\n')[0] } }; }
      resp.writeHead(200, { 'content-type': 'application/json' }); return resp.end(JSON.stringify(out));
    }
    const f = path.join(PAINEL, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (!f.startsWith(PAINEL) || !fs.existsSync(f)) { resp.writeHead(404); return resp.end(); }
    resp.writeHead(200, { 'content-type': TIPOS[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(resp);
  });
});
const FALSO_SUPABASE = `window.supabase = { createClient: () => {
  const uid = new URLSearchParams(location.search).get('uid');
  const post = (nome, args) => fetch('/rpc', { method: 'POST', body: JSON.stringify({ uid, nome, args }) }).then(r => r.json());
  const consulta = { select() { return this; }, eq() { return this; }, order() { return this; }, maybeSingle: () => post('__perfil', {}),
                     then(ok) { return Promise.resolve({ data: [], error: null }).then(ok); } };
  return { auth: { getSession: async () => ({ data: { session: { user: { id: uid, email: 'teste@x.invalid' } } } }), signOut: async () => ({}), signInWithPassword: async () => ({}) },
           from: () => Object.create(consulta), rpc: (nome, args) => post(nome, args),
           functions: { invoke: async () => ({ data: null, error: { message: 'sem funções no teste' } }) } };
} };`;

(async () => {
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${servidor.address().port}/`;
  const navegador = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const erros = [];
  async function abrir(uid, opcoes = {}) {
    const pag = await navegador.newPage({ viewport: { width: opcoes.largura || 1366, height: 900 }, deviceScaleFactor: opcoes.escala || 1 });
    pag.on('console', m => { if (m.type() === 'error') erros.push(m.text()); });
    pag.on('pageerror', e => erros.push(e.message));
    await pag.route('**/vendor/supabase-2.118.0.js', r => r.fulfill({ contentType: 'text/javascript', body: FALSO_SUPABASE }));
    await pag.goto(`${base}?uid=${uid}#/visao-geral`);
    await pag.locator('#vg-produtividade').waitFor();
    await pag.getByLabel('Dia do relatório').fill('2026-12-16');
    await pag.locator('.vg-imp-cab', { hasText: '16/12/2026' }).waitFor({ state: 'attached' });
    await pag.locator('#vg-cumprimento').waitFor();
    return pag;
  }
  const kpi = async (pag, secao, rotulo) => (await pag.locator(`#vg-${secao} .kpi`, { hasText: rotulo }).first().locator('.kpi-valor').innerText()).trim();

  // ---- controladoria
  let p = await abrir(ADMIN);
  check('Os 4 relatórios na Visão geral', '1. Produtividade diária|2. Prazos em aberto|3. Prazos fatais do dia seguinte|4. Cumprimento dos prazos fatais do dia',
    (await p.locator('.vg-secao h2').allInnerTexts()).join('|'));
  check('Fontes: Atlas e ADVBOX', true, /Atlas: 7 tarefas.*ADVBOX: 4 tarefas/.test(await p.locator('.vg-fontes').innerText()));
  check('1. Concluídas no dia', '3', await kpi(p, 'produtividade', 'Concluídas no dia'));
  const porCol = await p.locator('#vg-produtividade .vg-resumos > div').nth(1).locator('tbody tr').allInnerTexts();
  check('1. Por colaborador, com a equipe', 'Celeste|ANA ADVOGADA|1|0|1 # Gold|BRUNO ADVOGADO|1|0|1 # Gold|CAIO ADVBOX|0|1|1',
    porCol.map(t => t.split('\t').map(s => s.trim()).join('|')).join(' # '));
  check('2. Prazos em aberto (total e vencidos)', '8|1', `${await kpi(p, 'em-aberto', 'Em aberto')}|${await kpi(p, 'em-aberto', 'Vencidos')}`);
  const antes = await p.locator('#vg-em-aberto .vg-detalhe summary').innerText();
  await p.locator('#vg-em-aberto select').selectOption('todos');
  check('2. Lista: vencidos e do dia (4) e, ao pedir, todos (8)', 'Ver cada tarefa, por equipe e colaborador (4)|Ver cada tarefa, por equipe e colaborador (8)',
    `${antes}|${await p.locator('#vg-em-aberto .vg-detalhe summary').innerText()}`);
  check('3. Prazos fatais do dia seguinte (17/12)', '3', await kpi(p, 'dia-seguinte', 'Prazos fatais'));
  await p.locator('#vg-dia-seguinte .vg-detalhe summary').click();
  check('3. Responsável de cada prazo do dia seguinte', 'BRUNO ADVOGADO — 1|CAIO ADVBOX — 2',
    (await p.locator('#vg-dia-seguinte .vg-colab h5').allInnerTexts()).join('|'));
  check('4. Cumpridos, com atraso, em aberto', '2|1|2',
    `${await kpi(p, 'cumprimento', 'Cumpridos')}|${await kpi(p, 'cumprimento', 'Cumpridos com atraso')}|${await kpi(p, 'cumprimento', 'Em aberto')}`);
  const naoCumpridos = await p.locator('#vg-cumprimento .vg-nao-cumpridos tbody tr').allInnerTexts();
  check('4. Não cumpridos destacados, com justificativa e responsável', 3, naoCumpridos.length);
  check('4. Justificativa do pedido de reagendamento aparece', true, naoCumpridos.some(t => /Audiência no mesmo dia/.test(t)));

  // CSV do relatório 4
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#vg-cumprimento').getByRole('button', { name: 'Baixar planilha (CSV)' }).click()]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  check('CSV do cumprimento: nome, cabeçalho e linhas', 'cumprimento_prazos_fatais_2026-12-16.csv|true|true', `${dl.suggestedFilename()}|${csv.startsWith('\ufeffEquipe;Colaborador;Sistema;Tarefa')}|${/Recurso A2.*Em aberto/.test(csv)}`);
  // impressão de um relatório só
  await p.evaluate(() => { document.body.classList.add('imprimindo-vg'); document.querySelector('#vg-produtividade').classList.add('vg-impresso'); });
  await p.emulateMedia({ media: 'print' });
  check('Imprimir um relatório: só ele aparece, sem filtros nem botões', 'true|false|false|false',
    [await p.locator('#vg-produtividade').isVisible(), await p.locator('#vg-em-aberto').isVisible(), await p.locator('.filtros-barra').isVisible(),
     await p.locator('#vg-produtividade .vg-acoes').isVisible()].join('|'));
  await p.emulateMedia({ media: 'screen' });
  await p.evaluate(() => { document.body.classList.remove('imprimindo-vg'); document.querySelector('.vg-impresso').classList.remove('vg-impresso'); });
  // os indicadores de antes continuam, recolhidos
  await p.locator('.vg-antes summary').click();
  await p.locator('.vg-antes').getByText(/Posição atual|Não foi possível/).first().waitFor();
  check('Indicadores de antes continuam (recolhidos)', true, (await p.locator('.vg-antes').innerText()).includes('Posição atual'));
  await p.close();

  // ---- peticionador: só as próprias, registra a justificativa do próprio prazo
  p = await abrir(COLAB, { escala: 2 });
  check('Peticionador: só ANA nas listas', 'ANA ADVOGADA', [...new Set((await p.locator('.vg-colab h5').allTextContents()).map(t => t.split(' — ')[0]))].join('|'));
  const linhaA2 = p.locator('#vg-cumprimento .vg-nao-cumpridos tr', { hasText: 'Recurso A2' });
  await linhaA2.getByRole('button', { name: 'Nova justificativa' }).click();
  await linhaA2.getByLabel('Justificativa do prazo em aberto').fill('Cliente pediu para aguardar o acordo');
  await linhaA2.getByRole('button', { name: 'Salvar' }).click();
  await p.locator('#vg-cumprimento .vg-nao-cumpridos tr', { hasText: 'Cliente pediu para aguardar o acordo' }).waitFor();
  check('Justificativa registrada pela tela e gravada no banco', '1', psql("select count(*) from prazo_justificativas where justificativa = 'Cliente pediu para aguardar o acordo'"));
  fs.mkdirSync(OUT, { recursive: true });
  await p.locator('#vg-cumprimento').screenshot({ path: path.join(OUT, 'visao_geral_cumprimento.png') });
  await p.close();

  // ---- líder (Gold) e celular
  p = await abrir(LIDER, { largura: 390 });
  check('Líder: só a equipe Gold', 'Gold', [...new Set((await p.locator('.vg-equipe > h4').allTextContents()).map(t => t.split(' — ')[0]))].join('|'));
  check('Celular (390 px): sem rolagem horizontal da página', true, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.close();

  check('Sem erros no console', '', erros.join(' | '));
  await navegador.close(); servidor.close();
  for (const [n, e, o, ok] of res) console.log(`[${ok ? 'OK' : 'FALHA'}] ${n}` + (ok ? '' : `\n    esperado: ${e}\n    obtido:   ${o}`));
  const falhas = res.filter(r => !r[3]).length; console.log(`\n${res.length - falhas}/${res.length} verificações OK`);
  execFileSync('psql', [...PG, '-d', 'postgres', '-c', `drop database if exists ${DB}`]);
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
