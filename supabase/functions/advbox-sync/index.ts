// Edge Function advbox-sync — ponte entre o painel da controladoria e a API do ADVBOX (0072, 01/12/2026).
// * O token da API do ADVBOX fica SÓ no segredo ADVBOX_API_TOKEN desta função (nunca no painel nem na extensão).
// * Quem chama é a controladoria logada no painel (o banco confere o papel antes de qualquer chamada ao ADVBOX)
//   ou o agendamento (pg_cron), com o segredo CRON_SECRET (= Vault atlas_cron_secret).
// * Limites da API (por conta): GET 30/min; POST 500/dia por rota. Aqui: ~1 GET a cada 2,1 s e espera no 429.
// Ações (POST JSON {acao}):
//   testar        -> GET /settings (confere o token; guarda usuários e tipos de tarefa; liga usuários aos colaboradores)
//   tarefas       -> GET /posts (pendentes desde advbox_tarefas_desde + concluídas recentes) -> retrato advbox_tarefas_cache;
//                    pelo painel, com advbox_tarefas_na_base ligado, responde base_pendente (o painel chama "fotografia" em seguida)
//   fotografia    -> (0083) fotografia nova da base (Atlas da base atual + retrato do ADVBOX), montada no banco
//   publicacoes   -> GET /publications (recebidas nos últimos N dias) -> varredura completa + double check Webjur × ADVBOX
//   processos     -> GET /lawsuits (todos) -> advbox_processos; {enviar_cadastro: true} manda ao cadastro de processos no Atlas
//   andamentos    -> GET /last_movements (últimos N dias) -> advbox_andamentos
//   criar_tarefa  -> POST /posts de um pedido confirmado no painel (advbox_criacoes)
//   conferir_criacao -> pedido sem resposta ("verificar"): procura no ADVBOX se a tarefa foi criada

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? '';
const SB_SERVICO = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PAUSA_MS = Number(Deno.env.get('ADVBOX_PAUSA_MS') ?? '2100');
const LIMITE_EXECUCAO_MS = Number(Deno.env.get('ADVBOX_LIMITE_MS') ?? '130000');   // a Edge Function para em ~150 s

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resp = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const BLOCO_BASE = 500;      // linhas por parte da fotografia da base (0082; banco sem a 0083)
const BLOCO_CARGA = 2000;    // 0083: linhas por chamada de importacao_lote_carregar (só guarda, não processa)
const BLOCO_RETRATO = 500;   // 0083: tarefas por chamada de advbox_tarefas_gravar (2.000 levavam de 9 a 14 s no banco real)

class ErroAdvbox extends Error {
  constructor(public status: number, public code: string, msg: string, public extra: unknown = null) { super(msg); }
}
const dormir = (ms: number) => new Promise(r => setTimeout(r, ms));

let API = 'https://app.advbox.com.br/api/v1';
let ultimoGet = 0;
let inicioExecucao = Date.now();   // reiniciado a cada chamada: o Supabase reaproveita a mesma instância entre chamadas

