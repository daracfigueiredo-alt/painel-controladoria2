/**
 * Rascunho diário dos relatórios para a diretoria — script da conta mayra.gomes.oecadv@gmail.com
 * Controladoria Jurídica Oliveira e Camilo (docs/ETAPA34_RELATORIO_DIRETORIA_EMAIL.md)
 *
 * O que faz, de segunda a sexta às 17h (horário de Brasília):
 *   1. pede ao sistema da controladoria (função relatorio-diretoria) os 4 relatórios da Visão geral do dia:
 *      produtividade diária, prazos em aberto, prazos fatais do dia seguinte e cumprimento dos prazos fatais do dia,
 *      todos separados por equipe e por colaborador, com as planilhas (CSV) anexas;
 *   2. cria um RASCUNHO no Gmail, já com os destinatários da diretoria (parâmetro relatorio_diretoria_destinatarios),
 *      e marca a conversa com "Controladoria/Relatório diretoria".
 *
 * O script NUNCA envia e-mail: a controladoria abre o rascunho, confere e clica em Enviar.
 * Não cria outro rascunho se já houver um (ou um e-mail enviado) com o mesmo assunto.
 * Feriado nacional e o parâmetro relatorio_diretoria_ativo = false: o sistema responde que não há rascunho.
 *
 * Configuração (uma vez): veja o passo a passo em docs/ETAPA34_RELATORIO_DIRETORIA_EMAIL.md.
 *   - Propriedade do script RELATORIO_SECRET = o mesmo valor do segredo RELATORIO_DIRETORIA_SECRET da função.
 *   - Executar testarConexao(), depois instalarAgendamento() uma vez e autorizar.
 *   - Para um dia específico (por exemplo, para conferir): rascunharDia('2026-12-23').
 */

var URL_FUNCAO = 'https://impoejdocxuihficjvxm.supabase.co/functions/v1/relatorio-diretoria';
// Chave PÚBLICA do projeto (a mesma do painel). Só passa pela portaria da função; quem autoriza é o RELATORIO_SECRET.
var CHAVE_PUBLICA = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImltcG9lamRvY3h1aWhmaWNqdnhtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQwODU4MjgsImV4cCI6MjEwOTY2MTgyOH0.8Q3kHln772M2wfYFXqU4QSTNIGi1KgvshHN7J6XldNo';
var HORA = 17;                                   // hora do rascunho (Brasília), de segunda a sexta (pedido de 27/12/2026)
var MARCA = 'Controladoria/Relatório diretoria';
var FUSO = 'America/Sao_Paulo';

/** Agendada: de segunda a sexta, relatório do próprio dia. */
function rascunharRelatorioDiretoria() {
  var dow = Number(Utilities.formatDate(new Date(), FUSO, 'u'));   // 1 = segunda … 7 = domingo
  if (dow > 5) { console.log('Sábado ou domingo: sem rascunho.'); return { rascunhos: [], ignorados: [] }; }
  return rascunhar_({});
}
/** À mão: rascunho de um dia (AAAA-MM-DD), mesmo que seja fim de semana ou feriado. */
function rascunharDia(dia) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ''))) throw new Error("Informe o dia no formato AAAA-MM-DD, por exemplo rascunharDia('2026-12-23').");
  return rascunhar_({ dia: String(dia), forcar: true });
}
/** À mão: rascunho de hoje agora (por exemplo, para conferir antes do horário). */
function rascunharAgora() { return rascunhar_({ forcar: true }); }

