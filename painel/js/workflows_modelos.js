/* Modelos de workflow — editor (28/11/2026, migração 0071).
 * Lista os fluxos cadastrados e permite à controladoria (admin) ajustar cada um: dados gerais, etapas (incluir,
 * remover, reordenar, responsável, prazo, dependências, condições, checklist) e as decisões que abrem as etapas.
 * A diretoria vê, mas não altera. Toda gravação exige motivo e gera uma versão (dá para carregar uma versão antiga
 * no editor e salvar de novo). As validações finais são do banco (admin_wf_modelo_salvar); aqui só se ajuda a montar.
 * Fluxos já abertos: etapa nova não entra neles; etapa removida continua neles; prazo, dependência e condição de uma
 * etapa existente passam a valer para as etapas ainda não liberadas. */
(function () {
  'use strict';
  const { h, num, dataHora, aviso } = UI;
  const msgErro = e => (e && (e.message || e.erro)) || String(e);
  const PAPEL = { advogado: 'Advogado', assistente: 'Assistente da equipe', controladoria: 'Controladoria', lider: 'Líder da equipe' };
  const QUEM = { advogado: 'Advogado', controladoria: 'Controladoria', lider: 'Líder da equipe' };
  const TIPO = { mestre: 'Entrada (intimação)', especializado: 'Recurso / peça', transversal: 'Rotina (usada dentro de outros)' };
  const GRUPOS = [['mestre', 'Fluxos de entrada'], ['especializado', 'Recursos e peças'], ['transversal', 'Rotinas']];
  const VIA_PAI = 'via_fluxo_pai';
  const copia = o => JSON.parse(JSON.stringify(o));
  const slug = (s, max) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\{[^}]*\}/g, ' ').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, max || 30).replace(/_+$/, '');

  async function rpc(ctx, fn, args) {
    const { data: d, error } = await ctx.sb.rpc(fn, args || {});
    if (error) throw new Error(error.message);
    return d;
  }
  const campo = (rot, el, dica) => h('label', { class: 'wfm-campo' }, h('span', {}, rot), el, dica ? h('small', { class: 'sutil' }, dica) : null);

  // ---------------------------------------------------------------- condição: texto <-> termos
  const termos = c => String(c || '').split('&').map(t => t.trim()).filter(Boolean);
  function termoLegivel(t, decisoes) {
    if (t === VIA_PAI) return 'aberto por outro fluxo';
    if (t === '!' + VIA_PAI) return 'aberto diretamente (não por outro fluxo)';
    if (t.includes('∋')) {
      const [k, v] = t.split('∋'); const d = decisoes.find(x => x.chave === k);
      const op = d && (d.opcoes || []).find(o => o.valor === v);
      return `"${d ? d.pergunta : k}" inclui ${op ? op.rotulo : v}`;
    }
    const neg = t.startsWith('!'); const k = t.replace(/^!/, ''); const d = decisoes.find(x => x.chave === k);
    return `"${d ? d.pergunta : k}" = ${neg ? 'Não' : 'Sim'}`;
  }
  const condLegivel = (c, decisoes) => termos(c).length ? termos(c).map(t => termoLegivel(t, decisoes)).join(' E ') : 'sempre';

  // ---------------------------------------------------------------- lista
  async function abrir(raiz, ctx) {
    const admin = ctx.perfil.papel === 'admin';
    raiz.append(h('h1', {}, 'Modelos de workflow'),
      h('p', { class: 'subtitulo' }, 'Etapas, responsáveis, prazos e decisões de cada fluxo'),
      h('p', { class: 'sutil' }, 'Aqui se ajustam os fluxos usados na triagem das intimações: incluir ou retirar etapas, mudar a ordem, o responsável, o prazo, ',
        'as dependências e as perguntas que o advogado responde. Cada gravação exige motivo e fica guardada como versão. ',
        admin ? '' : 'Seu perfil pode consultar, mas só a controladoria altera.'));
    const corpo = h('div');
    raiz.append(corpo);
    lista(corpo, ctx, admin);
  }

  async function lista(corpo, ctx, admin) {
    corpo.textContent = '';
    corpo.append(h('p', { class: 'sutil' }, 'Carregando…'));
    let itens;
    try { itens = await rpc(ctx, 'wf_modelos_listar'); } catch (e) { corpo.textContent = ''; corpo.append(aviso('erro', msgErro(e))); return; }
    corpo.textContent = '';
    if (admin) corpo.append(formNovo(ctx, itens, cod => editor(corpo, ctx, admin, cod)));
    for (const [tipo, titulo] of GRUPOS) {
      const doGrupo = itens.filter(i => i.tipo === tipo);
      if (!doGrupo.length) continue;
      corpo.append(h('section', { class: 'cartao' }, h('h2', {}, titulo, ' ', h('span', { class: 'sutil' }, `(${doGrupo.length})`)),
        UI.tabela([
          { titulo: 'Workflow', larga: true, valor: i => h('div', {}, h('strong', {}, i.nome), h('div', { class: 'sutil' }, i.codigo)) },
          { titulo: 'Situação', valor: i => h('span', { class: 'tag ' + (i.ativo ? 'tag-ok' : 'tag-neutra') }, i.ativo ? 'Ativo' : 'Inativo') },
          { titulo: 'Etapas', num: true, valor: i => num(i.etapas) },
          { titulo: 'Decisões', num: true, valor: i => num(i.decisoes) },
          { titulo: 'Fluxos ativos', num: true, valor: i => num(i.fluxos_ativos) },
          { titulo: 'Usado dentro de', valor: i => (i.usado_em || []).length ? i.usado_em.join(', ') : '—' },
          { titulo: 'Última alteração', valor: i => i.alterado_em ? `${dataHora(i.alterado_em)} (v${i.versao})` : 'original' },
          { titulo: '', valor: i => h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => editor(corpo, ctx, admin, i.codigo) }, admin ? 'Editar' : 'Ver') }
        ], doGrupo, { compacta: true })));
    }
  }

  function formNovo(ctx, itens, aoCriar) {
    const cod = h('input', { type: 'text', placeholder: 'EX.: IMPUGNACAO_CALCULOS', maxlength: 40, 'aria-label': 'Código' });
    const nome = h('input', { type: 'text', placeholder: 'Nome do workflow', maxlength: 120, 'aria-label': 'Nome' });
    const tipo = h('select', { 'aria-label': 'Tipo' }, Object.entries(TIPO).map(([v, t]) => h('option', { value: v, selected: v === 'especializado' }, t)));
    const base = h('select', { 'aria-label': 'Copiar de' }, h('option', { value: '' }, 'Em branco (uma etapa de análise)'),
      itens.map(i => h('option', { value: i.codigo }, `Cópia de: ${i.nome}`)));
    const mot = h('input', { type: 'text', placeholder: 'Motivo (mín. 10 caracteres)', 'aria-label': 'Motivo' });
    const msg = h('div', { 'aria-live': 'polite' });
    nome.addEventListener('input', () => { if (!cod.dataset.mexido) cod.value = slug(nome.value, 40).toUpperCase(); });
    cod.addEventListener('input', () => { cod.dataset.mexido = '1'; cod.value = cod.value.toUpperCase(); });
    base.addEventListener('change', () => { const b = itens.find(i => i.codigo === base.value); if (b) tipo.value = b.tipo; });
    const bt = h('button', { type: 'button', class: 'btn', onclick: async () => {
      bt.disabled = true; msg.textContent = '';
      try {
        const r = await rpc(ctx, 'admin_wf_modelo_criar', { p_codigo: cod.value, p_nome: nome.value, p_tipo: tipo.value, p_copiar_de: base.value || null, p_motivo: mot.value });
        aoCriar(r.codigo);
      } catch (e) { msg.append(aviso('erro', msgErro(e))); bt.disabled = false; }
    } }, 'Criar');
    return h('details', { class: 'cartao' }, h('summary', {}, 'Novo workflow'),
      h('p', { class: 'sutil' }, 'O novo workflow começa INATIVO: revise as etapas e marque "Ativo" para ele aparecer na triagem. Copiar um fluxo parecido costuma ser o caminho mais rápido.'),
      h('div', { class: 'wfm-grade' }, campo('Nome', nome), campo('Código (fixo depois de criado)', cod), campo('Tipo', tipo), campo('Ponto de partida', base), campo('Motivo', mot)),
      h('div', { class: 'acoes' }, bt), msg);
  }

  // ---------------------------------------------------------------- editor
  async function editor(corpo, ctx, admin, codigo) {
    corpo.textContent = '';
    corpo.append(h('p', { class: 'sutil' }, 'Carregando…'));
    let base;
    try { base = await rpc(ctx, 'wf_modelo_obter', { p_codigo: codigo }); } catch (e) { corpo.textContent = ''; corpo.append(aviso('erro', msgErro(e))); return; }
    const doc = { modelo: copia(base.modelo), etapas: copia(base.etapas), decisoes: copia(base.decisoes) };
    const existentes = new Set(base.etapas.map(e => e.codigo).concat((base.etapas_inativas || []).map(e => e.codigo)));
    const decExistentes = new Set(base.decisoes.map(d => d.chave));
    const rotinas = (base.modelos || []).filter(m => m.ativo);
    let sujo = false, abertas = new Set(), carregadaVersao = null;
    const ro = !admin;
    const marcar = () => { sujo = true; estado.textContent = 'Alterações não salvas'; estado.className = 'tag tag-alerta'; };
    const estado = h('span', { class: 'tag tag-neutra' }, 'Sem alterações');

    function desenhar() {
      corpo.textContent = '';
      const voltar = h('button', { type: 'button', class: 'btn btn-sec', onclick: () => {
        if (sujo && voltar.dataset.confirmar !== '1') { voltar.dataset.confirmar = '1'; voltar.textContent = 'Descartar alterações e voltar'; return; }
        lista(corpo, ctx, admin);
      } }, '← Voltar à lista');
      corpo.append(h('div', { class: 'acoes wfm-topo' }, voltar, estado),
        h('h2', {}, doc.modelo.nome, ' ', h('span', { class: 'sutil' }, `· ${doc.modelo.codigo} · ${TIPO[doc.modelo.tipo] || doc.modelo.tipo}`)));
      if (carregadaVersao) corpo.append(aviso('alerta', `Versão ${carregadaVersao} carregada no editor. Confira e salve (com motivo) para restaurá-la; ou volte à lista para descartar.`));
      const notas = [];
      if (base.fluxos_ativos) notas.push(`${num(base.fluxos_ativos)} fluxo(s) ativo(s) usam este modelo. Etapa nova não entra neles; etapa removida continua neles; prazo, dependências e condição de etapas existentes passam a valer para as etapas ainda não liberadas desses fluxos.`);
      if ((base.usado_em || []).length) notas.push(`Este workflow é rotina dentro de: ${base.usado_em.join(', ')}.`);
      if (notas.length) corpo.append(aviso('info', notas.join(' ')));
      corpo.append(cartaoGerais(), cartaoEtapas(), cartaoDecisoes());
      if (!ro) corpo.append(cartaoSalvar());
      corpo.append(cartaoVersoes());
    }

    // -------- dados gerais
    function cartaoGerais() {
      const m = doc.modelo;
      const inp = (k, attrs) => { const el = h('input', Object.assign({ type: 'text', value: m[k] ?? '', disabled: ro }, attrs || {}));
        el.addEventListener('input', () => { m[k] = el.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value; marcar(); }); return el; };
      const desc = h('textarea', { rows: 2, disabled: ro }, m.descricao || '');
      desc.addEventListener('input', () => { m.descricao = desc.value; marcar(); });
      const ativo = h('input', { type: 'checkbox', checked: !!m.ativo, disabled: ro });
      ativo.addEventListener('change', () => { m.ativo = ativo.checked; marcar(); });
      return h('section', { class: 'cartao' }, h('h3', {}, 'Dados gerais'),
        h('div', { class: 'wfm-grade' },
          campo('Nome', inp('nome', { maxlength: 120 })),
          campo('Prazo legal (dias úteis)', inp('prazo_legal_dias', { type: 'number', min: 1, max: 60, class: 'campo-curto' }), 'Base do PF sugerido. Vazio = sem prazo legal próprio.'),
          campo('Nome da peça', inp('nome_peca', { maxlength: 80 }), 'Entra no lugar de {peca} nos títulos.'),
          h('label', { class: 'wfm-check' }, ativo, h('span', {}, 'Ativo (aparece na triagem / pode ser usado como rotina)'))),
        campo('Descrição', desc));
    }

    // -------- etapas
    function cartaoEtapas() {
      const lista = h('ol', { class: 'wfm-etapas' });
      doc.etapas.forEach((e, i) => lista.append(itemEtapa(e, i)));
      const sec = h('section', { class: 'cartao' }, h('h3', {}, `Etapas (${doc.etapas.length})`),
        h('p', { class: 'sutil' }, 'Cada etapa vira uma tarefa no Atlas quando é liberada: depois das etapas de que depende e se a condição for atendida. ',
          'No título, {cnj} vira o número do processo, {peca} o nome da peça, {providencia} a providência da triagem.'), lista);
      if (!ro) sec.append(h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'btn btn-sec', onclick: () => incluirEtapa(doc.etapas.length) }, '+ Incluir etapa no final')));
      return sec;
    }

    function incluirEtapa(pos) {
      let n = doc.etapas.length + 1, cod = 'etapa_' + n;
      while (doc.etapas.some(e => e.codigo === cod) || existentes.has(cod)) cod = 'etapa_' + (++n);
      const anterior = doc.etapas[pos - 1];
      const nova = { codigo: cod, titulo: '', papel: 'advogado', sub_fluxo: null, depende_de: anterior ? [anterior.codigo] : [], condicao: anterior ? anterior.condicao : null,
        prazo_dias: 1, teto_antes_pf: null, leva_pf: false, checklist: [], orientacao: null, exige_evidencia: null, _nova: true };
      doc.etapas.splice(pos, 0, nova); abertas.add(nova); marcar(); desenhar();
    }

    function itemEtapa(e, i) {
      const resumo = () => [e.sub_fluxo ? `Rotina: ${(rotinas.find(r => r.codigo === e.sub_fluxo) || {}).nome || e.sub_fluxo}` : PAPEL[e.papel] || '—',
        e.sub_fluxo ? null : `${e.prazo_dias || 0} dia(s)`, termos(e.condicao).length ? 'condicional' : null].filter(Boolean).join(' · ');
      const tituloSum = h('strong', {}, e.titulo || '(sem título)');
      const resumoSum = h('span', { class: 'sutil' }, resumo());
      const atualizarSum = () => { tituloSum.textContent = e.titulo || '(sem título)'; resumoSum.textContent = resumo(); };
      const det = h('details', { class: 'wfm-etapa', open: abertas.has(e) },
        h('summary', {}, h('span', { class: 'wfm-num' }, String(i + 1)), tituloSum, ' ', resumoSum, e._nova ? h('span', { class: 'tag tag-alerta' }, 'nova') : null));
      det.addEventListener('toggle', () => { if (det.open) abertas.add(e); else abertas.delete(e); });

      const set = (k, v) => { e[k] = v; marcar(); atualizarSum(); };
      const titulo = h('input', { type: 'text', value: e.titulo || '', maxlength: 300, disabled: ro, placeholder: 'Ex.: ELABORAR {peca} – {cnj}' });
      titulo.addEventListener('input', () => {
        set('titulo', titulo.value);
        if (e._nova && !e._codMexido) { const c = slug(titulo.value) || e.codigo; if (!doc.etapas.some(x => x !== e && x.codigo === c) && !existentes.has(c)) { renomear(e, c); codigo.value = e.codigo; } }
      });
      const codigo = h('input', { type: 'text', value: e.codigo, maxlength: 40, disabled: ro || !e._nova, class: 'wfm-cod' });
      codigo.addEventListener('change', () => { e._codMexido = true; const c = slug(codigo.value, 40);
        if (!c || doc.etapas.some(x => x !== e && x.codigo === c) || existentes.has(c)) { codigo.value = e.codigo; return; } renomear(e, c); codigo.value = c; marcar(); });

      const ehRotina = !!e.sub_fluxo;
      const tipoSel = h('select', { disabled: ro }, h('option', { value: 'tarefa', selected: !ehRotina }, 'Tarefa para um responsável'),
        h('option', { value: 'rotina', selected: ehRotina }, 'Rotina (abre outro workflow)'));
      tipoSel.addEventListener('change', () => {
        if (tipoSel.value === 'rotina') { e.papel = null; e.sub_fluxo = (rotinas.find(r => r.tipo === 'transversal') || rotinas[0] || {}).codigo || null; }
        else { e.sub_fluxo = null; e.papel = 'advogado'; }
        marcar(); desenhar();
      });
      const papel = h('select', { disabled: ro }, Object.entries(PAPEL).map(([v, t]) => h('option', { value: v, selected: e.papel === v }, t)));
      papel.addEventListener('change', () => set('papel', papel.value));
      const rotina = h('select', { disabled: ro }, rotinas.map(r => h('option', { value: r.codigo, selected: e.sub_fluxo === r.codigo }, `${r.nome} (${TIPO[r.tipo] || r.tipo})`)));
      rotina.addEventListener('change', () => set('sub_fluxo', rotina.value));
      const numero = (k, min, max, vazio) => { const el = h('input', { type: 'number', min, max, value: e[k] ?? '', disabled: ro, class: 'campo-curto' });
        el.addEventListener('input', () => set(k, el.value === '' ? (vazio ? null : 0) : Number(el.value))); return el; };
      const levaPf = h('input', { type: 'checkbox', checked: !!e.leva_pf, disabled: ro });
      levaPf.addEventListener('change', () => set('leva_pf', levaPf.checked));
      const check = h('textarea', { rows: 3, disabled: ro, placeholder: 'Um item por linha' }, (e.checklist || []).join('\n'));
      check.addEventListener('input', () => set('checklist', check.value.split('\n').map(s => s.trim()).filter(Boolean)));
      const orient = h('textarea', { rows: 2, disabled: ro }, e.orientacao || '');
      orient.addEventListener('input', () => set('orientacao', orient.value));
      const evid = h('input', { type: 'text', value: e.exige_evidencia || '', maxlength: 200, disabled: ro, placeholder: 'Ex.: Comprovante de protocolo' });
      evid.addEventListener('input', () => set('exige_evidencia', evid.value));

      const corpoEt = h('div', { class: 'wfm-etapa-corpo' },
        h('div', { class: 'wfm-grade' }, campo('Tipo de etapa', tipoSel),
          ehRotina ? campo('Rotina', rotina, 'O workflow escolhido abre como "filho" e esta etapa conclui quando ele terminar.')
                   : campo('Responsável', papel),
          campo('Código', codigo, e._nova ? 'Gerado do título; fixo depois de salvo.' : 'Fixo (liga a etapa às tarefas já criadas).')),
        ehRotina ? campo('Título (opcional)', titulo) : campo('Título da tarefa no Atlas', titulo),
        ehRotina ? null : h('div', { class: 'wfm-grade' },
          campo('Prazo (dias úteis após liberar)', numero('prazo_dias', 0, 60)),
          campo('Limite antes do PF (dias)', numero('teto_antes_pf', 0, 30, true), 'O prazo nunca passa de PF − N. Vazio = sem limite.'),
          h('label', { class: 'wfm-check' }, levaPf, h('span', {}, 'Depende do PF confirmado (peça, protocolo)'))),
        blocoDepende(e, i), blocoCondicao(e, atualizarSum),
        ehRotina ? null : campo('Checklist da tarefa', check),
        ehRotina ? null : h('div', { class: 'wfm-grade' }, campo('Orientação ao responsável', orient), campo('Evidência exigida na conclusão', evid)));
      if (!ro) corpoEt.append(h('div', { class: 'acoes wfm-acoes-etapa' },
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', disabled: i === 0, onclick: () => mover(i, -1) }, '↑ Subir'),
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', disabled: i === doc.etapas.length - 1, onclick: () => mover(i, 1) }, '↓ Descer'),
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => incluirEtapa(i + 1) }, '+ Incluir etapa abaixo'),
        botaoRemover(e, i)));
      det.append(corpoEt);
      return h('li', {}, det);
    }

    function renomear(e, novo) {
      const velho = e.codigo; if (velho === novo) return;
      doc.etapas.forEach(x => { x.depende_de = (x.depende_de || []).map(d => d === velho ? novo : d); });
      doc.decisoes.forEach(d => { if (d.apos === velho) d.apos = novo; });
      e.codigo = novo;
    }
    function mover(i, dir) { const [x] = doc.etapas.splice(i, 1); doc.etapas.splice(i + dir, 0, x); marcar(); desenhar(); }

    function botaoRemover(e, i) {
      const msg = h('span', { class: 'erro', 'aria-live': 'polite' });
      const bt = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => {
        if (doc.etapas.length === 1) { msg.textContent = 'O workflow precisa de pelo menos uma etapa.'; return; }
        if (bt.dataset.confirmar !== '1') {
          const dependentes = doc.etapas.filter(x => (x.depende_de || []).includes(e.codigo)).map(x => x.titulo || x.codigo);
          bt.dataset.confirmar = '1'; bt.textContent = 'Confirmar remoção';
          msg.textContent = dependentes.length ? `Depois dela vêm: ${dependentes.join('; ')}. Essas etapas passam a depender do que ela dependia.` : '';
          return;
        }
        const herda = e.depende_de || [];
        doc.etapas.forEach(x => { if ((x.depende_de || []).includes(e.codigo)) x.depende_de = [...new Set(x.depende_de.filter(d => d !== e.codigo).concat(herda))].filter(d => d !== x.codigo); });
        doc.decisoes.forEach(d => { if (d.apos === e.codigo) d.apos = herda[0] || null; });
        doc.etapas.splice(i, 1); abertas.delete(e); marcar(); desenhar();
      } }, 'Remover etapa');
      return h('span', {}, bt, ' ', msg);
    }

    function blocoDepende(e) {
      const outras = doc.etapas.filter(x => x !== e);
      if (!outras.length) return null;
      return h('fieldset', { class: 'wfm-fieldset' }, h('legend', {}, 'Só começa depois de concluir'),
        h('div', { class: 'wfm-opcoes' }, outras.map(x => {
          const cb = h('input', { type: 'checkbox', checked: (e.depende_de || []).includes(x.codigo), disabled: ro });
          cb.addEventListener('change', () => { e.depende_de = cb.checked ? [...new Set((e.depende_de || []).concat(x.codigo))] : (e.depende_de || []).filter(d => d !== x.codigo); marcar(); });
          return h('label', { class: 'wfm-check' }, cb, h('span', {}, x.titulo || x.codigo));
        })),
        h('small', { class: 'sutil' }, 'Nenhuma marcada = começa assim que o fluxo abre.'));
    }

    function blocoCondicao(e, aoMudar) {
      const caixa = h('fieldset', { class: 'wfm-fieldset' }, h('legend', {}, 'Condição para existir'));
      const legivel = h('p', { class: 'sutil' });
      function render() {
        caixa.querySelectorAll('.wfm-termo, .wfm-cond-acoes, p').forEach(n => n.remove());
        const ts = termos(e.condicao);
        legivel.textContent = ts.length ? 'Só existe quando: ' + condLegivel(e.condicao, doc.decisoes) + '. Caso contrário, fica dispensada.' : 'Sem condição: a etapa sempre acontece.';
        caixa.append(legivel);
        ts.forEach((t, idx) => caixa.append(linhaTermo(t, idx)));
        if (!ro) caixa.append(h('div', { class: 'wfm-cond-acoes' }, h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => {
          const usadas = new Set(ts.map(t => t.replace(/^!/, '').split('∋')[0]));
          const d = doc.decisoes.find(x => !usadas.has(x.chave));
          const novo = d ? (d.tipo === 'multipla' ? `${d.chave}∋${(d.opcoes || [])[0]?.valor || ''}` : d.chave) : (usadas.has(VIA_PAI) ? null : '!' + VIA_PAI);
          if (!novo) { legivel.textContent += ' (Todas as decisões já estão na condição.)'; return; }
          salvar(ts.concat(novo));
        } }, '+ Acrescentar condição (E)')));
      }
      const salvar = ts => { ts = [...new Set(ts)]; e.condicao = ts.length ? ts.join('&') : null; marcar(); aoMudar(); render(); };
      function linhaTermo(t, idx) {
        const ts = termos(e.condicao);
        const multi = t.includes('∋'); const chave = multi ? t.split('∋')[0] : t.replace(/^!/, '');
        const selD = h('select', { disabled: ro, 'aria-label': 'Decisão' },
          doc.decisoes.map(d => h('option', { value: d.chave, selected: d.chave === chave }, d.pergunta || d.chave)),
          h('option', { value: VIA_PAI, selected: chave === VIA_PAI }, 'Como o fluxo foi aberto'),
          !doc.decisoes.some(d => d.chave === chave) && chave !== VIA_PAI ? h('option', { value: chave, selected: true }, `(decisão inexistente: ${chave})`) : null);
        const d = doc.decisoes.find(x => x.chave === chave);
        let selV;
        if (chave === VIA_PAI) selV = h('select', { disabled: ro, 'aria-label': 'Valor' }, h('option', { value: '!' + VIA_PAI, selected: t.startsWith('!') }, 'diretamente (triagem)'),
          h('option', { value: VIA_PAI, selected: !t.startsWith('!') }, 'por outro fluxo (como rotina)'));
        else if (d && d.tipo === 'multipla') selV = h('select', { disabled: ro, 'aria-label': 'Valor' }, (d.opcoes || []).map(o => h('option', { value: `${chave}∋${o.valor}`, selected: t === `${chave}∋${o.valor}` }, 'inclui ' + o.rotulo)));
        else selV = h('select', { disabled: ro, 'aria-label': 'Valor' }, h('option', { value: chave, selected: !t.startsWith('!') }, 'Sim'), h('option', { value: '!' + chave, selected: t.startsWith('!') }, 'Não'));
        selD.addEventListener('change', () => { const nd = doc.decisoes.find(x => x.chave === selD.value);
          ts[idx] = selD.value === VIA_PAI ? '!' + VIA_PAI : nd && nd.tipo === 'multipla' ? `${nd.chave}∋${(nd.opcoes || [])[0]?.valor || ''}` : selD.value; salvar(ts); });
        selV.addEventListener('change', () => { ts[idx] = selV.value; salvar(ts); });
        return h('div', { class: 'form-linha wfm-termo' }, idx ? h('strong', {}, 'E') : h('span', {}, 'Quando'), selD, selV,
          ro ? null : h('button', { type: 'button', class: 'btn btn-sec btn-peq', 'aria-label': 'Remover condição', onclick: () => { ts.splice(idx, 1); salvar(ts); } }, 'Remover'));
      }
      render();
      return caixa;
    }

    // -------- decisões
    function cartaoDecisoes() {
      const sec = h('section', { class: 'cartao' }, h('h3', {}, `Decisões (${doc.decisoes.length})`),
        h('p', { class: 'sutil' }, 'Perguntas que o advogado (ou o líder, ou a controladoria) responde no Atlas, pela extensão. As respostas ligam ou dispensam as etapas que usam a decisão na condição.'));
      if (!doc.decisoes.length) sec.append(h('p', { class: 'sutil' }, 'Nenhuma decisão: todas as etapas sem condição acontecem sempre.'));
      doc.decisoes.forEach((d, i) => sec.append(itemDecisao(d, i)));
      if (!ro) sec.append(h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'btn btn-sec', onclick: () => {
        let n = doc.decisoes.length + 1, k = 'decisao_' + n; while (doc.decisoes.some(x => x.chave === k)) k = 'decisao_' + (++n);
        doc.decisoes.push({ chave: k, pergunta: '', quem: 'advogado', apos: doc.etapas[0]?.codigo || null, tipo: 'booleana', opcoes: null, _nova: true });
        marcar(); desenhar();
      } }, '+ Incluir decisão')));
      return sec;
    }

    function itemDecisao(d, i) {
      const usos = () => doc.etapas.filter(e => termos(e.condicao).some(t => t.replace(/^!/, '').split('∋')[0] === d.chave));
      const perg = h('input', { type: 'text', value: d.pergunta || '', maxlength: 300, disabled: ro, placeholder: 'Ex.: Vai interpor o recurso?' });
      const cod = h('input', { type: 'text', value: d.chave, maxlength: 40, disabled: ro || !d._nova, class: 'wfm-cod' });
      perg.addEventListener('input', () => { d.pergunta = perg.value; marcar();
        if (d._nova && !d._codMexido) { const c = slug(perg.value); if (c && !doc.decisoes.some(x => x !== d && x.chave === c) && c !== VIA_PAI) { trocarChave(d, c); cod.value = c; } } });
      cod.addEventListener('change', () => { d._codMexido = true; const c = slug(cod.value, 40);
        if (!c || c === VIA_PAI || doc.decisoes.some(x => x !== d && x.chave === c)) { cod.value = d.chave; return; } trocarChave(d, c); cod.value = c; marcar(); });
      const quem = h('select', { disabled: ro }, Object.entries(QUEM).map(([v, t]) => h('option', { value: v, selected: d.quem === v }, t)));
      quem.addEventListener('change', () => { d.quem = quem.value; marcar(); });
      const apos = h('select', { disabled: ro }, h('option', { value: '' }, '— só quando uma etapa depender dela —'),
        doc.etapas.map(e => h('option', { value: e.codigo, selected: d.apos === e.codigo }, e.titulo || e.codigo)));
      apos.addEventListener('change', () => { d.apos = apos.value || null; marcar(); });
      const tipo = h('select', { disabled: ro }, h('option', { value: 'booleana', selected: d.tipo !== 'multipla' }, 'Sim / Não'),
        h('option', { value: 'multipla', selected: d.tipo === 'multipla' }, 'Múltipla escolha'));
      tipo.addEventListener('change', () => {
        if (usos().length) { tipo.value = d.tipo; msg.textContent = 'Decisão usada em condições: ajuste as condições antes de mudar o tipo.'; return; }
        d.tipo = tipo.value; d.opcoes = d.tipo === 'multipla' ? (d.opcoes || []) : null; marcar(); desenhar();
      });
      const ops = h('textarea', { rows: 3, disabled: ro, placeholder: 'Uma por linha: CODIGO = Texto (ex.: APELACAO = Apelação)' },
        (d.opcoes || []).map(o => `${o.valor} = ${o.rotulo}`).join('\n'));
      ops.addEventListener('change', () => {
        d.opcoes = ops.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [v, ...r] = l.split('=');
          const valor = v.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_]+/g, '_').toUpperCase();
          return { valor, rotulo: (r.join('=').trim() || v.trim()) }; });
        marcar();
      });
      const msg = h('span', { class: 'erro', 'aria-live': 'polite' });
      const rem = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => {
        const u = usos();
        if (u.length) { msg.textContent = `Usada na condição de: ${u.map(e => e.titulo || e.codigo).join('; ')}. Retire das condições antes de remover.`; return; }
        if (rem.dataset.confirmar !== '1') { rem.dataset.confirmar = '1'; rem.textContent = 'Confirmar remoção'; return; }
        doc.decisoes.splice(i, 1); marcar(); desenhar();
      } }, 'Remover decisão');
      const u = usos();
      return h('div', { class: 'wfm-decisao' },
        h('div', { class: 'wfm-grade' }, campo('Pergunta', perg), campo('Código', cod, d._nova ? 'Gerado da pergunta; fixo depois de salvo.' : (decExistentes.has(d.chave) ? 'Fixo.' : null)),
          campo('Quem responde', quem), campo('Perguntada a partir da etapa', apos, 'O Atlas pede a resposta ao concluir esta tarefa.'), campo('Tipo de resposta', tipo)),
        d.tipo === 'multipla' ? campo('Opções', ops) : null,
        h('p', { class: 'sutil' }, u.length ? 'Liga/dispensa: ' + u.map(e => e.titulo || e.codigo).join('; ') : 'Ainda não é usada em nenhuma condição.'),
        ro ? null : h('div', { class: 'acoes' }, rem, msg));
    }

    function trocarChave(d, novo) {
      const velho = d.chave; if (velho === novo) return;
      doc.etapas.forEach(e => { if (!e.condicao) return;
        e.condicao = termos(e.condicao).map(t => { const neg = t.startsWith('!'); const [k, v] = t.replace(/^!/, '').split('∋');
          return k === velho ? (neg ? '!' : '') + novo + (v !== undefined ? '∋' + v : '') : t; }).join('&'); });
      d.chave = novo;
    }

    // -------- salvar
    function cartaoSalvar() {
      const mot = h('input', { type: 'text', placeholder: 'Motivo da alteração (mín. 10 caracteres)', 'aria-label': 'Motivo', class: 'wfm-motivo',
        value: carregadaVersao ? `Restaurar a versão ${carregadaVersao}` : '' });
      const msg = h('div', { 'aria-live': 'polite' });
      const bt = h('button', { type: 'button', class: 'btn', onclick: async () => {
        msg.textContent = '';
        if (!sujo) { msg.append(aviso('info', 'Nada mudou desde a última gravação.')); return; }
        const probs = conferir();
        if (probs.length) { msg.append(aviso('erro', h('strong', {}, 'Antes de salvar: '), h('ul', { class: 'lista-simples' }, probs.map(p => h('li', {}, p))))); return; }
        bt.disabled = true;
        try {
          const limpo = { modelo: doc.modelo, etapas: doc.etapas.map(({ _nova, _codMexido, ...r }) => r), decisoes: doc.decisoes.map(({ _nova, _codMexido, ...r }) => r) };
          const r = await rpc(ctx, 'admin_wf_modelo_salvar', { p_codigo: codigo, p_dados: limpo, p_motivo: mot.value });
          const partes = [`Versão ${r.versao} salva`, `${r.etapas} etapa(s)`];
          if (r.novas) partes.push(`${r.novas} nova(s)`); if (r.apagadas) partes.push(`${r.apagadas} removida(s)`);
          if (r.inativadas) partes.push(`${r.inativadas} retirada(s) dos fluxos novos (continuam nos já abertos)`);
          await editor(corpo, ctx, admin, codigo);
          corpo.prepend(aviso('ok', partes.join(' · ') + '.'));
        } catch (e) { msg.append(aviso('erro', msgErro(e))); bt.disabled = false; }
      } }, 'Salvar alterações');
      return h('section', { class: 'cartao wfm-salvar' }, h('h3', {}, 'Salvar'),
        h('div', { class: 'form-linha' }, mot, bt), msg);
    }

    function conferir() {
      const p = [];
      if (!String(doc.modelo.nome || '').trim()) p.push('Informe o nome do workflow.');
      doc.etapas.forEach((e, i) => {
        const r = `Etapa ${i + 1}`;
        if (!e.sub_fluxo && String(e.titulo || '').trim().length < 3) p.push(`${r}: escreva o título.`);
        if (e.sub_fluxo === null && !e.papel) p.push(`${r}: escolha o responsável.`);
        termos(e.condicao).forEach(t => { const k = t.replace(/^!/, '').split('∋')[0];
          if (k !== VIA_PAI && !doc.decisoes.some(d => d.chave === k)) p.push(`${r}: a condição usa uma decisão que não existe (${k}).`); });
      });
      doc.decisoes.forEach(d => {
        if (String(d.pergunta || '').trim().length < 5) p.push(`Decisão ${d.chave}: escreva a pergunta.`);
        if (d.tipo === 'multipla' && (d.opcoes || []).length < 2) p.push(`Decisão ${d.chave}: inclua pelo menos 2 opções.`);
      });
      // ciclo de dependências
      const rest = new Set(doc.etapas.map(e => e.codigo)); let mudou = true;
      while (mudou) { mudou = false; for (const e of doc.etapas) if (rest.has(e.codigo) && !(e.depende_de || []).some(d => rest.has(d))) { rest.delete(e.codigo); mudou = true; } }
      if (rest.size) p.push(`As dependências formam um ciclo entre: ${[...rest].map(c => (doc.etapas.find(e => e.codigo === c) || {}).titulo || c).join('; ')}.`);
      return p;
    }

    // -------- versões
    function cartaoVersoes() {
      const vs = base.versoes || [];
      return h('details', { class: 'cartao' }, h('summary', {}, `Histórico de versões (${vs.length})`),
        vs.length ? UI.tabela([
          { titulo: 'Versão', num: true, valor: v => 'v' + v.versao },
          { titulo: 'Quando', valor: v => dataHora(v.criado_em) },
          { titulo: 'Por', valor: v => v.por },
          { titulo: 'Motivo', larga: true, valor: v => v.motivo },
          { titulo: '', valor: v => ro || v.versao === vs[0].versao ? '' : h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: async ev => {
            ev.target.disabled = true;
            try {
              const r = await rpc(ctx, 'wf_modelo_versao', { p_codigo: codigo, p_versao: v.versao });
              doc.modelo = Object.assign(copia(r.modelo), { codigo: doc.modelo.codigo, tipo: doc.modelo.tipo });
              doc.etapas = copia(r.etapas); doc.decisoes = copia(r.decisoes);
              carregadaVersao = v.versao; abertas = new Set(); marcar(); desenhar(); window.scrollTo(0, 0);
            } catch (e) { ev.target.disabled = false; ev.target.after(h('span', { class: 'erro' }, ' ' + msgErro(e))); }
          } }, 'Carregar no editor') }
        ], vs, { compacta: true }) : h('p', { class: 'sutil' }, 'Ainda não foi editado pelo painel. A versão original fica guardada na primeira gravação.'));
    }

    desenhar();
  }

  window.WorkflowsModelos = { abrir };
})();
