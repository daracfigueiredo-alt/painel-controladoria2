/* Menu "Financeiro" (0076, 02/12/2026): honorários contratuais por equipe e por membro, mês a mês e no ano,
 * e a equipe atual de cada cliente (contratos feitos com equipes que não existem mais ou clientes realocados).
 * Só diretoria e administrador (o banco recusa os demais: _fin_exigir_acesso). Projeção contratual, não receita recebida.
 * Todo texto vindo de dados entra por textContent (UI.h). */
(function () {
  'use strict';
  const { h, data, num, tabela, aviso } = UI;
  const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const brl = v => (v === null || v === undefined) ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2 });
  const brl0 = v => (v === null || v === undefined) ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
    const ORIGEM = { contrato: 'pela carteira do contrato', atlas: 'pelo código atual no Atlas', contrato_atlas: 'contrato e Atlas conferem', manual: 'definida manualmente' };
  const anoAtual = () => Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 4));

  async function rpc(ctx, nome, args) {
    const { data: d, error } = await ctx.sb.rpc(nome, args || {});
    if (error) throw new Error(error.message);
    return d;
  }
  function baixarCsv(nome, linhas) {
    const esc = v => { const s = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const txt = '﻿' + linhas.map(l => l.map(esc).join(';')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })), download: nome });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const csvNum = v => v === null || v === undefined ? '' : Number(v).toFixed(2).replace('.', ',');
  const kpi = (rotulo, valor, desc, atencao) => h('div', { class: 'kpi kpi-estatico' + (atencao ? ' kpi-atencao' : '') },
    h('span', { class: 'kpi-rotulo' }, rotulo), h('span', { class: 'kpi-valor' }, valor), desc ? h('span', { class: 'kpi-desc' }, desc) : null);

  // =================================================================== Honorários por equipe e por membro
  async function resumo(raiz, ctx) {
    let ano = anoAtual();
    raiz.append(h('h1', {}, 'Honorários por equipe e por membro'),
      h('p', { class: 'subtitulo' }, 'Projeção contratual (não é receita recebida): entrada, entradas de aditivos e valores extraordinários no mês da formalização; ',
        'mensalidades nos 12 meses seguintes. Cada membro aparece com o valor da equipe a que está vinculado.'));
    const corpo = h('div', {}, h('p', { class: 'sutil' }, 'Carregando…'));
    raiz.append(corpo);

    async function carregar() {
      let r;
      try { r = await rpc(ctx, 'fin_resumo', { p_ano: ano }); }
      catch (e) { corpo.replaceChildren(aviso('erro', 'Não foi possível carregar: ' + e.message)); return; }
      corpo.textContent = '';
      const anos = Array.from(new Set([...(r.anos || []), ano, anoAtual()])).sort();
      const selAno = h('select', { 'aria-label': 'Ano', onchange: e => { ano = Number(e.target.value); corpo.replaceChildren(h('p', { class: 'sutil' }, 'Carregando…')); carregar(); } },
        anos.map(a => h('option', { value: a, selected: a === ano }, String(a))));
      const btCsv = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => exportar(r) }, 'Baixar planilha (CSV)');
      corpo.append(h('form', { class: 'filtros-barra', onsubmit: e => e.preventDefault(), 'aria-label': 'Filtros' },
        h('label', { class: 'filtro' }, h('span', {}, 'Ano'), selAno), btCsv));

      const t = r.total;
      const mensalContratada = r.equipes.reduce((s, e) => s + Number(e.mensalidade_contratada || 0), 0);
      corpo.append(h('section', { class: 'kpis', 'aria-label': 'Resumo' },
        kpi(`Projetado em ${ano}`, brl0(t.total), 'soma dos 12 meses do ano'),
        kpi('Contratado (12 meses)', brl0(t.contratado_12m), 'entrada + aditivos + 12 mensalidades de cada contrato'),
        kpi('Mensalidades contratadas', brl0(mensalContratada), 'soma das mensalidades vigentes'),
        kpi('Clientes', num(t.clientes), null),
        kpi('Equipe a confirmar', num(t.a_confirmar), 'clientes com equipe sugerida, não confirmada', t.a_confirmar > 0),
        kpi('Sem equipe', num(t.sem_equipe), 'valores fora de qualquer equipe', t.sem_equipe > 0),
        kpi('Cálculo pendente', num(t.calculo_pendente), 'sem contrato ou mensalidade', t.calculo_pendente > 0)));
      if (t.a_confirmar > 0 || t.sem_equipe > 0)
        corpo.append(aviso('alerta', `${num(t.a_confirmar)} cliente(s) estão com a equipe sugerida (ainda não confirmada) e ${num(t.sem_equipe)} sem equipe. `,
          'Os valores abaixo já usam a equipe sugerida. Confira em ', h('a', { href: '#/financeiro-clientes' }, 'Financeiro › Equipe de cada cliente'), '.'));

      // ---- por equipe
      const colMes = MESES.map((nome, i) => ({ titulo: nome, num: true, valor: l => brl0(l.mensal[i]) }));
      const linhasEq = r.equipes.filter(e => e.clientes > 0 || e.total > 0 || e.membros > 0);
      const totalEq = { nome: 'Total do escritório', clientes: t.clientes, mensal: t.mensal, total: t.total, contratado_12m: t.contratado_12m, _total: true };
      corpo.append(h('section', { class: 'cartao' }, h('h2', {}, `Por equipe — ${ano}`),
        tabela([
          { titulo: 'Equipe', valor: l => l._total ? h('strong', {}, l.nome) : l.equipe_id ? l.nome : h('span', { class: 'texto-alerta' }, l.nome) },
          { titulo: 'Clientes', num: true, valor: l => num(l.clientes) },
          { titulo: 'Membros', num: true, valor: l => l._total ? '' : num(l.membros) },
          ...colMes,
          { titulo: `Total ${ano}`, num: true, valor: l => h('strong', {}, brl0(l.total)) },
          { titulo: 'Contratado 12 meses', num: true, valor: l => brl0(l.contratado_12m) }
        ], [...linhasEq, totalEq], { compacta: true, classeLinha: l => l._total ? 'linha-total' : null })));

      // ---- por membro
      const porPessoa = new Map();
      for (const x of r.membros) { const p = porPessoa.get(x.colaborador_id) || []; p.push(x); porPessoa.set(x.colaborador_id, p); }
      const linhasM = [];
      for (const [, lista] of porPessoa) {
        linhasM.push(...lista);
        if (lista.length > 1) linhasM.push({ nome: lista[0].nome, equipe: 'Total da pessoa', papel: '', _subtotal: true,
          mensal: MESES.map((_, i) => lista.reduce((s, x) => s + Number(x.mensal[i]), 0)),
          total: lista.reduce((s, x) => s + Number(x.total), 0), contratado_12m: lista.reduce((s, x) => s + Number(x.contratado_12m), 0) });
      }
      corpo.append(h('section', { class: 'cartao' }, h('h2', {}, `Por membro — ${ano}`),
        aviso('info', 'Valores ainda sem divisão entre os membros: cada líder e assistente aparece com o valor total da equipe a que está vinculado. ',
          'A divisão depende dos custos de cada colaborador (informação pendente).'),
        h('p', { class: 'sutil' }, 'Membros = líder(es) e assistente(s) cadastrados na equipe (Configurações administrativas). Quem está em mais de uma equipe tem uma linha de total.'),
        tabela([
          { titulo: 'Membro', valor: l => l._subtotal ? h('strong', {}, l.nome) : l.nome },
          { titulo: 'Equipe', valor: l => l._subtotal ? h('strong', {}, l.equipe) : l.equipe },
          { titulo: 'Papel', valor: l => l.papel },
          ...colMes,
          { titulo: `Total ${ano}`, num: true, valor: l => h('strong', {}, brl0(l.total)) },
          { titulo: 'Contratado 12 meses', num: true, valor: l => brl0(l.contratado_12m) }
        ], linhasM, { compacta: true, vazio: 'Nenhuma equipe com membros cadastrados.', classeLinha: l => l._subtotal ? 'linha-total' : null })));
    }

    function exportar(r) {
      const cab = ['Tipo', 'Nome', 'Equipe', 'Papel', ...MESES.map(x => `${x}/${ano}`), `Total ${ano}`, 'Contratado 12 meses'];
      const linhas = [cab];
      for (const e of r.equipes) linhas.push(['Equipe', e.nome, e.nome, '', ...e.mensal.map(csvNum), csvNum(e.total), csvNum(e.contratado_12m)]);
      for (const x of r.membros) linhas.push(['Membro (valor da equipe, sem divisão)', x.nome, x.equipe, x.papel, ...x.mensal.map(csvNum), csvNum(x.total), csvNum(x.contratado_12m)]);
      linhas.push(['Total', 'Escritório', '', '', ...r.total.mensal.map(csvNum), csvNum(r.total.total), csvNum(r.total.contratado_12m)]);
      baixarCsv(`honorarios_por_equipe_e_membro_${ano}.csv`, linhas);
    }
    await carregar();
  }

  // =================================================================== Equipe de cada cliente
  async function clientes(raiz, ctx) {
    const filtro = { busca: '', situacao: 'atencao', equipe: '' };
    const sel = new Set();
    let dados = null;
    raiz.append(h('h1', {}, 'Equipe de cada cliente'),
      h('p', { class: 'subtitulo' }, 'Os contratos citam a carteira da época. Aqui se define a equipe que hoje faz jus aos valores de cada cliente. ',
        'A sugestão vem do código atual do cliente no Atlas (a letra do código indica a equipe); quando contrato e Atlas conferem, a equipe já vem confirmada.'));
    const corpo = h('div', {}, h('p', { class: 'sutil' }, 'Carregando…'));
    raiz.append(corpo, importacao(ctx, () => carregar()));

    async function carregar() {
      try { dados = await rpc(ctx, 'fin_contratos_listar'); }
      catch (e) { corpo.replaceChildren(aviso('erro', 'Não foi possível carregar: ' + e.message)); return; }
      const ids = new Set(dados.contratos.map(c => c.id));
      for (const id of [...sel]) if (!ids.has(id)) sel.delete(id);
      desenhar();
    }
    const situacoes = {
      atencao: ['Precisam de atenção', c => !c.equipe_confirmada],
      a_confirmar: ['Equipe sugerida, a confirmar', c => c.equipe_id && !c.equipe_confirmada],
      sem_equipe: ['Sem equipe', c => !c.equipe_id],
      extinta: ['Carteira do contrato não existe mais', c => c.carteira_extinta],
      mudou: ['Equipe atual ≠ carteira do contrato', c => (c.equipe || '') !== c.carteira_contrato],
      pendente: ['Cálculo pendente', c => c.total_12m === null],
      todos: ['Todos', () => true]
    };
    const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    function filtrados() {
      const b = norm(filtro.busca);
      return dados.contratos.filter(c => situacoes[filtro.situacao][1](c)
        && (filtro.equipe === '' || (filtro.equipe === 'nenhuma' ? !c.equipe_id : String(c.equipe_id) === filtro.equipe))
        && (!b || norm(c.codigo + ' ' + c.cliente + ' ' + (c.atlas_codigo || '')).includes(b)));
    }

    function desenhar() {
      corpo.textContent = '';
      const cs = dados.contratos;
      const cont = k => cs.filter(situacoes[k][1]).length;
      corpo.append(h('section', { class: 'kpis', 'aria-label': 'Resumo' },
        kpi('Clientes', num(cs.length)), kpi('A confirmar', num(cont('a_confirmar')), null, cont('a_confirmar') > 0),
        kpi('Sem equipe', num(cont('sem_equipe')), null, cont('sem_equipe') > 0), kpi('Carteira extinta no contrato', num(cont('extinta'))),
        kpi('Cálculo pendente', num(cont('pendente')), 'fora dos totais')));
      if (!cs.length) { corpo.append(aviso('info', 'Nenhum contrato carregado ainda. Use "Importar levantamento" abaixo.')); return; }

      const busca = h('input', { type: 'search', value: filtro.busca, placeholder: 'Código, cliente ou código no Atlas', 'aria-label': 'Buscar cliente' });
      busca.addEventListener('input', () => { filtro.busca = busca.value; desenharTabela(); });
      corpo.append(h('form', { class: 'filtros-barra', onsubmit: e => e.preventDefault(), 'aria-label': 'Filtros' },
        h('label', { class: 'filtro filtro-largo' }, h('span', {}, 'Buscar'), busca),
        h('label', { class: 'filtro' }, h('span', {}, 'Situação'), h('select', { onchange: e => { filtro.situacao = e.target.value; desenharTabela(); } },
          Object.entries(situacoes).map(([k, [t]]) => h('option', { value: k, selected: k === filtro.situacao }, `${t} (${cont(k)})`)))),
        h('label', { class: 'filtro' }, h('span', {}, 'Equipe atual'), h('select', { onchange: e => { filtro.equipe = e.target.value; desenharTabela(); } },
          h('option', { value: '' }, 'Todas'), dados.equipes.map(q => h('option', { value: q.id, selected: String(q.id) === filtro.equipe }, q.nome)),
          h('option', { value: 'nenhuma', selected: filtro.equipe === 'nenhuma' }, 'Sem equipe')))));

      // ---- ações em lote
      const qtd = h('strong', {});
      const selEq = h('select', { 'aria-label': 'Nova equipe' }, h('option', { value: '' }, 'Escolha a equipe…'),
        dados.equipes.map(q => h('option', { value: q.id }, q.nome)), h('option', { value: 'nenhuma' }, 'Sem equipe (tirar dos totais das equipes)'));
      const motivo = h('input', { type: 'text', placeholder: 'Motivo (obrigatório)', 'aria-label': 'Motivo da alteração', class: 'filtro-largo' });
      const saida = h('div', { 'aria-live': 'polite' });
      const executar = async (bt, nome, args, texto) => {
        saida.textContent = '';
        if (!sel.size) { saida.append(aviso('alerta', 'Selecione ao menos um cliente na tabela.')); return; }
        bt.disabled = true;
        try { const n = await rpc(ctx, nome, { p_ids: [...sel], p_motivo: motivo.value, ...args }); sel.clear(); await carregar(); corpo.querySelector('[data-saida]').append(aviso('ok', texto(n))); }
        catch (e) { saida.append(aviso('erro', e.message)); bt.disabled = false; }
      };
      const btMover = h('button', { type: 'button', class: 'btn btn-peq', onclick: ev => {
        if (!selEq.value) { saida.replaceChildren(aviso('alerta', 'Escolha a equipe.')); return; }
        const eqId = selEq.value === 'nenhuma' ? null : Number(selEq.value);
        const nomeEq = eqId ? dados.equipes.find(q => q.id === eqId).nome : 'sem equipe';
        executar(ev.currentTarget, 'fin_definir_equipe', { p_equipe_id: eqId }, n => `${num(n)} cliente(s) passaram para ${nomeEq}.`);
      } }, 'Mover selecionados');
      const btConf = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: ev =>
        executar(ev.currentTarget, 'fin_confirmar_equipes', {}, n => `${num(n)} equipe(s) sugerida(s) confirmada(s).`) }, 'Confirmar a equipe sugerida');
      corpo.append(h('section', { class: 'cartao' }, h('h2', {}, 'Alterar a equipe'),
        h('p', { class: 'sutil' }, 'Marque os clientes na tabela, escolha a equipe e informe o motivo. Selecionados: ', qtd, '.'),
        h('div', { class: 'form-linha' }, selEq, motivo, btMover, btConf), saida, h('div', { 'data-saida': '' })));

      const tab = h('div', {});
      corpo.append(h('section', { class: 'cartao' }, tab));
      function desenharTabela() {
        const lista = filtrados();
        qtd.textContent = num(sel.size);
        const todos = h('input', { type: 'checkbox', 'aria-label': 'Selecionar todos os clientes listados',
          checked: lista.length > 0 && lista.every(c => sel.has(c.id)),
          onchange: e => { lista.forEach(c => e.target.checked ? sel.add(c.id) : sel.delete(c.id)); desenharTabela(); } });
        const t = tabela([
          { titulo: '', valor: c => h('input', { type: 'checkbox', checked: sel.has(c.id), 'aria-label': `Selecionar ${c.codigo}`,
              onchange: e => { e.target.checked ? sel.add(c.id) : sel.delete(c.id); qtd.textContent = num(sel.size); todos.checked = lista.every(x => sel.has(x.id)); } }) },
          { titulo: 'Código', valor: c => c.codigo },
          { titulo: 'Cliente', larga: true, valor: c => c.cliente },
          { titulo: 'Carteira no contrato', valor: c => h('span', {}, c.carteira_contrato, c.carteira_extinta ? h('span', { class: 'tag tag-neutra', title: 'Equipe que não existe mais' }, ' extinta') : null) },
          { titulo: 'Código no Atlas', valor: c => c.atlas_codigo || '—' },
          { titulo: 'Equipe atual', valor: c => h('span', { title: ORIGEM[c.equipe_origem] || '' },
              c.equipe ? c.equipe + ' ' : h('span', { class: 'texto-alerta' }, 'Sem equipe '),
              h('span', { class: 'tag ' + (c.equipe_confirmada ? 'tag-ok' : 'tag-alerta') }, c.equipe_confirmada ? 'confirmada' : 'a confirmar')) },
          { titulo: 'Mensalidade', num: true, valor: c => brl(c.mensalidade) },
          { titulo: 'Total 12 meses', num: true, valor: c => c.total_12m === null ? h('span', { class: 'texto-alerta' }, 'pendente') : brl(c.total_12m) },
          { titulo: 'Formalização', valor: c => data(c.data_formalizacao) },
          { titulo: 'Observações', valor: c => {
              const p = c.pendencias || [];
              return p.length ? h('span', { title: p.join('\n') + (c.observacoes ? '\n\n' + c.observacoes : '') }, `${p.length} ressalva(s)`) : (c.observacoes ? h('span', { title: c.observacoes }, 'ver') : '—'); } }
        ], lista, { compacta: true, vazio: 'Nenhum cliente nesta seleção.' });
        const total = lista.reduce((s, c) => s + Number(c.total_12m || 0), 0);
        tab.replaceChildren(h('div', { class: 'form-linha' }, h('label', { class: 'filtro-check' }, todos, ' Selecionar os listados'),
          h('span', { class: 'sutil' }, `${num(lista.length)} cliente(s) · ${brl0(total)} contratados em 12 meses`),
          h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => exportarClientes(lista) }, 'Baixar lista (CSV)')), t);
      }
      desenharTabela();
    }
    function exportarClientes(lista) {
      baixarCsv('equipe_de_cada_cliente.csv', [['Código', 'Cliente', 'Carteira no contrato', 'Código no Atlas', 'Equipe atual', 'Situação da equipe', 'Mensalidade', 'Total 12 meses', 'Formalização'],
        ...lista.map(c => [c.codigo, c.cliente, c.carteira_contrato, c.atlas_codigo || '', c.equipe || 'Sem equipe', c.equipe_confirmada ? 'confirmada' : 'a confirmar',
          csvNum(c.mensalidade), csvNum(c.total_12m), data(c.data_formalizacao)])]);
    }
    await carregar();
  }

  // ---- importação do levantamento (.xlsx com as abas "Q1 Clientes" e, se houver, "Q4 Pendências")
  const COLS = { 'Código': 'codigo', 'Cliente': 'cliente', 'Carteira': 'carteira', 'Entrada contratual': 'entrada', 'Mensalidade vigente': 'mensalidade',
    'Entradas de aditivos': 'entradas_aditivos', 'Mensalidades em 12 meses': 'mensalidades_12m', 'Valores extraordinários': 'extraordinarios',
    'Impacto dos aditivos (12m)': 'impacto_aditivos', 'Aditivo(s)': 'aditivos', 'Base da classificação da carteira': 'base_carteira',
    'Data de formalização/registro': 'data_formalizacao', 'Status do contrato (Chat)': 'status_contrato', 'Fonte dos valores': 'fonte',
    'Documento de origem': 'documento', 'Observações': 'observacoes' };
  const NUMS = ['entrada', 'mensalidade', 'entradas_aditivos', 'mensalidades_12m', 'extraordinarios', 'impacto_aditivos'];
  function converterLevantamento(q1, q4) {
    const faltam = ['Código', 'Cliente', 'Carteira', 'Mensalidades em 12 meses', 'Data de formalização/registro'].filter(c => !q1.cabecalho.includes(c));
    if (faltam.length) throw new Error('A aba "Q1 Clientes" não tem as colunas: ' + faltam.join(', ') + '.');
    const pend = {};
    if (q4) for (const l of q4.linhas) if (l['Código']) (pend[l['Código']] = pend[l['Código']] || new Set()).add(l['Tipo de pendência']);
    const erros = [];
    const linhas = q1.linhas.map((l, i) => {
      if (!String(l['Código'] || '').trim()) return null;
      const o = {};
      for (const [col, k] of Object.entries(COLS)) if (col in l) o[k] = String(l[col]).trim() || null;
      for (const k of NUMS) {
        if (o[k] === null || o[k] === undefined) { o[k] = null; continue; }
        const n = Number(String(o[k]).replace(',', '.'));
        if (!Number.isFinite(n)) erros.push(`Linha ${i + 2} (${o.codigo}): "${o[k]}" não é número.`); else o[k] = n;
      }
      // planilha salva sem recálculo (fórmulas sem valor guardado): 12 × mensalidade, como a fórmula da própria planilha
      if (o.mensalidades_12m === null && o.mensalidade !== null) o.mensalidades_12m = 12 * o.mensalidade;
      if (o.aditivos === '-') o.aditivos = null;
      const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(o.data_formalizacao || '');
      if (d) o.data_formalizacao = `${d[3]}-${d[2]}-${d[1]}`;
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(o.data_formalizacao || '')) erros.push(`Linha ${i + 2} (${o.codigo}): data "${o.data_formalizacao || ''}" inválida (use dd/mm/aaaa).`);
      o.pendencias = pend[o.codigo] ? [...pend[o.codigo]].sort() : [];
      return o;
    }).filter(Boolean);
    if (erros.length) throw new Error(erros.slice(0, 8).join(' ') + (erros.length > 8 ? ` (+${erros.length - 8})` : ''));
    return linhas;
  }
  function importacao(ctx, aoImportar) {
    const arq = h('input', { type: 'file', accept: '.xlsx', 'aria-label': 'Planilha do levantamento (.xlsx)' });
    const motivo = h('input', { type: 'text', placeholder: 'Motivo (obrigatório)', 'aria-label': 'Motivo da importação' });
    const saida = h('div', { 'aria-live': 'polite' });
    const bt = h('button', { type: 'button', class: 'btn btn-sec', onclick: async () => {
      saida.textContent = '';
      const f = arq.files && arq.files[0];
      if (!f) { saida.append(aviso('alerta', 'Escolha o arquivo .xlsx.')); return; }
      bt.disabled = true;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const q1 = OCPlanilha.lerPlanilha(bytes, null, { aba: 'Q1 Clientes' });
        let q4 = null; try { q4 = OCPlanilha.lerPlanilha(bytes, null, { aba: 'Q4 Pendências' }); } catch (e) { /* aba opcional */ }
        const linhas = converterLevantamento(q1, q4);
        const r = await rpc(ctx, 'fin_importar_contratos', { p_linhas: linhas, p_origem: f.name, p_motivo: motivo.value });
        saida.append(aviso('ok', `${num(linhas.length)} cliente(s) lidos: ${num(r.novos)} novo(s), ${num(r.atualizados)} atualizado(s). `,
          'Valores atualizados; a equipe de quem já estava confirmado não mudou.'));
        await aoImportar();
      } catch (e) { saida.append(aviso('erro', e.message)); }
      bt.disabled = false;
    } }, 'Importar levantamento');
    return h('section', { class: 'cartao' }, h('h2', {}, 'Importar levantamento'),
      h('p', { class: 'sutil' }, 'Planilha "Levantamento de Honorários Contratuais por Carteira" (.xlsx), aba "Q1 Clientes" (e "Q4 Pendências", se houver). ',
        'Cada cliente é atualizado pelo código; clientes novos recebem a equipe sugerida. O arquivo é lido no navegador e não fica guardado.'),
      h('div', { class: 'form-linha' }, arq, motivo, bt), saida);
  }

  window.Financeiro = { resumo, clientes, _converterLevantamento: converterLevantamento };
})();
