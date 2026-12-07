// Edge Function chatguru-webhook — recebe o "Post para URL" do chatbot do ChatGuru (ação CRM de um diálogo)
// e guarda os DOCUMENTOS enviados pelos clientes (0077, docs/ETAPA32_CHATGURU_DOCUMENTOS.md).
// * A API do ChatGuru não lê mensagens nem arquivos: é o ChatGuru que avisa esta função a cada mensagem.
// * Autorização: segredo próprio CHATGURU_WEBHOOK_SECRET, no endereço (?t=...) — o ChatGuru não envia
//   cabeçalhos personalizados. Por isso esta função é publicada com --no-verify-jwt.
// * Mensagem de texto: respondida e descartada, sem gravar nada (nem o conteúdo).
//   Áudio, vídeo e figurinha: descartados (parâmetro chatguru_docs_tipos_ignorados), só um aviso.
// * Arquivo: baixa o url_arquivo (só https, até chatguru_docs_tamanho_max_mb), confere o tipo
//   (chatguru_docs_mime_aceitos), calcula o SHA-256, grava a CÓPIA no bucket privado documentos_clientes
//   (AAAA/MM/<sha256>.<ext>) e registra por chatguru_registrar_documento. O mesmo arquivo no mesmo chat
//   não duplica.
// Teste: tests/chatguru/testar_funcao.ts (simulador do ChatGuru, do Storage e do banco).

const env = (k: string) => ((globalThis as any).Deno?.env.get(k) ?? '').trim();
const BUCKET = 'documentos_clientes';

export type Deps = {
  rpc: (nome: string, args: Record<string, unknown>) => Promise<any>;
  baixar: (url: string, maxBytes: number) => Promise<{ bytes: Uint8Array; tipo: string; nome?: string } | { grande: true; bytes: number }>;
  guardar: (caminho: string, bytes: Uint8Array, tipo: string) => Promise<void>;
  agora?: () => Date;
};

const resp = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

export async function sha256(bytes: Uint8Array) {
  const b = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
export function iguais(a: string, b: string) {
  if (a.length !== b.length || a.length === 0) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  txt: 'text/plain', csv: 'text/csv',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', mov: 'video/quicktime',
};
const MIME_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_MIME).filter(([e]) => !['jpeg', 'tif', 'opus'].includes(e)).map(([e, m]) => [m, e]));

export function extensao(nome: string | undefined | null) {
  const m = /\.([a-z0-9]{2,5})$/i.exec((nome ?? '').split(/[?#]/)[0].trim());
  return m ? m[1].toLowerCase() : '';
}
function nomeDaUrl(url: string) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''); } catch { return ''; }
}
// nome legível: a legenda, se for um nome de arquivo; senão o fim do endereço, se tiver extensão; senão um nome gerado
export function nomeArquivo(legenda: string | undefined, url: string, nomeHttp: string | undefined, ext: string, quando: Date) {
  const limpo = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
  for (const c of [nomeHttp, legenda, nomeDaUrl(url)]) {
    if (c && extensao(c) && c.length <= 200 && !/\s{3,}/.test(c)) return limpo(c);
  }
  const d = quando.toISOString().slice(0, 10);
  return `documento-${d}.${ext || 'bin'}`;
}

export function mimeFinal(tipoHttp: string, nome: string) {
  const t = (tipoHttp || '').split(';')[0].trim().toLowerCase();
  if (t && t !== 'application/octet-stream' && t !== 'binary/octet-stream' && t !== 'application/download') return t;
  return EXT_MIME[extensao(nome)] ?? (t || 'application/octet-stream');
}

