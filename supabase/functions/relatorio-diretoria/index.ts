// Edge Function relatorio-diretoria — conteúdo do e-mail diário da diretoria com os 4 relatórios da Visão geral
// (0078/0079, docs/ETAPA34_RELATORIO_DIRETORIA_EMAIL.md). Chamada pelo script do Google na conta
// mayra.gomes.oecadv@gmail.com (integracoes/apps_script/relatorio_diretoria.gs), que cria o RASCUNHO no Gmail.
// * Esta função NÃO envia e-mail: só devolve assunto, destinatários, corpo (HTML e texto) e as planilhas.
// * Autorização: segredo próprio RELATORIO_DIRETORIA_SECRET (header x-relatorio-secret), o mesmo valor guardado nas
//   propriedades do script. Os dados vêm de relatorio_diretoria_dados com a chave de serviço (só existe aqui).
// * Corpo: { acao: 'testar' } | { acao: 'conteudo', dia?: 'AAAA-MM-DD', anterior?: bool, forcar?: bool }
//          | { acao: 'registrar', dia, rascunhos: [...], ignorados: [...] }   (só grava no log de integração)
import './relatorio_email.js';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_SERVICO = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const R = (globalThis as any).OCRelatorioDiretoria;

const resp = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

async function rpc(nome: string, args: Record<string, unknown>) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${nome}`, {
    method: 'POST',
    headers: { apikey: SB_SERVICO, Authorization: `Bearer ${SB_SERVICO}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  if (!r.ok) { let m = txt; try { m = JSON.parse(txt).message ?? txt; } catch { /* texto */ } throw new Error(m); }
  return txt ? JSON.parse(txt) : null;
}
const log = (nivel: string, mensagem: string, detalhe: unknown) =>
  rpc('registrar_log_integracao', { p_origem: 'relatorio_diretoria', p_nivel: nivel, p_operacao: 'rascunho_diretoria', p_mensagem: mensagem, p_detalhe: detalhe })
    .catch(() => null);

async function sha256(t: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function iguais(a: string, b: string) {
  if (a.length !== b.length || a.length === 0) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function conteudo(corpo: any, ler = rpc) {
  const dia = typeof corpo?.dia === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(corpo.dia) ? corpo.dia : null;
  const d = await ler('relatorio_diretoria_dados', { p_dia: dia, p_anterior: corpo?.anterior === true });
  const base = { dia: d.dia, rascunhar: d.rascunhar, motivo: d.motivo, para: d.para, copia: d.copia, modo: d.modo };
  // "forcar" (rascunho pedido à mão para um dia) passa por cima do fim de semana/feriado, não do desligado nem da falta de destinatário
  const pode = d.rascunhar || (corpo?.forcar === true && d.ativo && (d.para || []).length > 0);
  if (!pode) return { ...base, emails: [] };
  return { ...base, rascunhar: true, emails: R.montar(d) };
}

if (import.meta.main) Deno.serve(async req => {
  if (req.method !== 'POST') return resp(405, { erro: 'Use POST' });
  const segredo = (Deno.env.get('RELATORIO_DIRETORIA_SECRET') ?? '').trim();
  const recebido = (req.headers.get('x-relatorio-secret') ?? '').trim();
  if (!segredo) return resp(401, { erro: 'Não autorizado.', motivo: 'segredo RELATORIO_DIRETORIA_SECRET não configurado na função' });
  if (!SB_SERVICO) return resp(401, { erro: 'Não autorizado.', motivo: 'chave de serviço indisponível na função' });
  if (!iguais(recebido, segredo)) {
    const resumo = async (t: string) => (await sha256(t)).slice(0, 6);
    return resp(401, { erro: 'Não autorizado.', motivo: 'segredo diferente do guardado na função',
      diagnostico: { recebido: { tamanho: recebido.length, resumo: await resumo(recebido) },
                     guardado: { tamanho: segredo.length, resumo: await resumo(segredo) } } });
  }
  let corpo: any; try { corpo = await req.json(); } catch { return resp(400, { erro: 'JSON inválido' }); }
  const acao = corpo?.acao ?? 'conteudo';
  if (acao === 'testar') return resp(200, { ok: true, mensagem: 'Conexão com o sistema da controladoria funcionando.' });
  if (acao === 'registrar') {
    const rasc = Array.isArray(corpo.rascunhos) ? corpo.rascunhos.slice(0, 10) : [];
    const ign = Array.isArray(corpo.ignorados) ? corpo.ignorados.slice(0, 10) : [];
    await log('info', rasc.length ? `Rascunho(s) da diretoria criado(s) no Gmail para ${corpo.dia}: ${rasc.length}.`
                                  : `Nenhum rascunho novo da diretoria para ${corpo.dia} (${ign.length ? 'já existia' : 'nada a rascunhar'}).`,
              { dia: corpo.dia, rascunhos: rasc, ignorados: ign });
    return resp(200, { ok: true });
  }
  if (acao !== 'conteudo') return resp(400, { erro: 'Ação desconhecida.' });
  try {
    const r = await conteudo(corpo);
    if (!r.rascunhar) await log('info', `Sem rascunho da diretoria para ${r.dia}: ${r.motivo}`, { dia: r.dia, motivo: r.motivo });
    return resp(200, { ok: true, ...r });
  } catch (e) {
    await log('erro', 'Falha ao montar o e-mail da diretoria: ' + (e as Error).message, { corpo });
    return resp(500, { erro: (e as Error).message });
  }
});
