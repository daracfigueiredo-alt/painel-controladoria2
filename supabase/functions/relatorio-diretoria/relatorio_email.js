/* Monta o e-mail diário da diretoria com os 4 relatórios da Visão geral (0078/0079, 27/12/2026; visual refeito em 28/12/2026).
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
  const COR_SIT = { vencido: '#b3261e', em_aberto: '#b3261e', no_dia: '#8a5a00', cumprido_atraso: '#8a5a00', pendente: '#8a5a00', cumprido: '#1e6b35', concluido: '#1e6b35', a_vencer: '#555555' };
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

  // ------------------------------------------------------------ HTML
  // O Gmail descarta o <style> do <head> quando o rascunho é aberto e enviado. Por isso TODO o visual vai em atributos
  // (bgcolor, cellpadding, width, align) e em estilos dentro das próprias células. Não voltar a usar class/<style>.
  // O Gmail corta mensagens acima de ~102 KB: montarUm reduz as linhas do corpo até caber em LIMITE_HTML.
  const LIMITE_HTML = 95000;
  const C = { escuro: '#323232', ouro: '#c9a24a', ouroTxt: '#7a5d1e', areia: '#f1ede4', faixa: '#e9e2d2', zebra: '#faf8f4', linha: '#ddd', cinza: '#666', verm: '#b3261e', ambar: '#8a5a00', verde: '#1e6b35' };
  const LN = `border-bottom:1px solid ${C.linha}`;
  const S = {
    h2: `font-size:18px;line-height:1.3;color:${C.escuro};border-bottom:3px solid ${C.ouro};padding-bottom:6px;margin:36px 0 8px`,
    h3: `font-size:14px;color:${C.escuro};margin:20px 0 6px`,
    sutil: `color:${C.cinza};font-size:12px;margin:4px 0 10px`
  };
  const TAB = `<table width="100%" cellspacing="0" cellpadding="7" border="0" style="border-collapse:collapse;font-size:13px;line-height:1.35;color:${C.escuro};border:1px solid ${C.linha};margin:0 0 14px">`;
  const larg = w => w ? ` width="${w}"` : '';
  const cabecalho = cols => `<tr bgcolor="${C.escuro}">` + cols.map(c =>
    `<th${larg(c.w)} align="${c.al || 'left'}" valign="bottom" style="color:#ffffff;font-size:12px">${esc(c.titulo)}</th>`).join('') + '</tr>';

  // nomes e tarefas chegam em MAIÚSCULAS; no e-mail vão em caixa normal, para leitura (as planilhas continuam como no sistema)
  const MIUDAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
  const maiuscula = p => p.replace(/^([^\p{L}]*)(\p{L})/u, (_, a, b) => a + b.toUpperCase()).replace(/(['´’-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  function nomeProprio(v) {
    const s = String(v || ''); if (!s || s !== s.toUpperCase() || /[@()]/.test(s)) return s;
    return s.toLowerCase().split(' ').map((p, i) => i && MIUDAS.has(p) ? p : maiuscula(p)).join(' ');
  }
  const SIGLAS = /^(RC\d*|PF|JG|CNJ|CPC|CLT|STJ|STF|TST|TJ[A-Z]{0,2}|TRF\d?|TRT\d*|INSS|FGTS|CPF|CNPJ|AJG|RPV|PJE|ADVBOX|LOY|SISBAJUD|RENAJUD|INFOJUD|BACENJUD|SERASA|SPC|PROCON|II|III|IV)$/;
  function tarefaTxt(v) {
    const s = String(v || '(sem título)'); if (s !== s.toUpperCase()) return s;
    const t = s.split(/(\s+|\/)/).map(p => SIGLAS.test(p) ? p : p.toLowerCase()).join('');
    return t.replace(/^\p{Ll}/u, x => x.toUpperCase());
  }
  const cortar = (v, n) => { const s = String(v || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n).replace(/[\s,;-]+\S*$/, '') + '…'; };
  const plural = (n, um, varios) => `${num(n)} ${n === 1 ? um : varios}`;
  const temEquipes = itens => new Set(itens.map(x => x.equipe)).size > 1 || itens.some(x => x.equipe !== 'Sem equipe');

  // tom: 'r' vermelho, 'a' âmbar, 'v' verde (só quando o número é maior que zero)
  const TOM = { r: C.verm, a: C.ambar, v: C.verde };
  const valorTom = (v, tom) => v ? (TOM[tom] ? `<b style="color:${TOM[tom]}">${num(v)}</b>` : num(v)) : '<span style="color:#767676">0</span>';

  // painel do topo (e-mail único): um número por relatório
  function painelHtml(cartoes) {
    const w = Math.floor(100 / cartoes.length) + '%';
    return `<table width="100%" cellspacing="0" cellpadding="12" border="0" style="border-collapse:collapse;border:1px solid ${C.linha};margin:16px 0 0"><tr>` +
      cartoes.map(([r, v, tom, leg], i) => `<td width="${w}" valign="top" bgcolor="${C.zebra}" style="${i ? `border-left:1px solid ${C.linha};` : ''}border-top:4px solid ${v && TOM[tom] || C.ouro}">` +
        `<div style="font-size:12px;color:${C.cinza}">${esc(r)}</div><div style="font-size:28px;line-height:1.25;font-weight:bold;color:${v && TOM[tom] || C.escuro}">${num(v)}</div>` +
        `<div style="font-size:12px;color:${C.cinza}">${esc(leg)}</div></td>`).join('') + '</tr></table>';
  }
  // números do relatório, numa linha só
  function kpisHtml(kpis) {
    if (kpis.length < 2) return '';   // número único: já está no total da tabela
    return `<table cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:10px 0 4px"><tr>` +
      kpis.map(([r, v, tom], i) => `<td valign="top" style="padding:0 18px 0 ${i ? '18px' : '0'}${i ? `;border-left:1px solid ${C.linha}` : ''}">` +
        `<div style="font-size:20px;font-weight:bold;color:${v && TOM[tom] || C.escuro}">${num(v)}</div><div style="font-size:12px;color:${C.cinza}">${esc(r)}</div></td>`).join('') + '</tr></table>';
  }
  // resumo: uma tabela por colaborador, com total no fim; as equipes entram como faixa quando existem
  function resumosHtml(itens, contas) {
    if (!itens.length) return '';
    const r = resumos(itens, contas), comEq = temEquipes(itens);
    const cols = [{ titulo: 'Colaborador' }, ...contas.map(([t]) => ({ titulo: t, w: '13%', al: 'right' })), { titulo: 'Total', w: '13%', al: 'right' }];
    const cels = (l, forte) => l.v.map((v, i) => `<td align="right" style="${LN}">${valorTom(v, contas[i][2])}</td>`).join('') +
      `<td align="right" style="${LN}">${forte ? `<b>${num(l.total)}</b>` : num(l.total)}</td>`;
    let h = `<h3 style="${S.h3}">Por ${comEq ? 'equipe e ' : ''}colaborador</h3>` + TAB + cabecalho(cols);
    for (const e of r.equipes) {
      if (comEq) h += `<tr bgcolor="${C.faixa}"><td style="${LN}"><b>${esc(e.equipe)}</b></td>${cels(e, true)}</tr>`;
      r.colaboradores.filter(c => c.equipe === e.equipe).forEach((l, i) => {
        h += `<tr${i % 2 ? ` bgcolor="${C.zebra}"` : ''}><td style="${LN}${comEq ? ';padding-left:20px' : ''}">${esc(nomeProprio(l.colaborador))}</td>${cels(l)}</tr>`;
      });
    }
    const t = { v: contas.map(([, f]) => itens.filter(f).length), total: itens.length };
    return h + `<tr bgcolor="${C.areia}"><td><b>Total</b></td>` + t.v.map(v => `<td align="right"><b>${num(v)}</b></td>`).join('') + `<td align="right"><b>${num(t.total)}</b></td></tr></table>`;
  }

  // tarefas idênticas (mesma tarefa, processo, prazo, situação e justificativa) viram uma linha só, com a quantidade
  function juntarIguais(l) {
    const m = new Map();
    for (const x of l) {
      const k = JSON.stringify([x.origem, x.compromisso, x.processo, x.partes, x.prazo_fatal, x.situacao, x.justificativa ? [x.justificativa.texto, x.justificativa.origem, x.justificativa.por, x.justificativa.em] : null]);
      if (!m.has(k)) m.set(k, []); m.get(k).push(x);
    }
    return [...m.values()];
  }
  const peq = t => `<br><span style="color:${C.cinza};font-size:12px">${t}</span>`;
  const tarefaHtml = g => {
    const x = g[0], t = `<b>${esc(tarefaTxt(x.compromisso))}</b>`;
    return (x.link ? `<a href="${esc(x.link)}" style="color:${C.ouroTxt}">${t}</a>` : t) +
      (g.length > 1 ? peq(`${num(g.length)} tarefas iguais`) : '');
  };
  const procHtml = g => (g[0].processo ? esc(g[0].processo) : `<span style="color:${C.cinza}">Sem número de processo</span>`) +
    (g[0].partes ? peq(esc(cortar(g[0].partes, 95))) : '');
  const sitHtml = (g, compl) => `<b style="color:${COR_SIT[g[0].situacao] || C.escuro}">${esc(SIT[g[0].situacao] || g[0].situacao)}</b>` +
    (compl ? peq(esc(compl)) : '');
  const faixaHoras = (g, f) => { const v = [...new Set(g.map(x => x.concluida_em).filter(Boolean).sort().map(f))]; return !v.length ? '—' : v.length === 1 ? v[0] : `${v[0]} a ${v[v.length - 1]}`; };

  // lista por colaborador, numa tabela só (as colunas ficam alinhadas do começo ao fim). Se não couber em max linhas,
  // todos os colaboradores aparecem com as primeiras k tarefas e o total real; o restante vai na planilha.
  function detalhesHtml(titulo, itens, cols, max, anexo, vazio) {
    if (!itens.length) return `<p style="${S.sutil}">${esc(vazio)}</p>`;
    const comEq = temEquipes(itens);
    const eqs = agrupar(itens).map(([e, cs]) => [e, cs.map(([c, l]) => [c, l, juntarIguais(l)])]);
    const tam = eqs.flatMap(([, cs]) => cs.map(c => c[2].length)), linhas = k => tam.reduce((s, n) => s + Math.min(n, k), 0);
    let k = Math.max(0, ...tam); while (k > 0 && linhas(k) > max) k--;
    const cortou = tam.some(n => n > k);
    let h = `<h3 style="${S.h3}">${esc(titulo)} (${num(itens.length)})</h3>`;
    if (cortou) h += `<p style="${S.sutil}">` + (k ? `Até ${plural(k, 'linha', 'linhas')} por colaborador. ` : '') + `A lista completa está na planilha <b>${esc(anexo)}</b>.</p>`;
    if (!k) return h;
    h += TAB + cabecalho(cols);
    for (const [e, cs] of eqs) {
      if (comEq) h += `<tr bgcolor="${C.ouro}"><td colspan="${cols.length}"><b>${esc(e)}</b></td></tr>`;
      for (const [c, l, gs] of cs) {
        const ver = gs.slice(0, k), resto = l.length - ver.reduce((s, g) => s + g.length, 0);
        h += `<tr bgcolor="${C.faixa}"><td colspan="${cols.length}"><b>${esc(nomeProprio(c))}</b> &nbsp;${plural(l.length, 'tarefa', 'tarefas')}</td></tr>`;
        for (const g of ver) h += '<tr valign="top">' + cols.map(o => `<td${o.al ? ` align="${o.al}"` : ''} style="${LN}">${o.html(g)}</td>`).join('') + '</tr>';
        if (resto) h += `<tr><td colspan="${cols.length}" style="${LN};color:${C.cinza};font-size:12px">+ ${plural(resto, 'tarefa', 'tarefas')} na planilha</td></tr>`;
      }
    }
    return h + '</table>';
  }
  const textoResumo = (itens, contas) => { const comEq = temEquipes(itens); return resumos(itens, contas).colaboradores
    .map(l => `  ${comEq ? l.equipe + ' / ' : ''}${l.colaborador}: ` + (contas.length ? `${contas.map(([t], i) => `${t} ${l.v[i]}`).join(', ')} (total ${l.total})` : `${l.total}`)).join('\n') || '  Nada neste dia.'; };

  // ------------------------------------------------------------ os 4 relatórios
  function relatorios(r, lim, sufixo) {   // lim = linhas no corpo, por relatório
    const dia = r.dia, prod = r.produtividade || [], ab = r.em_aberto || [], seg = r.pf_seguinte || [], pd = r.pf_do_dia || [];
    const rotSeg = r.seguinte.de === r.seguinte.ate ? data(r.seguinte.de) : `${data(r.seguinte.de)} a ${data(r.seguinte.ate)}`;
    const umSistema = /^(atlas|advbox)_/.test(sufixo || '');
    const colT = { titulo: 'Tarefa', w: '27%', html: tarefaHtml }, colP = { titulo: 'Processo e partes', html: procHtml };
    const colS = umSistema ? [] : [{ titulo: 'Sistema', w: '10%', html: g => esc(g[0].origem) }];   // um sistema por e-mail: a coluna só repetiria o título
    const colPF = { titulo: 'Prazo fatal', w: '12%', html: g => data(g[0].prazo_fatal) };
    const atraso = x => { const n = x.prazo_fatal ? Math.round((Date.parse(String(dia).slice(0, 10)) - Date.parse(String(x.prazo_fatal).slice(0, 10))) / 864e5) : 0; return n > 0 ? 'há ' + plural(n, 'dia', 'dias') : ''; };
    const colSit = { titulo: 'Situação', w: '14%', html: g => sitHtml(g, g[0].situacao === 'vencido' ? atraso(g[0]) : '') };
    const colSitDia = { titulo: 'Situação', w: '14%', html: g => sitHtml(g, g.some(x => x.concluida_em) ? 'em ' + faixaHoras(g, dataHora) : '') };
    // no corpo a justificativa vai resumida, sem a hora 00:00 (o ADVBOX só guarda a data); inteira na planilha
    const colJust = { titulo: 'Justificativa', w: '31%', html: g => { const j = g[0].justificativa; if (!j) return `<b style="color:${C.verm}">Sem justificativa</b>`;
      return `${esc(cortar(j.texto, 220))}${peq(esc([j.origem, j.por, dataHora(j.em).replace(/,? 00:00$/, '')].filter(Boolean).join(' · ')))}`; } };
    const just = x => x.justificativa ? `${x.justificativa.texto} (${x.justificativa.origem}${x.justificativa.por ? ', ' + x.justificativa.por : ''}, ${dataHora(x.justificativa.em)})` : '';
    const lista = [];

    { const contas = umSistema ? [] : [['Atlas', x => x.origem === 'Atlas'], ['ADVBOX', x => x.origem === 'ADVBOX']];   // 0080: um sistema por e-mail
      const nome = `produtividade_${sufixo}.csv`;
      lista.push({ chave: 'produtividade', titulo: '1. Produtividade diária', desc: `Tarefas concluídas em ${data(dia)} (pela data de conclusão no ${umSistema ? (/^atlas/.test(sufixo) ? 'Atlas' : 'ADVBOX') : 'Atlas ou no ADVBOX'}).`,
        painel: ['Concluídas no dia', prod.length, '', 'relatório 1'],
        kpis: [['Concluídas no dia', prod.length], ...contas.map(([t, f]) => ['No ' + t, prod.filter(f).length])],
        corpo: resumosHtml(prod, contas) + detalhesHtml('Tarefas concluídas', prod, [colT, colP, ...colS, { titulo: 'Concluída às', w: '16%', html: g => faixaHoras(g, hora) }], lim.produtividade, nome, 'Nenhuma tarefa concluída neste dia.'),
        texto: `Concluídas no dia: ${prod.length}\n` + textoResumo(prod, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Concluída em'], ...prod.map(x => [...csvBase(x), dataHora(x.concluida_em)])]) } }); }

    { const contas = [['Vencidos', x => x.situacao === 'vencido', 'r'], ['Vencem no dia', x => x.situacao === 'no_dia', 'a'], ['A vencer', x => x.situacao === 'a_vencer']];
      const nome = `prazos_em_aberto_${sufixo}.csv`, urg = ab.filter(x => x.situacao !== 'a_vencer');
      lista.push({ chave: 'em_aberto', titulo: '2. Prazos em aberto', desc: `Prazos fatais sem conclusão ao fim de ${data(dia)}, com responsável e data.`,
        painel: ['Prazos vencidos', ab.filter(contas[0][1]).length, 'r', 'relatório 2'],
        kpis: [['Em aberto', ab.length], ['Vencidos', ab.filter(contas[0][1]).length, 'r'], ['Vencem no dia', ab.filter(contas[1][1]).length, 'a'], ['A vencer', ab.filter(contas[2][1]).length]],
        corpo: resumosHtml(ab, contas) + detalhesHtml('Vencidos e que vencem no dia', urg, [colT, colP, ...colS, colPF, colSit], lim.em_aberto, nome, 'Nenhum prazo vencido ou vencendo no dia.') +
          (ab.length > urg.length ? `<p style="${S.sutil}">Os ${num(ab.length - urg.length)} prazos a vencer estão na planilha anexa <b>${esc(nome)}</b>.</p>` : ''),
        texto: `Em aberto: ${ab.length} (vencidos ${ab.filter(contas[0][1]).length}, vencem no dia ${ab.filter(contas[1][1]).length})\n` + textoResumo(ab, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'], ...ab.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao]])]) } }); }

    { const contas = [['Pendentes', x => x.situacao === 'pendente', 'a'], ['Já concluídos', x => x.situacao === 'concluido', 'v']];
      const nome = `prazos_fatais_dia_seguinte_${sufixo}.csv`, pend = seg.filter(contas[0][1]);
      lista.push({ chave: 'pf_seguinte', titulo: '3. Prazos fatais do dia seguinte', desc: `Todos os prazos fatais de ${rotSeg}` +
          (r.seguinte.de !== r.seguinte.ate ? ' (de sexta, inclui o fim de semana e a segunda-feira).' : '.') + ' Com os responsáveis.',
        painel: ['Pendentes para o dia seguinte', pend.length, 'a', 'relatório 3'],
        kpis: [['Prazos fatais', seg.length], ['Pendentes', pend.length, 'a'], ['Já concluídos', seg.length - pend.length, 'v']],
        corpo: resumosHtml(seg, contas) + detalhesHtml('Pendentes', pend, [colT, colP, ...colS, colPF], lim.pf_seguinte, nome, 'Nenhum prazo fatal pendente no dia seguinte.'),
        texto: `Prazos fatais de ${rotSeg}: ${seg.length} (pendentes ${pend.length})\n` + textoResumo(seg, contas),
        anexo: { nome, conteudo: csv([[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'], ...seg.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao]])]) } }); }

    { const contas = [['Cumpridos', x => x.situacao === 'cumprido', 'v'], ['Com atraso', x => x.situacao === 'cumprido_atraso', 'a'], ['Em aberto', x => x.situacao === 'em_aberto', 'r'],
                      ['Sem justificativa', x => x.situacao !== 'cumprido' && !x.justificativa, 'r']];
      const nome = `cumprimento_prazos_fatais_${sufixo}.csv`, nao = pd.filter(x => x.situacao !== 'cumprido');
      const semJust = nao.filter(x => !x.justificativa).length;
      lista.push({ chave: 'cumprimento', titulo: '4. Cumprimento dos prazos fatais do dia', desc: `Prazos fatais de ${data(dia)}: cumpridos, cumpridos com atraso e em aberto. Os não cumpridos aparecem abaixo, com a justificativa e o responsável.`,
        painel: ['Em aberto com prazo no dia', pd.filter(contas[2][1]).length, 'r', 'relatório 4'],
        kpis: [['Prazos fatais do dia', pd.length], ['Cumpridos', pd.filter(contas[0][1]).length, 'v'], ['Cumpridos com atraso', pd.filter(contas[1][1]).length, 'a'],
               ['Em aberto', pd.filter(contas[2][1]).length, 'r'], ['Sem justificativa', semJust, 'r']],
        corpo: resumosHtml(pd, contas) + (nao.length
          ? detalhesHtml('Não cumpridos no dia', nao, [{ ...colT, w: '22%' }, colP, ...colS, { ...colSitDia, w: '12%' }, colJust], lim.cumprimento, nome, '')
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
    const deHoje = r.dia === r.hoje;
    const fAtlas = `Atlas Gestor: ${num(f.atlas)} tarefas, atualizadas em ${dataHora(f.atlas_atualizado_em)}.`;
    const fAdv = `ADVBOX: ${num(f.advbox)} tarefas` + (f.advbox_lido_em ? `, lidas em ${dataHora(f.advbox_lido_em)}.` : '.');
    // os dados são os da última leitura do sistema, não os da hora em que o e-mail foi montado
    const fontes = (sistema === 'Atlas Gestor' ? fAtlas : sistema === 'ADVBOX' ? fAdv : fAtlas + ' ' + fAdv) +
      (deHoje ? ' O que mudou depois disso não entra neste e-mail.' : '');
    const nota = sistema === 'Atlas Gestor' ? 'Prazo fatal = o prazo fatal do Atlas (PF Judicial). Responsável = o principal da tarefa no Atlas.'
      : sistema === 'ADVBOX' ? 'Prazo fatal = a anotação "PF:" das Observações ou, sem ela, o prazo fatal da tarefa. Responsável = o primeiro da tarefa no ADVBOX.'
      : 'Prazo fatal = PF Judicial (no Atlas, o prazo fatal dele; no ADVBOX, a anotação "PF:" das Observações) ou, sem ele, o prazo fatal da tarefa. Responsável = o principal da tarefa no Atlas ou o primeiro no ADVBOX.';
    return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>` +
      `<div style="font-family:Arial,Helvetica,sans-serif;color:${C.escuro};max-width:900px;font-size:14px;line-height:1.45">` +
      `<table width="100%" cellspacing="0" cellpadding="18" border="0" style="border-collapse:collapse"><tr><td bgcolor="${C.escuro}" style="border-bottom:4px solid ${C.ouro}">` +
      `<div style="font-size:12px;color:#e3c27a">Oliveira e Camilo · Controladoria Jurídica</div>` +
      `<h1 style="font-size:22px;line-height:1.3;margin:4px 0 0;color:#ffffff">${esc(titulo)}</h1></td></tr></table>` +
      `<p style="margin:16px 0 4px">Relatórios de ${esc(semana(r.dia))}, ${data(r.dia)}` + (sistema ? `, <b>somente com as tarefas do ${esc(sistema)}</b>` : '') +
      `, por colaborador. As listas completas estão nas planilhas anexas.</p>` +
      `<p style="${S.sutil}">${esc(fontes)}</p>` + miolo +
      `<p style="${S.sutil};margin-top:28px;border-top:1px solid ${C.linha};padding-top:10px">${esc(nota)} Quantidade de tarefas não mede a qualidade do trabalho. ` +
      `Gerado pelo sistema da controladoria em ${esc(dataHora(r.gerado_em))}.</p></div></body></html>`;
  }
  const secaoHtml = s => `<h2 style="${S.h2}">${esc(s.titulo)}</h2><p style="${S.sutil}">${esc(s.desc)}</p>` + kpisHtml(s.kpis) + s.corpo;
  const anexo = a => ({ nome: a.nome, tipo: 'text/csv', base64: base64Utf8(a.conteudo) });

  // Gmail corta mensagens grandes: diminui as linhas do corpo até caber (as planilhas vão sempre completas).
  // Os prazos têm prioridade: primeiro encolhe a lista de tarefas concluídas (até 1 linha por colaborador), só depois as demais.
  function montarUm(d, sistema, r) {
    const m0 = Number.isFinite(d.max_linhas) ? d.max_linhas : 50, pessoas = new Set((r.produtividade || []).map(x => x.equipe + '|' + x.responsavel)).size;
    const lim = { produtividade: m0, em_aberto: m0, pf_seguinte: m0, cumprimento: m0 }, menos = n => n > 5 ? Math.floor(n * 0.9) : 0;
    for (;;) {
      const m = montarCom(d, sistema, r, lim);
      if (m.every(e => new TextEncoder().encode(e.html).length <= LIMITE_HTML)) return m;
      if (lim.produtividade > pessoas) lim.produtividade = Math.max(pessoas, menos(lim.produtividade));
      else if (lim.em_aberto + lim.pf_seguinte + lim.cumprimento > 0) for (const k of ['em_aberto', 'pf_seguinte', 'cumprimento']) lim[k] = menos(lim[k]);
      else if (lim.produtividade > 0) lim.produtividade = 0;
      else return m;
    }
  }
  function montarCom(d, sistema, r, lim) {
    const dia = data(r.dia);
    const secs = relatorios(r, lim, (sistema ? SLUG[sistema] + '_' : '') + r.dia);
    const tag = sistema ? ` — ${sistema}` : '', chave = sistema ? SLUG[sistema] + '_' : '';
    const rodapeTxt = '\n\nAs listas completas, por equipe e por colaborador, estão nas planilhas anexas.\nControladoria Jurídica · Oliveira e Camilo';
    const so = sistema ? `Somente as tarefas do ${sistema}.\n\n` : '';
    if (d.modo === 'separados') {
      return secs.map(s => ({ chave: chave + s.chave, sistema, assunto: `${s.titulo}${tag} — ${dia}`,
        html: envolver(`${s.titulo}${tag} — ${dia}`, r, secaoHtml(s), sistema), texto: `${s.titulo}${tag} — ${dia}\n\n${so}${s.texto}${rodapeTxt}`, anexos: [anexo(s.anexo)] }));
    }
    const titulo = `Relatórios diários da controladoria${tag} — ${dia}`;
    return [{ chave: chave + 'unico', sistema, assunto: titulo, html: envolver(titulo, r, painelHtml(secs.map(s => s.painel)) + secs.map(secaoHtml).join(''), sistema),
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