// corpo do ChatGuru: JSON ou formulário (x-www-form-urlencoded); campos com JSON em texto são lidos
export async function lerCorpo(req: Request): Promise<Record<string, any>> {
  const tipo = (req.headers.get('content-type') ?? '').toLowerCase();
  const txt = await req.text();
  if (!txt.trim()) return {};
  if (tipo.includes('application/json') || /^\s*[{[]/.test(txt)) {
    const j = JSON.parse(txt);
    return Array.isArray(j) ? (j[0] ?? {}) : j;
  }
  const o: Record<string, any> = {};
  for (const [k, v] of new URLSearchParams(txt)) {
    let val: any = v;
    if (/^\s*[{[]/.test(v)) { try { val = JSON.parse(v); } catch { /* texto */ } }
    if (k.endsWith('[]')) { (o[k.slice(0, -2)] ??= []).push(val); } else o[k] = val;
  }
  return o;
}

const TEXTO = new Set(['chat', 'text', 'texto', '']);

export async function processar(pl: Record<string, any>, cfg: any, d: Deps) {
  const tipo = String(pl.tipo_mensagem ?? '').trim().toLowerCase();
  const url = String(pl.url_arquivo ?? '').trim();
  const chat = String(pl.chat_id ?? '').trim() || null;
  const aviso = (resultado: string, detalhe: Record<string, unknown> = {}) =>
    d.rpc('chatguru_registrar_aviso', { p_resultado: resultado, p_tipo: tipo || null, p_chat: chat, p_detalhe: detalhe })
      .then(() => ({ ok: true, resultado }));

  if (!url && TEXTO.has(tipo)) return { ok: true, resultado: 'texto' };              // nada é gravado
  const ignorados: string[] = (cfg?.tipos_ignorados ?? []).map((x: string) => String(x).toLowerCase());
  if (ignorados.includes(tipo)) return aviso('ignorado_tipo');
  if (!url) return aviso('sem_arquivo', { campos: Object.keys(pl).sort() });
  if (!chat) return aviso('erro', { motivo: 'post sem chat_id' });
  if (!/^https:\/\//i.test(url)) return aviso('erro_download', { motivo: 'endereço do arquivo não é https' });

  const maxMb = Number(cfg?.tamanho_max_mb ?? 25) || 25;
  let baixado;
  try { baixado = await d.baixar(url, maxMb * 1024 * 1024); }
  catch (e) { return aviso('erro_download', { motivo: (e as Error).message.slice(0, 300) }); }
  if ('grande' in baixado) return aviso('grande_demais', { bytes: baixado.bytes, limite_mb: maxMb });
  if (!baixado.bytes.length) return aviso('erro_download', { motivo: 'arquivo vazio' });

  const quando = d.agora?.() ?? new Date();
  const nomeBase = baixado.nome || (pl.texto_mensagem as string) || nomeDaUrl(url);
  const mime = mimeFinal(baixado.tipo, nomeBase);
  const aceitos: string[] = (cfg?.mime_aceitos ?? []).map((x: string) => String(x).toLowerCase());
  if (!aceitos.some(p => mime.startsWith(p))) return aviso('ignorado_mime', { mime, bytes: baixado.bytes.length });

  const ext = MIME_EXT[mime] || extensao(nomeBase) || 'bin';
  const nome = nomeArquivo(pl.texto_mensagem, url, baixado.nome, ext, quando);
  const hash = await sha256(baixado.bytes);
  const caminho = `${quando.toISOString().slice(0, 4)}/${quando.toISOString().slice(5, 7)}/${hash}.${ext}`;
  await d.guardar(caminho, baixado.bytes, mime);
  const r = await d.rpc('chatguru_registrar_documento', {
    p: { payload: pl, sha256: hash, caminho, mime, tamanho: baixado.bytes.length, nome_arquivo: nome } });
  return { ok: true, resultado: r?.status === 'novo' ? 'documento_novo' : 'ja_registrado', id: r?.id, vinculo: r?.vinculo ?? null };
}

// ---------------------------------------------------------------- dependências reais (Supabase)
function depsReais(): Deps {
  const SB_URL = env('SUPABASE_URL'), SB_SERVICO = env('SUPABASE_SERVICE_ROLE_KEY');
  const h = { apikey: SB_SERVICO, Authorization: `Bearer ${SB_SERVICO}` };
  return {
    async rpc(nome, args) {
      const r = await fetch(`${SB_URL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
      const txt = await r.text();
      if (!r.ok) { let m = txt; try { m = JSON.parse(txt).message ?? txt; } catch { /* texto */ } throw new Error(m); }
      return txt ? JSON.parse(txt) : null;
    },
    async baixar(url, maxBytes) {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30000);
      try {
        const r = await fetch(url, { signal: ctl.signal, redirect: 'follow' });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} ao baixar o arquivo`);
        const declarado = Number(r.headers.get('content-length') ?? 0);
        if (declarado > maxBytes) { await r.body.cancel(); return { grande: true as const, bytes: declarado }; }
        const partes: Uint8Array[] = []; let total = 0;
        const leitor = r.body.getReader();
        for (;;) {
          const { done, value } = await leitor.read(); if (done) break;
          total += value.length;
          if (total > maxBytes) { await leitor.cancel(); return { grande: true as const, bytes: total }; }
          partes.push(value);
        }
        const bytes = new Uint8Array(total); let o = 0; for (const p of partes) { bytes.set(p, o); o += p.length; }
        const cd = r.headers.get('content-disposition') ?? '';
        const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
        const nome = m ? decodeURIComponent((m[1] ?? m[2]).trim()) : undefined;
        return { bytes, tipo: r.headers.get('content-type') ?? '', nome };
      } finally { clearTimeout(t); }
    },
    async guardar(caminho, bytes, tipo) {
      const r = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
        method: 'POST', headers: { ...h, 'Content-Type': tipo, 'x-upsert': 'false', 'cache-control': '3600' }, body: bytes as BodyInit });
      if (r.ok) return;
      const txt = await r.text();
      // mesmo caminho = mesmo conteúdo (o nome é o SHA-256): já guardado
      if (r.status === 409 || /already exists|Duplicate/i.test(txt)) return;
      throw new Error(`Storage ${r.status}: ${txt.slice(0, 200)}`);
    },
  };
}

export async function atender(req: Request, d: Deps = depsReais()) {
  if (req.method !== 'POST') return resp(405, { erro: 'Use POST' });
  const segredo = env('CHATGURU_WEBHOOK_SECRET');
  const u = new URL(req.url);
  const recebido = (u.searchParams.get('t') ?? req.headers.get('x-chatguru-secret') ?? '').trim();
  if (!segredo) return resp(401, { erro: 'Não autorizado.', motivo: 'segredo CHATGURU_WEBHOOK_SECRET não configurado na função' });
  if (!iguais(recebido, segredo)) return resp(401, { erro: 'Não autorizado.' });
  if (u.searchParams.get('acao') === 'testar') return resp(200, { ok: true, mensagem: 'Recebimento de documentos do ChatGuru funcionando.' });
  let pl: Record<string, any>;
  try { pl = await lerCorpo(req); } catch { return resp(400, { erro: 'Corpo inválido (esperado JSON ou formulário)' }); }
  try {
    const cfg = await d.rpc('chatguru_config', {});
    const r = await processar(pl, cfg, d);
    return resp(200, r);
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await d.rpc('registrar_log_integracao', { p_origem: 'chatguru', p_nivel: 'erro', p_operacao: 'chatguru_documento',
      p_mensagem: 'Falha ao guardar documento recebido pelo ChatGuru: ' + msg,
      p_detalhe: { chat_id: pl?.chat_id ?? null, tipo_mensagem: pl?.tipo_mensagem ?? null } }).catch(() => null);
    return resp(500, { ok: false, erro: msg });
  }
}

if ((import.meta as any).main) (globalThis as any).Deno.serve((req: Request) => atender(req));
