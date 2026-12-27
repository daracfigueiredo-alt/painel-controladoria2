/* Tela do menu Financeiro (0076) no Chromium, contra o banco LOCAL com dados FICTÍCIOS.
 * O cliente do Supabase é trocado por um substituto que chama as funções do banco local como o usuário do teste
 * (set role authenticated + request.jwt.claim.sub): as permissões testadas são as do banco, não as da tela.
 * Uso: PGPORT=5433 node tests/e2e/testar_financeiro.js   (precisa de playwright e do psql). Nenhum acesso ao Supabase real. */
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const { execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');

const RAIZ = path.resolve(__dirname, '..', '..');
const PAINEL = process.env.PAINEL || path.join(RAIZ, 'painel');
const MIG = path.join(RAIZ, 'supabase', 'migrations');
const PG = ['-h', process.env.PGHOST || '/tmp', '-p', process.env.PGPORT || '5433', '-U', 'postgres', '-At', '-q', '-v', 'ON_ERROR_STOP=1'];
const DB = 'ctrl_e2e_financeiro';
const ADMIN = '00000000-0000-0000-0000-00000000000a', DIR = '00000000-0000-0000-0000-00000000000d', PETIC = '00000000-0000-0000-0000-00000000000c';
const psql = (sql, db = DB) => execFileSync('psql', [...PG, '-d', db], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const res = []; const check = (n, esperado, obtido) => res.push([n, String(esperado), String(obtido), String(esperado) === String(obtido)]);

// ---------------------------------------------------------------- banco local
psql(`drop database if exists ${DB}; create database ${DB};`, 'postgres');
for (const f of [path.join(RAIZ, 'tests', '00_stub_supabase_local.sql'), ...fs.readdirSync(MIG).sort().map(f => path.join(MIG, f))])
  execFileSync('psql', [...PG, '-d', DB, '-f', f], { stdio: ['ignore', 'ignore', 'pipe'] });
psql(`
insert into auth.users (id, email) select u::uuid, u || '@x.invalid' from unnest(array['${ADMIN}','${DIR}','${PETIC}',
  '00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000005']) u;
insert into colaboradores (id, nome_advbox) overriding system value values (910,'LIDER PRIME'),(911,'ASSIST PRIME'),(950,'LIDER EXITOS'),(951,'ASSIST EXITOS'),(960,'SOCIO FICTICIO');
insert into perfis (user_id, papel, colaborador_id) values ('${ADMIN}','admin',null),('${DIR}','diretoria',null),('${PETIC}','colaborador',911),
  ('00000000-0000-0000-0000-000000000001','lider',910),('00000000-0000-0000-0000-000000000005','lider',950);
insert into lideres_equipes (user_id, equipe_id) values ('00000000-0000-0000-0000-000000000001',1),('00000000-0000-0000-0000-000000000005',5);
insert into equipes_assistentes (equipe_id, colaborador_id) values (1,911),(5,951);
insert into atlas_clientes (id, nome, codigo, nome_norm) values (gen_random_uuid(),'C910 - ALFA MIX DISTRIBUIDORA','C910','ALFA MIX DISTRIBUIDORA LTDA'),
  (gen_random_uuid(),'E900 - Oficina Andorinha','E900','OFICINA ANDORINHA');`);
const LINHAS = [
  { codigo: 'I910', cliente: 'Alfa Mix Distribuidora Ltda', carteira: 'Imperium', entrada: 2000, mensalidade: 1000, mensalidades_12m: 12000, data_formalizacao: '2026-05-18' },
  { codigo: 'E900', cliente: 'Oficina Andorinha', carteira: 'Êxitos', entrada: 1000, mensalidade: 500, mensalidades_12m: 6000, entradas_aditivos: 250, data_formalizacao: '2026-11-15' },
  { codigo: 'X1', cliente: 'Cliente desconhecido', carteira: 'Prime 2', entrada: 100, mensalidade: 100, mensalidades_12m: 1200, data_formalizacao: '2026-09-11' }];
psql(`set role authenticated; set request.jwt.claim.sub = '${DIR}';
select fin_importar_contratos('${JSON.stringify(LINHAS)}'::jsonb, 'teste', 'Carga fictícia do teste da tela');`);

// ---------------------------------------------------------------- servidor: painel + ponte para as funções do banco local
const CAST = { p_ano: 'int', p_ids: 'bigint[]', p_equipe_id: 'bigint', p_motivo: 'text', p_itens: 'jsonb', p_linhas: 'jsonb', p_origem: 'text' };
const lit = v => "'" + String(v).replace(/'/g, "''") + "'";
function valorSql(k, v) {
  if (v === null || v === undefined) return `null::${CAST[k] || 'text'}`;
  if (CAST[k] === 'jsonb') return lit(JSON.stringify(v)) + '::jsonb';
  if (CAST[k] === 'bigint[]') return `array[${v.map(Number).join(',')}]::bigint[]`;
  return lit(v) + '::' + (CAST[k] || 'text');
}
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
        out = { data: JSON.parse(psql(sql).split('\n').pop()), error: null };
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

// planilha fictícia no formato do levantamento (abas Q1 e Q4), escrita pelo Python (openpyxl), sem fórmulas
function planilhaFicticia() {
  const arq = path.join(os.tmpdir(), 'levantamento_ficticio.xlsx');
  execFileSync('python3', ['-c', `
import openpyxl, sys
wb = openpyxl.Workbook(); wb.active.title = 'Relatório Executivo'; wb.active['A1'] = 'capa'
ws = wb.create_sheet('Q1 Clientes')
ws.append(['Código','Cliente','Carteira','Entrada contratual','Mensalidade vigente','Total projetado 12 meses','Entradas de aditivos','Mensalidades em 12 meses','Valores extraordinários','Impacto dos aditivos (12m)','Aditivo(s)','Base da classificação da carteira','Data de formalização/registro','Status do contrato (Chat)','Fonte dos valores','Documento de origem','Observações'])
ws.append(['I910','Alfa Mix Distribuidora Ltda','Imperium',2000,1100,None,0,13200,0,0,'-','declarada','18/05/2026','Assinado','Contrato (PDF)','x.pdf',None])
ws.append(['E900','Oficina Andorinha','Êxitos',1000,500,None,250,6000,0,0,'E900 (aditivo)','declarada','15/11/2026','Assinado','Contrato (PDF)','y.pdf','obs'])
ws.append(['X1','Cliente desconhecido','Prime 2',100,100,None,0,1200,0,0,'-','declarada','11/09/2026','Assinado','Chat','z',None])
ws.append(['N1','Cliente Novo Ficticio','Celeste',300,200,None,0,None,0,0,'-','declarada','01/12/2026','Pendente','Chat','w',None])
q4 = wb.create_sheet('Q4 Pendências'); q4.append(['Tipo de pendência','Código','Cliente','Carteira','Descrição','Ação sugerida']); q4.append(['Contrato sem assinatura','N1','x','Celeste','d','a'])
wb.save(sys.argv[1])`, arq]);
  return arq;
}

(async () => {
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${servidor.address().port}/`;
  const navegador = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const erros = [];
  async function abrir(uid, hash, largura = 1366) {
    const pag = await navegador.newPage({ viewport: { width: largura, height: 900 } });
    pag.on('console', m => { if (m.type() === 'error') erros.push(m.text()); });
    pag.on('pageerror', e => erros.push(e.message));
    await pag.route('**/vendor/supabase-2.118.0.js', r => r.fulfill({ contentType: 'text/javascript', body: FALSO_SUPABASE }));
    await pag.goto(`${base}?uid=${uid}#/${hash}`);
    return pag;
  }
  const texto = async (pag, sel) => (await pag.locator(sel).first().innerText()).trim();

  // ---- diretoria: resumo
  let p = await abrir(DIR, 'financeiro');
  await p.getByRole('heading', { name: 'Por equipe — 2026' }).waitFor();
  check('Menu Financeiro visível para a diretoria', 2, await p.locator('#menu a[href^="#/financeiro"]').count());
  const linhaEx = p.locator('section.cartao').filter({ hasText: 'Por equipe' }).locator('tr', { hasText: 'Êxitos' });
  const celulas = await linhaEx.locator('td').allInnerTexts();
  check('Êxitos: novembro = entrada + aditivo (R$ 1.250)', 'R$ 1.250', celulas[13].replace(/\s/g, ' '));
  check('Êxitos: total de 2026 (R$ 1.750)', 'R$ 1.750', celulas[15].replace(/\s/g, ' '));
  const cel = await p.locator('section.cartao').filter({ hasText: 'Por equipe' }).locator('tr.linha-total td').allInnerTexts();
  check('Linha "Total do escritório"', 'Total do escritório', cel[0]);
  check('Sem equipe aparece (X1, Prime 2 extinta)', 1, await p.locator('section.cartao').filter({ hasText: 'Por equipe' }).locator('tr', { hasText: 'Sem equipe definida' }).count());
  const lm = await p.locator('section.cartao').filter({ hasText: 'Por membro' }).locator('tr', { hasText: 'LIDER EXITOS' }).locator('td').allInnerTexts();
  check('Membro sem divisão: valor da equipe (R$ 1.750) e aviso de divisão pendente', 'R$ 1.750|1',
    `${lm[15].replace(/\s/g, ' ')}|${await p.locator('section.cartao', { hasText: 'Por membro' }).locator('.aviso-info', { hasText: 'custos de cada colaborador' }).count()}`);
  check('Nenhum campo de percentual na tela', 0, await p.locator('input[type=number]').count());
  check('Aviso de equipes a confirmar com link', 1, await p.locator('.aviso a[href="#/financeiro-clientes"]').count());

  // troca de ano
  await p.getByLabel('Ano').selectOption('2027');
  await p.getByRole('heading', { name: 'Por equipe — 2027' }).waitFor();
  const c27 = await p.locator('section.cartao').filter({ hasText: 'Por equipe' }).locator('tr', { hasText: 'Êxitos' }).locator('td').allInnerTexts();
  check('2027: Êxitos R$ 5.500', 'R$ 5.500', c27[15].replace(/\s/g, ' '));

  // CSV
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Baixar planilha (CSV)' }).click()]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  check('CSV com cabeçalho e separador ;', true, csv.startsWith('﻿Tipo;Nome;Equipe;Papel;Jan/2027'));
  await p.close();

  // ---- diretoria: equipe de cada cliente
  p = await abrir(DIR, 'financeiro-clientes');
  await p.getByRole('heading', { name: 'Alterar a equipe' }).waitFor();
  const linhas = () => p.locator('section.cartao table tbody tr');
  check('Filtro inicial "Precisam de atenção": I910 (sugerida) e X1 (sem equipe)', 2, await linhas().count());
  check('I910: Celeste sugerida pelo Atlas, carteira Imperium extinta', true,
    /Imperium\s*extinta.*C910.*Celeste\s*a confirmar/s.test((await p.locator('tr', { hasText: 'I910' }).innerText())));
  await p.getByLabel('Selecionar X1').check();
  await p.getByLabel('Nova equipe').selectOption({ label: 'Prime' });
  await p.getByLabel('Motivo da alteração').fill('curto');
  await p.getByRole('button', { name: 'Mover selecionados' }).click();
  await p.locator('.aviso-erro').waitFor();
  check('Motivo curto recusado pelo banco', true, (await p.locator('.aviso-erro').innerText()).includes('motivo'));
  await p.getByLabel('Motivo da alteração').fill('Carteira Prime 2 incorporada pela Prime');
  await p.getByRole('button', { name: 'Mover selecionados' }).click();
  await p.locator('.aviso-ok').waitFor();
  check('Mensagem de sucesso', '1 cliente(s) passaram para Prime.', await texto(p, '.aviso-ok'));
  check('X1 agora na Prime, confirmada (banco)', 'Prime|true', psql("select e.nome||'|'||c.equipe_confirmada from fin_contratos c join equipes e on e.id=c.equipe_id where codigo='X1'"));
  await p.getByLabel('Selecionar I910').check();
  await p.getByLabel('Motivo da alteração').fill('Conferido com a diretoria');
  await p.getByRole('button', { name: 'Confirmar a equipe sugerida' }).click();
  await p.locator('.aviso-ok').waitFor();
  check('Nenhum cliente precisa de atenção depois', 'Nenhum cliente nesta seleção.', await texto(p, 'td.vazio'));
  await p.getByLabel('Buscar cliente').fill('andorinha');
  await p.locator('select').filter({ hasText: 'Todos' }).first().selectOption('todos');
  check('Busca sem acento acha "Oficina Andorinha"', 1, await linhas().count());

  // importação pelo navegador (abas "Q1 Clientes" e "Q4 Pendências"; N1 sem "Mensalidades em 12 meses" -> 12 × mensalidade)
  await p.getByLabel('Planilha do levantamento (.xlsx)').setInputFiles(planilhaFicticia());
  await p.getByLabel('Motivo da importação').fill('Levantamento fictício de teste');
  await p.getByRole('button', { name: 'Importar levantamento' }).click();
  await p.locator('section.cartao', { hasText: 'Importar levantamento' }).locator('.aviso-ok').waitFor();
  check('Importação: 4 lidos, 1 novo, 3 atualizados', true, /4 cliente\(s\) lidos: 1 novo\(s\), 3 atualizado\(s\)/.test(await texto(p, 'section.cartao:has-text("Importar levantamento") .aviso-ok')));
  check('Valores atualizados e equipe confirmada mantida (I910)', '1100.00|Celeste|true',
    psql("select c.mensalidade||'|'||e.nome||'|'||c.equipe_confirmada from fin_contratos c join equipes e on e.id=c.equipe_id where codigo='I910'"));
  check('N1: 12 × mensalidade, Celeste pelo contrato, pendência da Q4', '2700.00|Celeste|contrato|Contrato sem assinatura',
    psql("select c.total_12m||'|'||e.nome||'|'||c.equipe_origem||'|'||array_to_string(c.pendencias,',') from fin_contratos c join equipes e on e.id=c.equipe_id where codigo='N1'"));
  await p.close();

  // ---- celular: sem rolagem lateral da página (tabelas rolam dentro do cartão)
  p = await abrir(ADMIN, 'financeiro', 390);
  await p.getByRole('heading', { name: /Por equipe/ }).waitFor();
  check('Celular: página sem rolagem lateral', true, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  check('Administrador também abre', 1, await p.getByRole('heading', { name: 'Honorários por equipe e por membro' }).count());
  await p.close();

  // ---- peticionador: nem vê o menu; o link direto cai na área padrão
  p = await abrir(PETIC, 'financeiro');
  await p.locator('#menu .menu-grupo-titulo').first().waitFor();   // menu recolhível: os itens começam escondidos
  await p.waitForTimeout(300);
  check('Peticionador não vê o grupo Financeiro', 0, await p.locator('#menu', { hasText: 'Financeiro' }).count());
  check('Link direto não abre a área', 'minha-pauta', await p.evaluate(() => location.hash.replace('#/', '')));
  check('Banco recusa o peticionador mesmo assim', true, await p.evaluate(async () =>
    (await fetch('/rpc', { method: 'POST', body: JSON.stringify({ uid: new URLSearchParams(location.search).get('uid'), nome: 'fin_resumo', args: { p_ano: 2026 } }) }).then(r => r.json())).error.message.includes('Acesso restrito')));
  await p.close();

  const errosFin = erros.filter(e => !/sem funções no teste|Failed to load resource/.test(e));
  check('Console sem erros', '', errosFin.join(' | '));
  await navegador.close(); servidor.close();
  psql(`drop database if exists ${DB}`, 'postgres');
  for (const [n, e, o, ok] of res) if (!ok) console.log(`FALHA: ${n}\n  esperado: ${e}\n  obtido:   ${o}`);
  const ok = res.filter(r => r[3]).length;
  console.log(`\n${ok}/${res.length} verificações OK`);
  process.exit(ok === res.length ? 0 : 1);
})().catch(e => { console.error(e); servidor.close(); process.exit(1); });