async function advbox(metodo: 'GET' | 'POST', caminho: string, params: Record<string, unknown> = {}, corpo: unknown = null, tentativa = 1): Promise<any> {
  const token = (Deno.env.get('ADVBOX_API_TOKEN') ?? '').trim();
  if (!token) throw new ErroAdvbox(500, 'sem_token', 'O token da API do ADVBOX ainda não foi configurado (segredo ADVBOX_API_TOKEN da função advbox-sync).');
  if (Date.now() - inicioExecucao > LIMITE_EXECUCAO_MS) throw new ErroAdvbox(504, 'tempo', 'Tempo da execução esgotado: leitura interrompida sem gravar o parcial.');
  if (metodo === 'GET') {
    const falta = ultimoGet + PAUSA_MS - Date.now();
    if (falta > 0) await dormir(falta);
    ultimoGet = Date.now();
  }
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  const url = `${API}${caminho}${q.toString() ? '?' + q : ''}`;
  let r: Response;
  // POST cria tarefa: conexão própria e descartável. Com conexão reaproveitada, o cliente HTTP do Deno reenvia
  // sozinho a requisição quando a conexão cai no meio — o que criaria a tarefa duas vezes (achado do teste, 01/12/2026).
  const cliente = metodo === 'POST' ? Deno.createHttpClient({ poolMaxIdlePerHost: 0 }) : undefined;
  try {
    r = await fetch(url, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(corpo ? { 'Content-Type': 'application/json' } : {}),
                 ...(metodo === 'POST' ? { Connection: 'close' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      ...(cliente ? { client: cliente } : {}),
    } as RequestInit);
  } catch (e) {
    cliente?.close();
    throw new ErroAdvbox(503, 'sem_resposta', `ADVBOX sem resposta: ${(e as Error).message}`);
  }
  const txt = await r.text();
  cliente?.close();
  let j: any = null; try { j = JSON.parse(txt); } catch { /* não JSON */ }
  if (r.status === 429 && metodo === 'GET' && tentativa <= 3) {
    const espera = Math.min(Number(r.headers.get('Retry-After') ?? '30') || 30, 60) * 1000;
    await dormir(espera); ultimoGet = Date.now();
    return advbox(metodo, caminho, params, corpo, tentativa + 1);
  }
  if (!r.ok) {
    const msg = j?.message ?? j?.error ?? `ADVBOX respondeu ${r.status}`;
    const det = j?.errors ? ' — ' + Object.entries(j.errors).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(' ') : v}`).join('; ') : '';
    const code = r.status === 401 ? 'token_recusado' : r.status === 429 ? 'limite' : r.status === 422 ? 'validacao' : r.status >= 500 ? 'erro_advbox' : 'recusado';
    throw new ErroAdvbox(r.status, code, msg + det, j);
  }
  if (j === null) throw new ErroAdvbox(502, 'resposta_invalida', 'O ADVBOX devolveu uma resposta que não é JSON.');
  return j;
}

// lê todas as páginas de uma listagem paginada (offset/limit, totalCount)
async function todas(caminho: string, params: Record<string, unknown>, limite: number, maxItens = 20000) {
  const itens: any[] = []; let offset = 0; let total = 0;
  do {
    const j = await advbox('GET', caminho, { ...params, limit: limite, offset });
    const dados = Array.isArray(j.data) ? j.data : [];
    total = Number(j.totalCount ?? dados.length);
    itens.push(...dados);
    offset += dados.length;
    if (dados.length === 0) break;
    if (itens.length > maxItens) throw new ErroAdvbox(500, 'itens_demais', `Mais de ${maxItens} itens em ${caminho}: leitura interrompida por segurança.`);
  } while (offset < total);
  if (itens.length < total) throw new ErroAdvbox(502, 'leitura_incompleta', `${caminho}: lidos ${itens.length} de ${total}. Nada foi gravado.`);
  return { itens, total };
}

// ---- tarefas (/posts): leitura tolerante (18/12/2026)
// Erro real: "/posts: lidos 725 de 760" e "727 de 763" — o totalCount da API passava da quantidade que a listagem
// devolvia, e a função descartava tudo. Aqui: junta por id (sem duplicar), guarda o diagnóstico de cada página,
// faz uma segunda passada só para completar e aceita uma diferença pequena (gravando um aviso).
// As outras leituras (publicações, processos, andamentos) continuam com todas(), sem mudança.
export const TOLERANCIA_ABS = 40, TOLERANCIA_PCT = 0.02;
export const tolerancia = (total: number) => Math.max(TOLERANCIA_ABS, Math.ceil(total * TOLERANCIA_PCT));
// 21/12/2026: leitura real de 18/12 (concluídas 19/09–18/12): 5.020 de 5.152, e a segunda passada devolveu
// exatamente as mesmas páginas (mesmos ids, 0 novas). A falta está no totalCount do ADVBOX, não na leitura.
// Quando as duas passadas coincidem, aceita até TOLERANCIA_ESTAVEL_PCT (com aviso); acima disso, erro.
export const TOLERANCIA_ESTAVEL_PCT = 0.05;
export const toleranciaEstavel = (total: number) => Math.max(tolerancia(total), Math.ceil(total * TOLERANCIA_ESTAVEL_PCT));

export async function lerPosts(params: Record<string, unknown>, limite = 1000, maxItens = 20000) {
  const mapa = new Map<string, any>();
  const paginas: any[] = [];
  let total = 0, maiorPagina = 0;
  const passada = async (n: number) => {
    let offset = 0, voltas = 0;
    for (;;) {
      const j = await advbox('GET', '/posts', { ...params, limit: limite, offset });
      const dados: any[] = Array.isArray(j.data) ? j.data : [];
      const tot = Number(j.totalCount ?? dados.length);
      if (Number.isFinite(tot)) total = Math.max(total, tot);
      let novos = 0, repetidos = 0, semId = 0;
      for (const p of dados) {
        if (p == null || p.id == null) { semId++; continue; }
        const k = String(p.id);
        if (mapa.has(k)) repetidos++; else { mapa.set(k, p); novos++; }
      }
      maiorPagina = Math.max(maiorPagina, dados.length);
      paginas.push({ passada: n, offset, recebidos: dados.length, novos, repetidos, sem_id: semId, total_api: tot,
                     primeiro_id: dados[0]?.id ?? null, ultimo_id: dados[dados.length - 1]?.id ?? null });
      if (mapa.size > maxItens) throw new ErroAdvbox(500, 'itens_demais', `Mais de ${maxItens} itens em /posts: leitura interrompida por segurança.`);
      if (dados.length === 0) break;
      offset += dados.length;
      if (offset >= tot || ++voltas > 200) break;
    }
  };
  await passada(1);
  let segunda = false;
  if (mapa.size < total) {
    // segunda passada só se couber no tempo da execução (cada leitura espera PAUSA_MS pelo limite de 30/min)
    const leituras = Math.ceil(total / Math.max(maiorPagina, 1)) + 1;
    if (Date.now() - inicioExecucao + leituras * (PAUSA_MS + 3000) < LIMITE_EXECUCAO_MS) { segunda = true; await passada(2); }
  }
  const unicos = mapa.size, diferenca = Math.max(total - unicos, 0);
  // estável = a segunda passada leu o mesmo tanto, sem nenhuma tarefa nova.
  // repetidos = só os da 1ª passada (a 2ª é conferência e repete por natureza; teste real de 21/12/2026 mostrava 5.721 "repetidas")
  const soma = (n: number, campo: string) => paginas.filter(p => p.passada === n).reduce((s, p) => s + p[campo], 0);
  const estavel = segunda && soma(2, 'novos') === 0 && soma(2, 'recebidos') === soma(1, 'recebidos');
  const permitido = estavel ? toleranciaEstavel(total) : tolerancia(total);
  const diag = { filtro: params, total_api: total, recebidos: paginas.reduce((s, p) => s + p.recebidos, 0), unicos,
                 repetidos: soma(1, 'repetidos'), conferidas: soma(2, 'recebidos'), diferenca, tolerancia: permitido, estavel,
                 segunda_passada: segunda, paginas };
  if (diferenca > permitido) {
    throw new ErroAdvbox(502, 'leitura_incompleta', `/posts: lidos ${unicos} de ${total}. Nada foi gravado.`, diag);
  }
  return { itens: [...mapa.values()], total, diag };
}

async function rpc(token: string, nome: string, args: Record<string, unknown>) {
  const servico = SB_SERVICO !== '' && token === `Bearer ${SB_SERVICO}`;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${nome}`, {
    method: 'POST',
    headers: { apikey: servico ? SB_SERVICO : SB_KEY, Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  if (!r.ok) {
    let m = txt; try { m = JSON.parse(txt).message ?? txt; } catch { /* texto */ }
    throw new ErroAdvbox(r.status, 'erro_banco', m);
  }
  return txt ? JSON.parse(txt) : null;
}

async function sha256(texto: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const isoDia = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);   // dia em Brasília
const somaDias = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ------------------------------------------------------------------------------- ações
async function testar(token: string) {
  const s = await advbox('GET', '/settings');
  const r = await rpc(token, 'advbox_settings_gravar', { p_dados: s });
  return { ...r, etapas: (s.stages ?? []).length, tipos_de_processo: (s.lawsuit_types ?? []).length };
}

// 0082 (27/12/2026): uma leitura de tarefas por vez. Em 21/12/2026 duas leituras rodaram juntas e o fechamento de uma
// apagou o que a outra tinha gravado. A vaga é tomada antes de ler o ADVBOX (outra leitura é recusada logo) e
// liberada no fechamento; em erro, aqui. Banco sem a 0082 (404): segue como antes.
async function tarefas(token: string, cfg: any, gravarBase: boolean) {
  const inicio = new Date(); const carimbo = inicio.toISOString();
  let vaga = false;
  try { await rpc(token, 'advbox_leitura_iniciar', { p_carimbo: carimbo }); vaga = true; }
  catch (e) { if ((e as ErroAdvbox).status !== 404) throw new ErroAdvbox(409, 'leitura_em_andamento', (e as Error).message); }
  try { return await lerTarefas(token, cfg, gravarBase, inicio, carimbo); }
  catch (e) { if (vaga) { try { await rpc(token, 'advbox_leitura_liberar', { p_carimbo: carimbo }); } catch { /* vence em 15 min */ } } throw e; }
}

async function lerTarefas(token: string, cfg: any, gravarBase: boolean, inicio: Date, carimbo: string) {
  const hoje = cfg.hoje as string;
  // 1) pendentes e concluídas com data a partir de advbox_tarefas_desde (até 1 ano à frente).
  //    A API recusa intervalo maior que 1 ano (erro real de 01/12/2026, 19:27): lê em janelas de até 365 dias.
  const fim = somaDias(hoje, 365);
  const porData = { itens: [] as any[], total: 0 };
  const diagnostico: any[] = [];   // 18/12/2026: por janela, o que veio em cada página (fica no histórico de execuções)
  for (let ini = String(cfg.tarefas_desde), n = 0; ini <= fim; n++) {
    if (n > 20) throw new ErroAdvbox(500, 'janelas_demais', 'advbox_tarefas_desde muito antigo: mais de 20 anos de tarefas.');
    const ate = somaDias(ini, 364) < fim ? somaDias(ini, 364) : fim;
    const j = await lerPosts({ date_start: ini, date_end: ate }, 1000);
    porData.itens.push(...j.itens); porData.total += j.total; diagnostico.push(j.diag);
    ini = somaDias(ate, 1);
  }
  // 2) concluídas nos últimos N dias (inclusive as com data anterior ao corte)
  const concl = await lerPosts({ completed_start: somaDias(hoje, -Number(cfg.concluidas_dias || 90)), completed_end: hoje }, 1000);
  diagnostico.push(concl.diag);
  const mapa = new Map<string, any>();
  for (const p of [...porData.itens, ...concl.itens]) if (p && p.id != null) mapa.set(String(p.id), p);
  const posts = [...mapa.values()];
  if (posts.length === 0) throw new ErroAdvbox(422, 'sem_tarefas', 'O ADVBOX não devolveu nenhuma tarefa: o retrato anterior foi mantido.');
  for (let i = 0; i < posts.length; i += BLOCO_RETRATO) await rpc(token, 'advbox_tarefas_gravar', { p_carimbo: carimbo, p_posts: posts.slice(i, i + BLOCO_RETRATO) });
  const retrato = await rpc(token, 'advbox_tarefas_fechar', { p_carimbo: carimbo });
  const r: Record<string, unknown> = { lidas: posts.length, por_data: porData.total, concluidas_recentes: concl.total, retrato };
  // diferença dentro da tolerância: grava e avisa (antes descartava tudo)
  const faltas = diagnostico.filter(d => d.diferenca > 0);
  r.leitura = { total_api: diagnostico.reduce((s, d) => s + d.total_api, 0), recebidos: diagnostico.reduce((s, d) => s + d.recebidos, 0),
                unicos: posts.length, repetidos: diagnostico.reduce((s, d) => s + d.repetidos, 0),
                diferenca: faltas.reduce((s, d) => s + d.diferenca, 0), segunda_passada: diagnostico.some(d => d.segunda_passada) };
  if (faltas.length) r.aviso = `O ADVBOX informou mais tarefas do que devolveu: faltaram ${faltas.reduce((s, d) => s + d.diferenca, 0)} `
    + `(dentro da tolerância de ${faltas.map(d => d.tolerancia).join(' / ')}). `
    + (faltas.some(d => d.estavel) ? 'Uma segunda leitura devolveu exatamente as mesmas tarefas: a diferença está no total informado pelo ADVBOX. ' : '')
    + 'As tarefas lidas foram gravadas.';
  r.diagnostico = diagnostico;
  // 0083: a fotografia da base é outra chamada (a leitura + o retrato já levam ~75 s dos 150 s da Edge Function)
  if (gravarBase && cfg.tarefas_na_base) r.base_pendente = true;
  r.segundos = Math.round((Date.now() - inicio.getTime()) / 1000);
  return r;
}

// fotografia nova = linhas do Atlas da base atual + retrato do ADVBOX (a base atual é uma só)
async function fotografia(token: string) {
  const atlas = (await rpc(token, 'advbox_linhas_atlas_da_base', {})) ?? [];
  const adv = (await rpc(token, 'advbox_linhas_para_base', {})) ?? [];
  if (adv.length === 0) throw new ErroAdvbox(422, 'sem_retrato', 'Não há retrato do ADVBOX para levar à base: leia as tarefas primeiro.');
  const linhas = [...atlas, ...adv]; const carimbo = new Date().toISOString();
  const r = await montarFotografia(token, linhas, carimbo, `ADVBOX (API) + Atlas — fotografia ${carimbo}`, 'advbox', true);
  return { ...r, linhas_atlas: atlas.length, linhas_advbox: adv.length };
}

// 0083 (27/12/2026): a fotografia é carregada no banco (só guardada) e importada lá, em chamadas curtas de
// importacao_lote_processar (cada uma faz partes de 500 por até 4 s). Se o tempo desta função acabar antes, a rotina
// controladoria_lotes_montagem (a cada minuto, no banco) termina e fecha. Até fechar, a base atual continua a anterior.
// Banco sem a 0083: partes de 500 mandadas daqui (0082); sem a 0082: como antes.
async function montarFotografia(token: string, linhas: any[], carimbo: string, descricao: string, prefixo: string, soConcluidas: boolean) {
  let lote: number | null = null;
  try { lote = await rpc(token, 'importacao_lote_abrir', { p_data_exportacao: carimbo, p_descricao: descricao }); }
  catch (e) { if ((e as ErroAdvbox).status !== 404) throw e; }
  if (lote !== null) {
    let carregou = true;
    try {
      for (let i = 0; i < linhas.length; i += BLOCO_CARGA)
        await rpc(token, 'importacao_lote_carregar', { p_lote: lote, p_inicio: i + 1, p_linhas: linhas.slice(i, i + BLOCO_CARGA), p_total: linhas.length });
    } catch (e) { if ((e as ErroAdvbox).status !== 404) throw e; carregou = false; }
    if (carregou) {
      let r: any = null; let chamadas = 0;
      do {
        r = await rpc(token, 'importacao_lote_processar', { p_lote: lote, p_segundos: 4 }); chamadas++;
        if (r?.ocupado) await dormir(2000);   // a rotina do banco está processando este lote agora
      } while (!r?.final && Date.now() - inicioExecucao < Number(Deno.env.get('ADVBOX_LIMITE_MONTAGEM_MS') ?? '110000'));
      return { lote_id: lote, linhas: linhas.length, partes: r?.partes, feitas: r?.feitas, chamadas, fotografia_inteira: true,
               novas: r?.novas ?? 0, ja_conhecidas: r?.ja_conhecidas ?? 0, rejeitadas: r?.rejeitadas ?? 0,
               concluida: !!r?.final, fechamento: r?.fechamento ?? null,
               aviso: r?.final ? null : `Fotografia carregada; ${r?.feitas ?? 0} de ${r?.partes} partes importadas. O banco termina o resto sozinho `
                 + 'em poucos minutos (rotina controladoria_lotes_montagem); até lá, a base atual continua a anterior.' };
    }
  }
  // sem a 0083: partes mandadas daqui
  const res: any[] = []; const emMontagem = lote !== null;
  for (let i = 0; i < linhas.length; i += BLOCO_BASE) {
    const bloco = linhas.slice(i, i + BLOCO_BASE), parte = i / BLOCO_BASE + 1;
    const r = await rpc(token, 'importar_arquivo', {
      p_nome_arquivo: `${descricao} (parte ${parte})`,
      p_hash_arquivo: await sha256(prefixo + '|' + carimbo + '|' + i + '|' + JSON.stringify(bloco)),
      p_linhas: bloco, p_lote_id: lote, p_data_exportacao: carimbo, p_confirmar_lote_novo_so_concluidas: soConcluidas,
    });
    if (r?.status !== 'concluida') throw new ErroAdvbox(500, 'importacao_falhou', `Parte ${parte}: ${r?.mensagem ?? r?.status}`
      + (emMontagem ? ' A base atual continua a anterior.' : ''), r);
    lote = r.lote_id; res.push(r);
  }
  const fechamento = emMontagem ? await rpc(token, 'importacao_lote_fechar', { p_lote: lote, p_linhas_esperadas: linhas.length }) : null;
  return { lote_id: lote, linhas: linhas.length, partes: res.length, feitas: res.length, fotografia_inteira: emMontagem, concluida: true, fechamento,
           novas: res.reduce((s, x) => s + (x.tarefas_novas ?? 0), 0), ja_conhecidas: res.reduce((s, x) => s + (x.tarefas_ja_conhecidas ?? 0), 0),
           rejeitadas: res.reduce((s, x) => s + (x.rejeitadas ?? 0), 0) };
}

async function publicacoes(token: string, cfg: any) {
  const ate = cfg.hoje as string; const de = somaDias(ate, -(Number(cfg.publicacoes_dias || 3) - 1));
  const { itens, total } = await todas('/publications', { date_start: de, date_end: ate }, 100, 5000);
  const r = await rpc(token, 'advbox_publicacoes_gravar', { p_de: de, p_ate: ate, p_total: total, p_itens: itens });
  return { periodo: { de, ate }, lidas: itens.length, ...r };
}

async function processos(token: string) {
  const { itens, total } = await todas('/lawsuits', {}, 1000, 30000);
  let novos = 0, atualizados = 0;
  for (let i = 0; i < itens.length; i += 2000) {
    const r = await rpc(token, 'advbox_processos_gravar', { p_itens: itens.slice(i, i + 2000) });
    novos += r.novos; atualizados += r.atualizados;
  }
  return { lidos: total, novos, atualizados };
}

// 0074 (02/12/2026): o cadastro no Atlas aceita no máximo 5.000 linhas por envio; manda em partes de 1.000 processos,
// uma chamada ao banco por parte (cada uma com os seus 30 s). Só a última parte fecha a conta.
async function enviarCadastro(token: string) {
  const t: Record<string, number> = { linhas: 0, linhas_com_processo: 0, novos: 0, atualizados: 0, da_carteira: 0, partes: 0, total_processos: 0 };
  let inicio: number | null = 0;
  while (inicio !== null) {
    const r = await rpc(token, 'advbox_processos_para_cadastro', { p_inicio: inicio, p_tamanho: 1000 });
    for (const k of ['linhas', 'linhas_com_processo', 'novos', 'atualizados', 'da_carteira']) t[k] += Number(r?.[k] ?? 0);
    t.partes++; t.total_processos = Number(r?.total_processos ?? 0);
    inicio = r?.final ? null : Number(r?.proximo);
    if (inicio !== null && (!Number.isFinite(inicio) || t.partes > 100)) throw new ErroAdvbox(500, 'cadastro_partes', 'Envio ao cadastro interrompido: resposta inesperada do banco.');
  }
  return t;
}

async function andamentos(token: string, cfg: any) {
  const ate = cfg.hoje as string; const de = somaDias(ate, -Number(cfg.andamentos_dias || 7));
  const { itens, total } = await todas('/last_movements', { date_start: de, date_end: ate }, 1000, 20000);
  const r = await rpc(token, 'advbox_andamentos_gravar', { p_itens: itens });
  return { periodo: { de, ate }, lidos: total, ...r };
}

async function criarTarefa(token: string, id: number) {
  const d = await rpc(token, 'advbox_criacao_iniciar', { p_id: id });
  try {
    const j = await advbox('POST', '/posts', {}, d.payload);
    const pid = Number(j.posts_id ?? j.id ?? j.data?.id);
    if (!pid) return await rpc(token, 'advbox_criacao_resultado', { p_id: id, p_resultado: 'verificar', p_erro: 'O ADVBOX respondeu sem o ID da tarefa: confira.' });
    return await rpc(token, 'advbox_criacao_resultado', { p_id: id, p_resultado: 'criada', p_posts_id: pid });
  } catch (e) {
    const err = e as ErroAdvbox;
    // recusa clara da API (validação, token, permissão, limite): nada foi criado. Sem resposta / erro do servidor: pode ter sido.
    const certo = err.status >= 400 && err.status < 500;
    await rpc(token, 'advbox_criacao_resultado', { p_id: id, p_resultado: certo ? 'erro' : 'verificar', p_erro: err.message });
    throw err;
  }
}

async function conferirCriacao(token: string, id: number) {
  const c = await rpc(token, 'advbox_criacao_para_conferir', { p_id: id });
  // GET /posts com lawsuit_id devolve as pendentes do processo; criadas depois do pedido, do mesmo tipo e data
  const { itens } = await todas('/posts', { lawsuit_id: c.lawsuit_id, task_id: c.tasks_id }, 1000, 5000);
  const desde = new Date(c.criado_em).getTime() - 5 * 60_000;
  const vistos = new Set<string>();
  const achadas = itens.filter((p: any) => !vistos.has(String(p.id)) && vistos.add(String(p.id)) && String(p.date ?? '').slice(0, 10) === c.data_inicio
    && new Date(String(p.created_at ?? '').replace(' ', 'T') + '-03:00').getTime() >= desde);
  if (achadas.length === 1) return { ...(await rpc(token, 'advbox_criacao_resultado', { p_id: id, p_resultado: 'criada', p_posts_id: Number(achadas[0].id) })), achada: true };
  if (achadas.length === 0) return { ...(await rpc(token, 'advbox_criacao_resultado', { p_id: id, p_resultado: 'erro',
    p_erro: 'Conferido no ADVBOX: a tarefa não foi criada. O pedido pode ser enviado de novo.' })), achada: false };
  return { id, situacao: 'verificar', achada: null, candidatas: achadas.map((p: any) => p.id),
           mensagem: 'Mais de uma tarefa parecida no ADVBOX: confira na tela do ADVBOX.' };
}

function iguais(a: string, b: string) {
  if (a.length !== b.length || a.length === 0) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const AGENDAVEIS = ['tarefas', 'publicacoes', 'processos', 'andamentos'];

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return resp(405, { erro: 'Use POST' });
  let token = req.headers.get('Authorization') ?? '';
  if (!token.startsWith('Bearer ')) return resp(401, { erro: 'Faça login no painel.' });
  let corpo: any = {}; try { corpo = await req.json(); } catch { return resp(400, { erro: 'JSON inválido' }); }
  const acao = String(corpo.acao ?? '');
  const segredo = (Deno.env.get('CRON_SECRET') ?? '').trim();
  const cron = (req.headers.get('x-cron-secret') ?? '').trim();
  const agendada = cron !== '';
  if (agendada) {
    const motivo = !segredo ? 'segredo CRON_SECRET não configurado na função'
      : !SB_SERVICO ? 'chave de serviço indisponível na função'
      : !AGENDAVEIS.includes(acao) ? 'ação não permitida para o agendamento'
      : !iguais(cron, segredo) ? 'segredo diferente do guardado no Vault' : '';
    if (motivo) return resp(401, { erro: 'Agendamento não autorizado.', motivo });
    token = `Bearer ${SB_SERVICO}`;
  }
  const origem = agendada ? 'agendamento' : 'painel';
  inicioExecucao = Date.now();
  try {
    const cfg = await rpc(token, 'advbox_conferir_acesso', { p_acao: acao });   // o banco confere quem chama
    if (cfg?.api_url) API = String(cfg.api_url).replace(/\/+$/, '');
    if (agendada && !cfg.agendamentos_ativos) return resp(200, { ok: true, pulada: 'agendamentos do ADVBOX desligados (advbox_agendamentos_ativos)' });
    let r: any;
    if (acao === 'testar') r = await testar(token);
    else if (acao === 'tarefas') r = await tarefas(token, cfg, !agendada);   // no agendamento, a fotografia é a das 16:40 (atlas-sync)
    else if (acao === 'fotografia') {
      if (agendada) throw new ErroAdvbox(400, 'acao_invalida', 'A fotografia agendada é a da atlas-sync (16:40).');
      if (!cfg.tarefas_na_base) throw new ErroAdvbox(409, 'opcao_desligada', 'As tarefas do ADVBOX não entram na base (opção advbox_tarefas_na_base desligada).');
      r = await fotografia(token);
    }
    else if (acao === 'publicacoes') r = await publicacoes(token, cfg);
    else if (acao === 'processos') {
      r = await processos(token);
      if (corpo.enviar_cadastro === true && !agendada) r.cadastro_atlas = await enviarCadastro(token);
    }
    else if (acao === 'andamentos') r = await andamentos(token, cfg);
    else if (acao === 'criar_tarefa') r = await criarTarefa(token, Number(corpo.id));
    else if (acao === 'conferir_criacao') r = await conferirCriacao(token, Number(corpo.id));
    else return resp(400, { erro: 'Ação desconhecida' });
    await rpc(token, 'advbox_registrar_execucao', { p_acao: acao, p_origem: origem, p_ok: true, p_resumo: r ?? {} });
    return resp(200, { ok: true, ...r });
  } catch (e) {
    const err = e as ErroAdvbox;
    try { await rpc(token, 'advbox_registrar_execucao', { p_acao: acao || '?', p_origem: origem, p_ok: false,
            p_resumo: { code: err.code, status: err.status,
                        // 18/12/2026: leitura incompleta guarda o diagnóstico por página para conferir depois
                        ...(err.code === 'leitura_incompleta' && (err.extra as any)?.paginas ? { diagnostico: err.extra } : {}) },
            p_erro: err.message }); } catch { /* sem registro */ }
    const st = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    return resp(st, { erro: err.message, code: err.code ?? 'erro' });
  }
});