function rascunhar_(pedido) {
  var segredo = segredoDoScript_();
  pedido.acao = 'conteudo';
  var r = chamar_(segredo, pedido);
  var resumo = { dia: r.dia, rascunhos: [], ignorados: [] };
  if (!r.rascunhar) { console.log('Sem rascunho para ' + r.dia + ': ' + r.motivo); return resumo; }
  var marca = marca_(MARCA), existentes = assuntosExistentes_();
  (r.emails || []).forEach(function (e) {
    if (existentes[e.assunto]) { resumo.ignorados.push(e.assunto); console.log('Já existe rascunho ou envio: ' + e.assunto); return; }
    var anexos = (e.anexos || []).map(function (a) {
      return Utilities.newBlob(Utilities.base64Decode(a.base64), a.tipo || 'text/csv', a.nome);
    });
    var opcoes = { htmlBody: e.html, attachments: anexos };
    if ((r.copia || []).length) opcoes.cc = r.copia.join(',');
    var rascunho = GmailApp.createDraft(r.para.join(','), e.assunto, e.texto, opcoes);
    try { rascunho.getMessage().getThread().addLabel(marca); } catch (x) { /* a marca é só para organizar */ }
    resumo.rascunhos.push(e.assunto);
    console.log('Rascunho criado: ' + e.assunto + ' — para ' + r.para.join(', '));
  });
  try { chamar_(segredo, { acao: 'registrar', dia: r.dia, rascunhos: resumo.rascunhos, ignorados: resumo.ignorados }); }
  catch (x) { console.error('Rascunho criado, mas não foi possível registrar no sistema: ' + x.message); }
  return resumo;
}

// assuntos dos rascunhos abertos e dos e-mails enviados nos últimos 10 dias com a marca (para não repetir)
function assuntosExistentes_() {
  var vistos = {};
  GmailApp.getDrafts().forEach(function (d) { vistos[d.getMessage().getSubject()] = true; });
  GmailApp.search('in:sent newer_than:10d label:"' + MARCA + '"', 0, 50).forEach(function (c) {
    c.getMessages().forEach(function (m) { vistos[m.getSubject()] = true; });
  });
  return vistos;
}

/** Confere se o script fala com o sistema (não cria rascunho nenhum). */
function testarConexao() {
  var r = chamar_(segredoDoScript_(), { acao: 'testar' });
  console.log(r.mensagem || JSON.stringify(r));
}

/** Cria (ou recria) o agendamento: de segunda a sexta às 17h. Rodar uma vez. */
function instalarAgendamento() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'rascunharRelatorioDiretoria') ScriptApp.deleteTrigger(t);
  });
  [ScriptApp.WeekDay.MONDAY, ScriptApp.WeekDay.TUESDAY, ScriptApp.WeekDay.WEDNESDAY, ScriptApp.WeekDay.THURSDAY, ScriptApp.WeekDay.FRIDAY]
    .forEach(function (d) {
      ScriptApp.newTrigger('rascunharRelatorioDiretoria').timeBased().onWeekDay(d).atHour(HORA).inTimezone(FUSO).create();
    });
  marca_(MARCA);
  console.log('Agendamento criado: de segunda a sexta às ' + HORA + 'h (Brasília).');
}

function chamar_(segredo, corpo) {
  var r = UrlFetchApp.fetch(URL_FUNCAO, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + CHAVE_PUBLICA, 'x-relatorio-secret': segredo },
    payload: JSON.stringify(corpo)
  });
  var txt = r.getContentText(), j = {};
  try { j = JSON.parse(txt); } catch (e) { /* resposta não JSON */ }
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ': ' + (j.motivo || j.erro || txt.slice(0, 200)) +
    (j.diagnostico ? ' ' + JSON.stringify(j.diagnostico) : ''));
  return j;
}
function segredoDoScript_() {
  var s = PropertiesService.getScriptProperties().getProperty('RELATORIO_SECRET');
  if (!s) throw new Error('Falta a propriedade RELATORIO_SECRET (Configurações do projeto › Propriedades do script).');
  return s.trim();
}
function marca_(nome) { return GmailApp.getUserLabelByName(nome) || GmailApp.createLabel(nome); }

/** Diagnóstico da configuração: mostra só o tamanho e o início do SHA-256 do RELATORIO_SECRET (nunca o valor).
 *  A função relatorio-diretoria devolve o mesmo resumo do segredo dela quando recusa a chamada. */
function diagnosticoSegredo() { var s = (PropertiesService.getScriptProperties().getProperty('RELATORIO_SECRET') || '').trim(); var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); console.log('tamanho ' + s.length + ', resumo ' + d.slice(0, 6) + ', só letras a-f e números: ' + /^[0-9a-f]+$/.test(s)); }
