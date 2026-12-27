/* Visão geral (0078, 23/12/2026): os 4 relatórios do dia, sempre separados por equipe e por colaborador.
 *   1. Produtividade diária  2. Prazos em aberto  3. Prazos fatais do dia seguinte  4. Cumprimento dos prazos fatais do dia
 * Dados do Atlas e do ADVBOX (base atual + retrato do ADVBOX lido pela API), por visao_geral_relatorio.
 * Cada relatório imprime / gera PDF sozinho e baixa planilha (CSV). Os indicadores de antes ficam no fim, recolhidos. */
(function () {
  'use strict';
  const { h, data, dataHora, num, tabela, aviso } = UI;
  const C = () => window.Comum;
  const hojeISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const SIT = {
    vencido: ['Vencido', 'tag-erro'], no_dia: ['Vence no dia', 'tag-alerta'], a_vencer: ['A vencer', 'tag-neutra'],
    pendente: ['Pendente', 'tag-alerta'], concluido: ['Já concluído', 'tag-ok'],
    cumprido: ['Cumprido', 'tag-ok'], cumprido_atraso: ['Cumprido com atraso', 'tag-alerta'], em_aberto: ['Em aberto', 'tag-erro']
  };
  const tag = s => h('span', { class: 'tag ' + (SIT[s] || ['', 'tag-neutra'])[1] }, (SIT[s] || [s])[0]);
  const hora = v => v ? new Date(v).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : '—';
  const pode = (ctx, x) => ['admin', 'diretoria', 'lider'].includes(ctx.perfil.papel) || (ctx.perfil.colaborador_id && ctx.perfil.colaborador_id === x.responsavel_id);

  function baixarCsv(nome, linhas) {
    const esc = v => { const s = v === null || v === undefined ? '' : String(v); return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const txt = '\ufeff' + linhas.map(l => l.map(esc).join(';')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })), download: nome });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function imprimir(alvo) {
    document.body.classList.add('imprimindo-vg'); if (alvo) alvo.classList.add('vg-impresso');
    const abertos = [...document.querySelectorAll('.vg details')].map(d => [d, d.open]);
    abertos.forEach(([d]) => { d.open = true; });
    const fim = () => {
      document.body.classList.remove('imprimindo-vg'); if (alvo) alvo.classList.remove('vg-impresso');
      abertos.forEach(([d, o]) => { d.open = o; }); window.removeEventListener('afterprint', fim);
    };
    window.addEventListener('afterprint', fim); window.print();
  }

  // agrupa por equipe e, dentro dela, por colaborador (ordem alfabética; "Sem equipe" por último)
  function agrupar(itens) {
    const eq = new Map();
    for (const x of itens) {
      if (!eq.has(x.equipe)) eq.set(x.equipe, new Map());
      const m = eq.get(x.equipe); if (!m.has(x.responsavel)) m.set(x.responsavel, []); m.get(x.responsavel).push(x);
    }
    const ord = (a, b) => (a === 'Sem equipe') - (b === 'Sem equipe') || String(a).localeCompare(String(b), 'pt-BR');
    return [...eq.entries()].sort((a, b) => ord(a[0], b[0])).map(([e, m]) => [e, [...m.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'pt-BR'))]);
  }
  // tabelas-resumo por equipe e por colaborador; contas = [[rótulo, função(item) -> bool]]
  function resumos(itens, contas) {
    const g = agrupar(itens);
    const conta = lista => contas.map(([, f]) => lista.filter(f).length);
    const linhasEq = g.map(([e, cols]) => { const todos = cols.flatMap(c => c[1]); return { equipe: e, total: todos.length, v: conta(todos) }; });
    const linhasCol = g.flatMap(([e, cols]) => cols.map(([c, l]) => ({ equipe: e, colaborador: c, total: l.length, v: conta(l) })));
    const colsNum = contas.map(([t], i) => ({ titulo: t, valor: l => num(l.v[i]), num: true }));
    return h('div', { class: 'vg-resumos' },
      h('div', {}, h('h4', {}, 'Por equipe'), tabela([{ titulo: 'Equipe', valor: l => l.equipe }, ...colsNum, { titulo: 'Total', valor: l => num(l.total), num: true }],
        linhasEq, { compacta: true, vazio: 'Nada neste dia.' })),
      h('div', {}, h('h4', {}, 'Por colaborador'), tabela([{ titulo: 'Equipe', valor: l => l.equipe }, { titulo: 'Colaborador', valor: l => l.colaborador },
        ...colsNum, { titulo: 'Total', valor: l => num(l.total), num: true }], linhasCol, { compacta: true, vazio: 'Nada neste dia.' })));
  }
  // lista individualizada: equipe > colaborador > tarefas
  function detalhes(itens, colunas, vazio) {
    if (!itens.length) return h('p', { class: 'sutil' }, vazio);
    return h('details', { class: 'vg-detalhe' }, h('summary', {}, `Ver cada tarefa, por equipe e colaborador (${num(itens.length)})`),
      agrupar(itens).map(([e, cols]) => h('section', { class: 'vg-equipe' },
        h('h4', {}, e, h('span', { class: 'sutil' }, ` — ${num(cols.reduce((s, c) => s + c[1].length, 0))}`)),
        cols.map(([c, l]) => h('div', { class: 'vg-colab' }, h('h5', {}, c, h('span', { class: 'sutil' }, ` — ${num(l.length)}`)),
          tabela(colunas, l, { compacta: true }))))));
  }
  const colTarefa = { titulo: 'Tarefa', valor: x => x.link ? h('a', { href: x.link, target: '_blank', rel: 'noopener noreferrer' }, x.compromisso || '(sem título)') : (x.compromisso || '(sem título)'), larga: true };
  const colProc = { titulo: 'Processo / partes', valor: x => h('span', {}, x.processo || '—', x.partes ? h('span', { class: 'sutil' }, ' · ' + x.partes) : null) };
  const colOrigem = { titulo: 'Sistema', valor: x => x.origem };
  const colPrazo = { titulo: 'Prazo fatal', valor: x => h('span', { title: x.prazo_origem || '' }, data(x.prazo_fatal)) };
  const csvBase = x => [x.equipe, x.responsavel, x.origem, x.compromisso, x.processo, x.partes];
  const CSV_CAB = ['Equipe', 'Colaborador', 'Sistema', 'Tarefa', 'Processo', 'Partes'];

  function secao(id, titulo, desc, kpis, corpo, csv, aoMudar) {
    const s = h('section', { class: 'cartao vg-secao', id: 'vg-' + id });
    s.append(h('div', { class: 'vg-cab' }, h('h2', {}, titulo),
      h('div', { class: 'vg-acoes' },
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => imprimir(s) }, 'Imprimir / PDF'),
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: csv }, 'Baixar planilha (CSV)'))),
      h('p', { class: 'sutil' }, desc), h('div', { class: 'kpis' }, kpis), ...[].concat(corpo));
    if (aoMudar) aoMudar(s);
    return s;
  }
  const kpi = (rotulo, valor, desc, atencao) => h('div', { class: 'kpi kpi-estatico' + (atencao ? ' kpi-atencao' : '') },
    h('span', { class: 'kpi-rotulo' }, rotulo), h('span', { class: 'kpi-valor' }, num(valor)), desc ? h('span', { class: 'kpi-desc' }, desc) : null);

  async function abrir(raiz, ctx) {
    raiz.classList.add('vg');
    raiz.append(h('h1', {}, 'Visão geral'),
      h('p', { class: 'sutil' }, 'Relatórios do dia do sistema escolhido (Atlas Gestor ou ADVBOX; os dois nunca aparecem juntos), separados por equipe e por colaborador. Cada relatório pode ser impresso, salvo em PDF ou baixado como planilha.'));
    let dia = C().estado.vgDia || hojeISO();   // guardado no estado comum: trocar o sistema redesenha a tela e mantém o dia
    const inDia = h('input', { type: 'date', value: dia, max: hojeISO(), 'aria-label': 'Dia do relatório', onchange: e => { dia = e.target.value || hojeISO(); C().estado.vgDia = dia; desenhar(); } });
    const filtros = await C().barraFiltros(ctx, { periodo: false, extras: [
      h('label', { class: 'filtro' }, h('span', {}, 'Dia'), inDia),
      h('button', { type: 'button', class: 'btn btn-peq', onclick: () => imprimir(null) }, 'Imprimir relatório completo')] }, () => desenhar());
    const cab = h('p', { class: 'vg-imp-cab' }), corpo = h('div', { 'aria-live': 'polite' });
    const antes = h('details', { class: 'cartao vg-antes' }, h('summary', {}, 'Outros indicadores (período, como antes)'));
    raiz.append(filtros, cab, corpo, antes);
    let antesAberto = false;
    antes.addEventListener('toggle', () => { if (antes.open && !antesAberto) { antesAberto = true; const d = h('div'); antes.append(d); window.Indicadores.visaoGeral(d, ctx, { semTitulo: true }); } });

    let seq = 0;
    async function desenhar() {
      const n = ++seq;
      corpo.textContent = ''; corpo.append(h('p', { class: 'sutil' }, 'Calculando…'));
      const est = C().estado;
      const { data: r, error } = await ctx.sb.rpc('visao_geral_relatorio', { p_dia: dia, p_equipe: C().filtroId(est.equipe), p_colaborador: C().filtroId(est.colaborador) });
      if (n !== seq) return;
      corpo.textContent = '';
      if (error) { corpo.append(aviso('erro', 'Não foi possível montar os relatórios: ' + error.message)); return; }
      const sis = C().sistemaAtual(), nomeSis = C().nomeSistema(sis);
      const f = r.fontes, sufixo = (sis ? sis + '_' : '') + dia;
      cab.textContent = `Visão geral — ${nomeSis} — dia ${data(r.dia)} — gerado em ${dataHora(r.gerado_em)}`;
      corpo.append(h('p', { class: 'sutil vg-fontes' },
        (sis === 'advbox' ? `ADVBOX: ${num(f.advbox)} tarefas` + (f.advbox_lido_em ? ` (última leitura pela API em ${dataHora(f.advbox_lido_em)}).` : '.')
                          : `Atlas Gestor: ${num(f.atlas)} tarefas (atualizado em ${dataHora(f.atlas_atualizado_em)}).`) +
        (r.dia < r.hoje ? ' Dia passado: vale o retrato de agora; "em aberto" = sem conclusão até o fim daquele dia.' : '')));
      if (!f.atlas && !f.advbox) corpo.append(aviso('info', `Nenhuma tarefa do ${nomeSis} disponível para você com estes filtros.`));

      // 1. Produtividade diária
      const prod = r.produtividade;
      corpo.append(secao('produtividade', '1. Produtividade diária', `Tarefas concluídas em ${data(r.dia)} (pela data de conclusão no Atlas ou no ADVBOX).`,
        [kpi('Concluídas no dia', prod.length)],
        [resumos(prod, []),
         detalhes(prod, [colTarefa, colProc, colOrigem, { titulo: 'Concluída às', valor: x => hora(x.concluida_em), num: true }], 'Nenhuma tarefa concluída neste dia.')],
        () => baixarCsv(`produtividade_${sufixo}.csv`, [[...CSV_CAB, 'Concluída em'], ...prod.map(x => [...csvBase(x), dataHora(x.concluida_em)])])));

      // 2. Prazos em aberto
      const ab = r.em_aberto;
      let mostrar = 'vencidos';
      const seletor = h('label', { class: 'filtro vg-mostrar' }, h('span', {}, 'Mostrar na lista '),
        h('select', { onchange: e => { mostrar = e.target.value; trocar(); } },
          h('option', { value: 'vencidos' }, 'Vencidos e do dia'), h('option', { value: 'todos' }, 'Todos, inclusive a vencer')));
      const lista2 = h('div');
      const colsAb = [colTarefa, colProc, colOrigem, colPrazo, { titulo: 'Situação', valor: x => tag(x.situacao) }];
      const trocar = () => { lista2.textContent = ''; const l = mostrar === 'todos' ? ab : ab.filter(x => x.situacao !== 'a_vencer');
        lista2.append(resumos(l, [['Vencidos', x => x.situacao === 'vencido'], ['Vencem no dia', x => x.situacao === 'no_dia']].concat(mostrar === 'todos' ? [['A vencer', x => x.situacao === 'a_vencer']] : [])),
                      detalhes(l, colsAb, 'Nenhum prazo em aberto.')); };
      trocar();
      corpo.append(secao('em-aberto', '2. Prazos em aberto', `Prazos fatais sem conclusão ao fim de ${data(r.dia)}, com responsável e data.`,
        [kpi('Em aberto', ab.length), kpi('Vencidos', ab.filter(x => x.situacao === 'vencido').length, 'prazo fatal antes do dia', true),
         kpi('Vencem no dia', ab.filter(x => x.situacao === 'no_dia').length, null, true), kpi('A vencer', ab.filter(x => x.situacao === 'a_vencer').length)],
        [seletor, lista2],
        () => baixarCsv(`prazos_em_aberto_${sufixo}.csv`, [[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'],
          ...ab.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao][0]])])));

      // 3. Prazos fatais do dia seguinte
      const seg = r.pf_seguinte, rotSeg = r.seguinte.de === r.seguinte.ate ? data(r.seguinte.de) : `${data(r.seguinte.de)} a ${data(r.seguinte.ate)}`;
      corpo.append(secao('dia-seguinte', '3. Prazos fatais do dia seguinte', `Todos os prazos fatais de ${rotSeg}` +
        (r.seguinte.de !== r.seguinte.ate ? ' (de sexta, inclui o fim de semana e a segunda-feira).' : '.') + ' Com os responsáveis.',
        [kpi('Prazos fatais', seg.length), kpi('Pendentes', seg.filter(x => x.situacao === 'pendente').length, null, true), kpi('Já concluídos', seg.filter(x => x.situacao === 'concluido').length)],
        [resumos(seg, [['Pendentes', x => x.situacao === 'pendente'], ['Já concluídos', x => x.situacao === 'concluido']]),
         detalhes(seg, [colTarefa, colProc, colOrigem, colPrazo, { titulo: 'Situação', valor: x => tag(x.situacao) }], 'Nenhum prazo fatal no dia seguinte.')],
        () => baixarCsv(`prazos_fatais_dia_seguinte_${sufixo}.csv`, [[...CSV_CAB, 'Prazo fatal', 'Tipo do prazo', 'Situação'],
          ...seg.map(x => [...csvBase(x), data(x.prazo_fatal), x.prazo_origem, SIT[x.situacao][0]])])));

      // 4. Cumprimento dos prazos fatais do dia
      const pd = r.pf_do_dia;
      const semJust = pd.filter(x => x.situacao !== 'cumprido' && !x.justificativa).length;
      const colJust = { titulo: 'Justificativa', larga: true, valor: x => x.situacao === 'cumprido' ? '—' : celulaJust(x) };
      function celulaJust(x) {
        const j = x.justificativa;
        const caixa = h('div', { class: 'vg-just' }, j ? h('span', {}, j.texto, h('span', { class: 'sutil' }, ` (${j.origem}${j.por ? ', ' + j.por : ''}, ${dataHora(j.em)})`))
                                                        : h('strong', { class: 'vg-sem-just' }, 'Sem justificativa'));
        if (pode(ctx, x)) {
          const btn = h('button', { type: 'button', class: 'btn btn-sec btn-peq vg-nao-imprimir' }, j ? 'Nova justificativa' : 'Registrar justificativa');
          btn.addEventListener('click', () => {
            btn.hidden = true;
            const txt = h('textarea', { rows: 3, maxlength: 2000, 'aria-label': 'Justificativa do prazo em aberto', placeholder: 'Por que o prazo ficou em aberto?' });
            const msg = h('span', { class: 'sutil', role: 'status' });
            const salvar = h('button', { type: 'button', class: 'btn btn-peq' }, 'Salvar');
            salvar.addEventListener('click', async () => {
              salvar.disabled = true; msg.textContent = 'Salvando…';
              const { error: e } = await ctx.sb.rpc('prazo_justificar', { p_chave: x.chave, p_prazo: x.prazo_fatal, p_justificativa: txt.value });
              if (e) { salvar.disabled = false; msg.textContent = e.message; return; }
              desenhar();
            });
            caixa.append(h('div', { class: 'vg-just-form vg-nao-imprimir' }, txt, h('div', {}, salvar, ' ',
              h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => { caixa.querySelector('.vg-just-form').remove(); btn.hidden = false; } }, 'Cancelar'), ' ', msg)));
            txt.focus();
          });
          caixa.append(' ', btn);
        }
        return caixa;
      }
      const abertos4 = pd.filter(x => x.situacao !== 'cumprido');
      corpo.append(secao('cumprimento', '4. Cumprimento dos prazos fatais do dia', `Prazos fatais de ${data(r.dia)}: cumpridos, cumpridos com atraso e em aberto. ` +
        'Os não cumpridos aparecem destacados, com a justificativa e o responsável. A justificativa pode ser registrada pela controladoria, pela diretoria, pelo líder da equipe ou pelo próprio responsável (fica no histórico, sem apagar).',
        [kpi('Prazos fatais do dia', pd.length), kpi('Cumpridos', pd.filter(x => x.situacao === 'cumprido').length),
         kpi('Cumpridos com atraso', pd.filter(x => x.situacao === 'cumprido_atraso').length, null, true),
         kpi('Em aberto', pd.filter(x => x.situacao === 'em_aberto').length, null, true), kpi('Sem justificativa', semJust, 'em aberto ou com atraso', semJust > 0)],
        [resumos(pd, [['Cumpridos', x => x.situacao === 'cumprido'], ['Com atraso', x => x.situacao === 'cumprido_atraso'], ['Em aberto', x => x.situacao === 'em_aberto'],
                      ['Sem justificativa', x => x.situacao !== 'cumprido' && !x.justificativa]]),
         abertos4.length ? h('div', { class: 'vg-nao-cumpridos' }, h('h4', {}, `Não cumpridos no dia (${num(abertos4.length)})`),
           agrupar(abertos4).map(([e, cols]) => h('section', { class: 'vg-equipe' }, h('h4', {}, e),
             cols.map(([c, l]) => h('div', { class: 'vg-colab' }, h('h5', {}, c),
               tabela([colTarefa, colProc, colOrigem, { titulo: 'Situação', valor: x => tag(x.situacao) },
                       { titulo: 'Concluída em', valor: x => x.concluida_em ? dataHora(x.concluida_em) : '—' }, colJust], l, { compacta: true, classeLinha: () => 'vg-linha-alerta' }))))))
           : (pd.length ? aviso('ok', 'Todos os prazos fatais do dia foram cumpridos.') : null),
         detalhes(pd, [colTarefa, colProc, colOrigem, { titulo: 'Situação', valor: x => tag(x.situacao) },
                       { titulo: 'Concluída em', valor: x => x.concluida_em ? dataHora(x.concluida_em) : '—' }], 'Nenhum prazo fatal neste dia.')],
        () => baixarCsv(`cumprimento_prazos_fatais_${sufixo}.csv`, [[...CSV_CAB, 'Prazo fatal', 'Situação', 'Concluída em', 'Justificativa', 'Origem da justificativa', 'Justificado por', 'Justificado em'],
          ...pd.map(x => [...csvBase(x), data(x.prazo_fatal), SIT[x.situacao][0], x.concluida_em ? dataHora(x.concluida_em) : '',
            x.justificativa ? x.justificativa.texto : (x.situacao === 'cumprido' ? '' : 'Sem justificativa'), x.justificativa ? x.justificativa.origem : '',
            x.justificativa ? x.justificativa.por || '' : '', x.justificativa ? dataHora(x.justificativa.em) : ''])])));
      corpo.append(h('p', { class: 'sutil nota-rodape' }, (sis === 'advbox'
        ? 'Prazo fatal = a anotação "PF:" das Observações da tarefa no ADVBOX ou, sem ela, o prazo fatal da tarefa. Responsável = o primeiro da tarefa no ADVBOX. '
        : 'Prazo fatal = o prazo fatal do Atlas (PF Judicial). Responsável = o principal da tarefa no Atlas. ') + 'Quantidade de tarefas não mede a qualidade do trabalho.'));
    }
    desenhar();
  }

  window.VisaoGeral = { abrir };
})();
