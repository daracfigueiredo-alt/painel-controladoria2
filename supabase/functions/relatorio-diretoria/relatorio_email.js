/* Monta o e-mail diário da diretoria com os 4 relatórios da Visão geral (0078/0079, 27/12/2026).
 * Entrada: o retorno de relatorio_diretoria_dados (dia, modo, max_linhas, relatorio = visao_geral_relatorio).
 * Saída: lista de e-mails { chave, assunto, html, texto, anexos: [{ nome, tipo, base64 }] }.
 * Mesmas regras e mesmas planilhas (colunas, ";" e BOM) do painel (painel/js/visao_geral.js), tudo separado por
 * equipe e por colaborador. Função pura (sem rede): roda no Deno (Edge Function relatorio-diretoria) e no Node (teste). */
(function (raiz) {
  'use strict';
  const TZ = 'America/Sao_Paulo';
  const SIT = {
    vencido: 'Vencido', no_dia: 'Vence no dia', a_vencer: 'A vencer', pendente: 'Pendente', concluido: 'Já concluído',
    cumprido: 'Cumprido', cumprido_atraso: 'Cumprido com atraso', em_aberto: 'Em aberto'
  };
  const COR_SIT = { vencido: '#b3261e', em_aberto: '#b3261e', no_dia: '#8a5a00', cumprido_atraso: '#8a5a00', pendente: '#8a5a00', cumprido: '#1e6b35', concluido: '#1e6b35', a_vencer: '#555' };
  const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

  const esc = v => String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const data = v => { if (!v) return '—'; const [a, m, d] = String(v).slice(0, 10).split('-'); return `${d}/${m}/${a}`; };
  const dataHora = v => v ? new Date(v).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }) : '—';
  const hora = v => v ? new Date(v).toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : '—';
  const num = v => Number(v || 0).toLocaleString('pt-BR');
  const semana = iso => SEMANA[new Date(String(iso).slice(0, 10) + 'T12:00:00Z').getUTCDay()];

  // ------------------------------------------------------------ planilhas (iguais às do painel)
  function csv(linhas) {
    const e = v => { const s = v === null || v === undefined ? '' : String(v); return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return '\ufeff' + linhas.map(l => l.map(e).join(';')).join('\r\n');
  }
  function base64Utf8(txt) {
    const b = new TextEncoder().encode(txt); let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const CSV_CAB = ['Equipe', 'Colaborador', 'Sistema', 'Tarefa', 'Processo', 'Partes'];
  const csvBase = x => [x.equipe, x.responsavel, x.origem, x.compromisso, x.processo, x.partes];

  // ------------------------------------------------------------ agrupamento (mesma ordem do painel)
  const ordEq = (a, b) => (a === 'Sem equipe') - (b === 'Sem equipe') || String(a).localeCompare(String(b), 'pt-BR');
  function agrupar(itens) {
    const eq = new Map();
    for (const x of itens) {
      if (!eq.has(x.equipe)) eq.set(x.equipe, new Map());
      const m = eq.get(x.equipe); if (!m.has(x.responsavel)) m.set(x.responsavel, []); m.get(x.responsavel).push(x);
    }
    return [...eq.entries()].sort((a, b) => ordEq(a[0], b[0]))
      .map(([e, m]) => [e, [...m.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'pt-BR'))]);
  }
  // linhas dos resumos: contas = [[rótulo, f(item)]]
  function resumos(itens, contas) {
    const g = agrupar(itens), conta = l => contas.map(([, f]) => l.filter(f).length);
    return {
      equipes: g.map(([e, cols]) => { const t = cols.flatMap(c => c[1]); return { equipe: e, v: conta(t), total: t.length }; }),
      colaboradores: g.flatMap(([e, cols]) => cols.map(([c, l]) => ({ equipe: e, colaborador: c, v: conta(l), total: l.length })))
    };
  }

  // ------------------------------------------------------------ HTML (estilos em linha, para o Gmail)
  const S = {
    h2: 'font-size:17px;color:#323232;border-bottom:2px solid #c9a24a;padding-bottom:3px;margin:26px 0 6px',
    h3: 'font-size:14px;color:#323232;margin:14px 0 2px',
    h4: 'font-size:13px;color:#5b4a1f;margin:10px 0 2px',
    sutil: 'color:#666;font-size:12px;margin:2px 0 8px'
  };
  // estilo das tabelas num bloco só (o Gmail aceita <style> no <head>): com estilo em cada célula o corpo passava de 102 KB
  const ESTILO = 'table.t{border-collapse:collapse;width:100%;font-size:13px;margin:4px 0 12px}' +
    'table.t th{text-align:left;padding:4px 6px;background:#f1ede4;border-bottom:2px solid #c9a24a;color:#323232}' +
    'table.t td{padding:3px 6px;border-bottom:1px solid #e3e3e3;vertical-align:top}' +
    'table.t .n{text-align:right;white-space:nowrap}table.t a{color:#5b4a1f}.p{color:#666}';
  function tabelaHtml(cols, linhas, vazio) {
    if (!linhas.length) return vazio ? `<p style="${S.sutil}">${esc(vazio)}</p>` : '';
    return '<table class="t" cellspacing="0" cellpadding="0"><tr>' +
      cols.map(c => `<th${c.num ? ' class="n"' : ''}>${esc(c.titulo)}</th>`).join('') + '</tr>' +
      linhas.map(l => '<tr>' + cols.map(c => `<td${c.num ? ' class="n"' : ''}>${c.html ? c.html(l) : esc(c.valor(l))}</td>`).join('') + '</tr>').join('') +
      '</table>';
  }
  function kpisHtml(kpis) {
    return `<table style="border-collapse:separate;border-spacing:6px 0;margin:4px 0 8px" cellspacing="0" cellpadding="0"><tr>` +
      kpis.map(([r, v, at]) => `<td style="padding:6px 10px;border:1px solid ${at && v ? '#c9a24a' : '#ddd'};background:${at && v ? '#fbf6ea' : '#fafafa'};text-align:center">` +
        `<div style="font-size:11px;color:#666">${esc(r)}</div><div style="font-size:20px;font-weight:bold;color:${at && v ? '#8a5a00' : '#323232'}">${num(v)}</div></td>`).join('') +
      '</tr></table>';
  }
  function resumosHtml(itens, contas) {
    const r = resumos(itens, contas);
    const cn = contas.map(([t], i) => ({ titulo: t, valor: l => num(l.v[i]), num: true }));
    return `<h3 style="${S.h3}">Por equipe</h3>` +
      tabelaHtml([{ titulo: 'Equipe', valor: l => l.equipe }, ...cn, { titulo: 'Total', valor: l => num(l.total), num: true }], r.equipes, 'Nada neste dia.') +
      `<h3 style="${S.h3}">Por colaborador</h3>` +
      tabelaHtml([{ titulo: 'Equipe', valor: l => l.equipe }, { titulo: 'Colaborador', valor: l => l.colaborador }, ...cn,
                  { titulo: 'Total', valor: l => num(l.total), num: true }], r.colaboradores, 'Nada neste dia.');
  }
  const tarefaHtml = x => (x.link ? `<a href="${esc(x.link)}">${esc(x.compromisso || '(sem título)')}</a>` : esc(x.compromisso || '(sem título)'));
  const procHtml = x => esc(x.processo || '—') + (x.partes ? `<br><span class="p">${esc(x.partes)}</span>` : '');
  const sitHtml = x => `<b style="color:${COR_SIT[x.situacao] || '#323232'}">${esc(SIT[x.situacao] || x.situacao)}</b>`;
  // lista individualizada (equipe > colaborador), limitada a max linhas no corpo
  function detalhesHtml(titulo, itens, cols, max, anexo, vazio) {
    if (!itens.length) return `<p style="${S.sutil}">${esc(vazio)}</p>`;
    const mostrar = itens.slice(0, max);
    let h = `<h3 style="${S.h3}">${esc(titulo)} (${num(itens.length)})</h3>`;
    if (mostrar.length < itens.length) h += `<p style="${S.sutil}">Mostrando ${num(mostrar.length)} de ${num(itens.length)}. A lista completa está na planilha anexa <b>${esc(anexo)}</b>.</p>`;
    for (const [e, colabs] of agrupar(mostrar)) {
      h += `<h4 style="${S.h4}">${esc(e)}</h4>`;
      for (const [c, l] of colabs) h += `<div style="font-size:12px;font-weight:bold;margin:6px 0 0">${esc(c)} — ${num(l.length)}</div>` + tabelaHtml(cols, l, '');
    }
    return h;
  }
  const textoResumo = (itens, contas) => resumos(itens, contas).colaboradores
    .map(l => `  ${l.equipe} / ${l.colaborador}: ` + (contas.length ? `${contas.map(([t], i) => `${t} ${l.v[i]}`).join(', ')} (total ${l.total})` : `${l.total}`)).join('\n') || '  Nada neste dia.';

  // ------------------------------------------------------------ os 4 relatórios
  function relatorios(r, max, sufixo) {
    const dia = r.dia, prod = r.produtividade || [], ab = r.em_aberto || [], seg = r.pf_seguinte || [], pd = r.pf_do_dia || [];
    const rotSeg = r.seguinte.de === r.seguinte.ate ? data(r.seguinte.de) : `${data(r.seguinte.de)} a ${data(r.seguinte.ate)}`;
    const colT = { titulo: 'Tarefa', html: tarefaHtml }, colP = { titulo: 'Processo / partes', html: procHtml }, colS = { titulo: 'Sistema', valor: x => x.origem };
    const colPF = { titulo: 'Prazo fatal', valor: x => data(x.prazo_fatal), num: true }, colSit = { titulo: 'Situação', html: sitHtml };
    const just = x => x.justificativa ? `${x.justificativa.texto} (${x.justificativa.origem}${x.justificativa.por ? ', ' + x.justificativa.por : ''}, ${dataHora(x.justificativa.em)})` : '';
    const lista = [];

    { const contas = sufixo && /^(atlas|advbox)_/.test(sufixo) ? [] : [['Atlas', x => x.origem === 'Atlas'], ['ADVBOX', x => x.origem === 'ADVBOX']];   // 0080: um sistema por e-mail
      const nome = `produtividade_${sufixo}.csv`;
      lista.push({ chave: 'produtividade', titulo: '1. Produtividade diária', desc: `Tarefas concluídas em ${data(dia)} (pela data de conclusão no Atlas ou no ADVBOX).`,
        kpis: [['Concluídas no dia', prod.length], ...contas.map(([t, f]) => ['No ' + t, prod.filter(f).length])],
        corpo: resumosHtml(prod, contas) + detalhesHtml('Tarefas concluídas', prod, [colT, colP, colS, { titulo: 'Concluída às', valor: x => hora(x.concluida_em), num: true }], max, nome, 'Nenhuma tarefa concluída neste dia.'),
        texto: `Concluídas no dia: ${prod.length}\n` + textoResumo(prod, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Concluída em'], ...prod.map(x => [...csvBase(x), dataHora(x.concluida_em)])]) } }); }

    { const contas = [['Vencidos', x => x.situacao === 'vencido'], ['Vencem no dia', x => x.situacao === 'no_dia'], ['A vencer', x => x.situacao === 'a_vencer']];
      const nome = `prazos_em_aberto_${sufixo}.csv`, urg = ab.filter(x => x.situacao !== 'a_vencer');
      lista.push({ chave: 'em_aberto', titulo: '2. Prazos em aberto', desc: `Prazos fatais sem conclusão ao fim de ${data(dia)}, com responsável e data.`,
        kpis: [['Em aberto', ab.length], ['Vencidos', ab.filter(contas[0][1]).length, true], ['Vencem no dia', ab.filter(contas[1][1]).length, true], ['A vencer', ab.filter(contas[2][1]).length]],
        corpo: resumosHtml(ab, contas) + detalhesHtml('Vencidos e que vencem no dia', urg, [colT, colP, colS, colPF, colSit], max, nome, 'Nenhum prazo vencido ou vencendo no dia.') +
          (ab.length > urg.length ? `<p style="${S.sutil}">Os ${num(ab.length - urg.length)} prazos a vencer estão na planilha anexa <b>${esc(nome)}</b>.</p>` : ''),
        texto: `Em aberto: ${ab.length} (vencidos ${ab.filter(contas[0][1]).length}, vencem no dia ${ab.filter(contas[1][1]).length})\n` + textoResumo(ab, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'], ...ab.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao]])]) } }); }

    { const contas = [['Pendentes', x => x.situacao === 'pendente'], ['Já concluídos', x => x.situacao === 'concluido']];
      const nome = `prazos_fatais_dia_seguinte_${sufixo}.csv`, pend = seg.filter(contas[0][1]);
      lista.push({ chave: 'pf_seguinte', titulo: '3. Prazos fatais do dia seguinte', desc: `Todos os prazos fatais de ${rotSeg}` +
          (r.seguinte.de !== r.seguinte.ate ? ' (de sexta, inclui o fim de semana e a segunda-feira).' : '.') + ' Com os responsáveis.',
        kpis: [['Prazos fatais', seg.length], ['Pendentes', pend.length, true], ['Já concluídos', seg.length - pend.length]],
        corpo: resumosHtml(seg, contas) + detalhesHtml('Pendentes', pend, [colT, colP, colS, colPF], max, nome, 'Nenhum prazo fatal pendente no dia seguinte.'),
        texto: `Prazos fatais de ${rotSeg}: ${seg.length} (pendentes ${pend.length})\n` + textoResumo(seg, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'], ...seg.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao]])]) } }); }

    { const contas = [['Cumpridos', x => x.situacao === 'cumprido'], ['Com atraso', x => x.situacao === 'cumprido_atraso'], ['Em aberto', x => x.situacao === 'em_aberto'],
                      ['Sem justificativa', x => x.situacao !== 'cumprido' && !x.justificativa]];
      const nome = `cumprimento_prazos_fatais_${sufixo}.csv`, nao = pd.filter(x => x.situacao !== 'cumprido');
      const semJust = nao.filter(x => !x.justificativa).length;
      lista.push({ chave: 'cumprimento', titulo: '4. Cumprimento dos prazos fatais do dia', desc: `Prazos fatais de ${data(dia)}: cumpridos, cumpridos com atraso e em aberto. Os não cumpridos aparecem destacados, com a justificativa e o responsável.`,
        kpis: [['Prazos fatais do dia', pd.length], ['Cumpridos', pd.filter(contas[0][1]).length], ['Cumpridos com atraso', pd.filter(contas[1][1]).length, true],
               ['Em aberto', pd.filter(contas[2][1]).length, true], ['Sem justificativa', semJust, true]],
        corpo: resumosHtml(pd, contas) + (nao.length
          ? detalhesHtml('Não cumpridos no dia', nao, [colT, colP, colS, colSit, { titulo: 'Concluída em', valor: x => x.concluida_em ? dataHora(x.concluida_em) : '—' },
              { titulo: 'Justificativa', html: x => x.justificativa ? esc(just(x)) : '<b style="color:#b3261e">Sem justificativa</b>' }], max, nome, '')
          : `<p style="color:#1e6b35;font-weight:bold">${pd.length ? 'Todos os prazos fatais do dia foram cumpridos.' : 'Nenhum prazo fatal neste dia.'}</p>`),
        texto: `Prazos fatais do dia: ${pd.length} (cumpridos ${pd.filter(contas[0][1]).length}, com atraso ${pd.filter(contas[1][1]).length}, em aberto ${pd.filter(contas[2][1]).length}, sem justificativa ${semJust})\n` +
          nao.map(x => `  ${x.equipe} / ${x.responsavel}: ${x.compromisso || '(sem título)'} — ${SIT[x.situacao]} — ${x.justificativa ? 'Justificativa: ' + just(x) : 'SEM JUSTIFICATIVA'}`).join('\n'),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Prazo fatal', 'Situação', 'Concluída em', 'Justificativa', 'Origem da justificativa', 'Justificado por', 'Justificado em'],
          ...pd.map(x => [...csvBase(x), data(x.prazo_fatal), SIT[x.situacao], x.concluida_em ? dataHora(x.concluida_em) : '',
            x.justificativa ? x.justificativa.texto : (x.situacao === 'cumprido' ? '' : 'Sem justificativa'), x.justificativa ? x.justificativa.origem : '',
            x.justificativa ? x.justificativa.por || '' : '', x.justificativa ? dataHora(x.justificativa.em) : ''])]) } }); }
    return lista;
  }

  // 0080: cada e-mail traz um sistema só (Atlas Gestor ou ADVBOX); sem sistema = formato da 0079
  const SLUG = { 'Atlas Gestor': 'atlas', 'ADVBOX': 'advbox' };
  function envolver(titulo, r, miolo, sistema) {
    const f = r.fontes || {};
    const fAtlas = `Atlas Gestor: ${num(f.atlas)} tarefas (atualizado em ${dataHora(f.atlas_atualizado_em)}).`;
    const fAdv = `ADVBOX: ${num(f.advbox)} tarefas` + (f.advbox_lido_em ? ` (última leitura pela API em ${dataHora(f.advbox_lido_em)}).` : '.');
    const fontes = sistema === 'Atlas Gestor' ? fAtlas : sistema === 'ADVBOX' ? fAdv : fAtlas + ' ' + fAdv;
    const nota = sistema === 'Atlas Gestor' ? 'Prazo fatal = o prazo fatal do Atlas (PF Judicial). Responsável = o principal da tarefa no Atlas.'
      : sistema === 'ADVBOX' ? 'Prazo fatal = a anotação "PF:" das Observações ou, sem ela, o prazo fatal da tarefa. Responsável = o primeiro da tarefa no ADVBOX.'
      : 'Prazo fatal = PF Judicial (no Atlas, o prazo fatal dele; no ADVBOX, a anotação "PF:" das Observações) ou, sem ele, o prazo fatal da tarefa. Responsável = o principal da tarefa no Atlas ou o primeiro no ADVBOX.';
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${ESTILO}</style></head><body>` +
      `<div style="font-family:Arial,Helvetica,sans-serif;color:#323232;max-width:980px;font-size:14px;line-height:1.4">` +
      `<div style="font-size:12px;color:#8a6d2b;letter-spacing:.5px;text-transform:uppercase">Controladoria Jurídica · Oliveira e Camilo</div>` +
      `<h1 style="font-size:21px;margin:4px 0 6px;color:#323232">${esc(titulo)}</h1>` +
      `<p style="margin:0 0 4px">Relatórios de ${esc(semana(r.dia))}, ${data(r.dia)}` + (sistema ? `, <b>somente com as tarefas do ${esc(sistema)}</b>` : '') +
      `, separados por equipe e por colaborador. As listas completas estão nas planilhas anexas.</p>` +
      (r.dia === r.hoje ? `<p style="${S.sutil}">Retrato do dia até as ${esc(hora(r.gerado_em))}: o que for concluído depois disso não entra neste e-mail (aparece na Visão geral do painel).</p>` : '') +
      `<p style="${S.sutil}">${esc(fontes)}</p>` + miolo +
      `<p style="${S.sutil};margin-top:24px;border-top:1px solid #e3e3e3;padding-top:6px">${esc(nota)} Quantidade de tarefas não mede a qualidade do trabalho. ` +
      `Gerado pelo sistema da controladoria em ${esc(dataHora(r.gerado_em))}.</p></div></body></html>`;
  }
  const secaoHtml = s => `<h2 style="${S.h2}">${esc(s.titulo)}</h2><p style="${S.sutil}">${esc(s.desc)}</p>` + kpisHtml(s.kpis) + s.corpo;
  const anexo = a => ({ nome: a.nome, tipo: 'text/csv', base64: base64Utf8(a.conteudo) });

  function montarUm(d, sistema, r) {
    const max = Number.isFinite(d.max_linhas) ? d.max_linhas : 50, dia = data(r.dia);
    const secs = relatorios(r, max, (sistema ? SLUG[sistema] + '_' : '') + r.dia);
    const tag = sistema ? ` — ${sistema}` : '', chave = sistema ? SLUG[sistema] + '_' : '';
    const rodapeTxt = '\n\nAs listas completas, por equipe e por colaborador, estão nas planilhas anexas.\nControladoria Jurídica · Oliveira e Camilo';
    const so = sistema ? `Somente as tarefas do ${sistema}.\n\n` : '';
    if (d.modo === 'separados') {
      return secs.map(s => ({ chave: chave + s.chave, sistema, assunto: `${s.titulo}${tag} — ${dia}`,
        html: envolver(`${s.titulo}${tag} — ${dia}`, r, secaoHtml(s), sistema), texto: `${s.titulo}${tag} — ${dia}\n\n${so}${s.texto}${rodapeTxt}`, anexos: [anexo(s.anexo)] }));
    }
    const titulo = `Relatórios diários da controladoria${tag} — ${dia}`;
    return [{ chave: chave + 'unico', sistema, assunto: titulo, html: envolver(titulo, r, secs.map(secaoHtml).join(''), sistema),
      texto: `${titulo}\n\n${so}` + secs.map(s => `${s.titulo}\n${s.texto}`).join('\n\n') + rodapeTxt, anexos: secs.map(s => anexo(s.anexo)) }];
  }
  // sistema sem nenhuma tarefa no relatório (por exemplo, ADVBOX sem leitura): sem rascunho
  const temTarefas = r => (r.fontes ? Number(r.fontes.atlas || 0) + Number(r.fontes.advbox || 0) : 1) > 0;
  function montar(d) {
    if (Array.isArray(d.relatorios)) return d.relatorios.filter(x => x.relatorio && temTarefas(x.relatorio)).flatMap(x => montarUm(d, x.sistema, x.relatorio));
    return montarUm(d, null, d.relatorio);
  }

  raiz.OCRelatorioDiretoria = { montar, csv, agrupar, resumos };
})(typeof globalThis !== 'undefined' ? globalThis : this);
