/* Extensão no Atlas Gestor (mundo isolado) — 11/11/2026.
 * Recebe da ponte (atlas_ponte.js) as gravações de tarefa e as janelas abertas, consulta a
 * controladoria (Supabase, pelo background) e:
 *  - mostra na janela da tarefa o painel "Iniciar tratativa";
 *  - decide cada gravação: conclusão sem início (trava 1), realocação e prazo fatal (travas 2 e 3),
 *    pedindo a justificativa quando a regra permite; líderes passam, com registro;
 *  - registra tudo como evento (mesmas funções e estados do ADVBOX; o ID é o uuid do Atlas).
 * 0.7.0 (17/11/2026): conclusão (e baixa) pede justificativa; mudar a tarefa para "em andamento" registra o início.
 * 0.8.0 (28/11/2026, migração 0069): decisões do workflow no Atlas — perguntas na janela da tarefa, obrigatórias na
 *   conclusão (quando quem conclui pode decidir), e aviso de decisões pendentes para o advogado e o líder.
 * 0.8.1 (28/11/2026, migração 0070): a justificativa da conclusão também vai para o Atlas como comentário (pelo
 *   servidor); se o responsável já justificou num comentário da tarefa no Atlas, a extensão aceita e não pede de novo. */
(function () {
  'use strict';
  const A = globalThis.OCAtlas;
  const enviarBg = msg => new Promise(res => {
    try { chrome.runtime.sendMessage(msg, r => res(chrome.runtime.lastError ? { ok: false, erro: chrome.runtime.lastError.message } : r)); }
    catch (e) { res({ ok: false, erro: e.message }); }
  });
  const paraPagina = m => window.postMessage(Object.assign({ __oc: 'atlas-ext' }, m), window.location.origin);
  const statusCache = new Map();   // atlas_id -> { dados, quando }
  const aguardando = new Map();    // id da decisão -> [{ atlas_id, av, justificativa }]
  let aberta = null;               // { tarefa, usuario }

  async function status(atlasId, snap, forcar) {
    const c = statusCache.get(atlasId);
    if (!forcar && c && Date.now() - c.quando < 60000) return c.dados;
    const r = await enviarBg({ tipo: 'status', advbox_id: atlasId, snapshot: Object.assign({ origem: 'atlas' }, snap || {}) });
    const dados = r && r.ok ? r.dados : null;
    if (dados) statusCache.set(atlasId, { dados, quando: Date.now() });
    return dados;
  }
  function registrar(atlasId, av, justificativa, snap) {
    return enviarBg({ tipo: 'evento', evento: {
      p_id_cliente: crypto.randomUUID(), p_tipo: av.tipo, p_advbox_id: atlasId, p_snapshot: Object.assign({ origem: 'atlas' }, snap || {}),
      p_estado_trava: av.estado, p_justificativa: justificativa || null,
      p_evidencia: Object.assign({ motivo: av.motivo, modo: av.modo || null, sistema: 'atlas' }, av.extra || {}),
      p_horario_cliente: new Date().toISOString() } });
  }

  function registrarInicio(atlasId, snap, evidencia) {
    return enviarBg({ tipo: 'evento', evento: { p_id_cliente: crypto.randomUUID(), p_tipo: 'inicio_tratativa', p_advbox_id: atlasId,
      p_snapshot: Object.assign({ origem: 'atlas' }, snap || {}), p_estado_trava: null, p_justificativa: null,
      p_evidencia: evidencia, p_horario_cliente: new Date().toISOString() } });
  }

  // ------------------------------------------------------------ diálogos
  function avisar(titulo, texto) {
    const d = document.createElement('div'); d.className = 'oc-aviso'; d.setAttribute('role', 'alert');
    const b = document.createElement('b'); b.textContent = titulo; d.append(b, document.createTextNode(' ' + texto));
    document.body.append(d); setTimeout(() => d.remove(), 9000);
  }
  // Pede a justificativa; resolve com o texto ou null (cancelado). Tudo com textContent (sem HTML do usuário).
  function pedirJustificativa(motivos, minimo, textos) {
    textos = textos || {};
    return new Promise(res => {
      const dlg = document.createElement('dialog'); dlg.className = 'oc-dialogo';
      const h = document.createElement('h2'); h.textContent = textos.titulo || 'Controladoria: justificativa obrigatória';
      const ul = document.createElement('ul'); motivos.forEach(m => { const li = document.createElement('li'); li.textContent = m; ul.append(li); });
      const lab = document.createElement('label'); lab.textContent = `Justificativa (mínimo ${minimo} caracteres)`;
      const ta = document.createElement('textarea'); ta.rows = 3; lab.append(ta);
      const err = document.createElement('p'); err.className = 'oc-erro';
      const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'oc-btn'; ok.textContent = textos.ok || 'Salvar com justificativa';
      const cancelar = document.createElement('button'); cancelar.type = 'button'; cancelar.className = 'oc-btn oc-btn-sec'; cancelar.textContent = textos.cancelar || 'Cancelar alteração';
      const acoes = document.createElement('div'); acoes.className = 'oc-acoes'; acoes.append(cancelar, ok);
      dlg.append(h, ul, lab, err, acoes); document.body.append(dlg);
      const fim = v => { dlg.close(); dlg.remove(); res(v); };
      ok.onclick = () => { const t = ta.value.replace(/\s+/g, ' ').trim(); if (t.length < minimo) { err.textContent = `Escreva ao menos ${minimo} caracteres.`; return; } fim(t); };
      cancelar.onclick = () => fim(null);
      dlg.addEventListener('cancel', e => { e.preventDefault(); fim(null); });
      dlg.showModal(); ta.focus();
    });
  }
  function informarBloqueio(motivos) {
    return new Promise(res => {
      const dlg = document.createElement('dialog'); dlg.className = 'oc-dialogo';
      const h = document.createElement('h2'); h.textContent = 'Alteração bloqueada pela controladoria';
      const ul = document.createElement('ul'); motivos.forEach(m => { const li = document.createElement('li'); li.textContent = m; ul.append(li); });
      const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'oc-btn'; ok.textContent = 'Entendi';
      const acoes = document.createElement('div'); acoes.className = 'oc-acoes'; acoes.append(ok);
      dlg.append(h, ul, acoes); document.body.append(dlg);
      const fim = () => { dlg.close(); dlg.remove(); res(); };
      ok.onclick = fim; dlg.addEventListener('cancel', e => { e.preventDefault(); fim(); });
      dlg.showModal();
    });
  }

  // 0.8.1: comentário do responsável no Atlas que vale como justificativa (o servidor lê pela API; null se não houver)
  async function justificativaPorComentario(atlasId) {
    const t = aberta && aberta.tarefa && aberta.tarefa.id === atlasId ? aberta.tarefa : null;
    const autores = [...new Set([...(t ? (t.responsaveis || []).map(r => r.id) : []), aberta && aberta.usuario ? aberta.usuario.id : null]
      .filter(x => A.UUID.test(String(x || ''))).map(x => String(x).toLowerCase()))];
    if (!autores.length) return null;
    const r = await enviarBg({ tipo: 'justificativa_comentario', atlas_id: atlasId, autores });
    return r && r.ok && r.dados && r.dados.texto ? r.dados : null;
  }

  // ------------------------------------------------------------ 0.8.0: decisões do workflow (0069)
  // formulário das perguntas (sim/não ou várias opções); ler() devolve as respostas ou null se faltar alguma
  function formPerguntas(perguntas, prefixo) {
    const caixa = el('div', { className: 'oc-perguntas' }); const leitores = [];
    perguntas.forEach((p, n) => {
      const fs = el('fieldset', {}, el('legend', { textContent: p.pergunta + (p.quem === 'lider' ? ' (decisão do líder)' : '') }));
      const nome = `${prefixo}-${n}-${p.chave}`;
      if (p.tipo === 'multipla') {
        const cbs = (p.opcoes || []).map(o => el('input', { type: 'checkbox', name: nome, value: o.valor }));
        cbs.forEach((cb, i) => fs.append(el('label', {}, cb, ' ' + (p.opcoes[i].rotulo || p.opcoes[i].valor))));
        leitores.push(() => { const v = cbs.filter(c => c.checked).map(c => c.value); return v.length ? [p.chave, v] : null; });
      } else {
        const sim = el('input', { type: 'radio', name: nome, value: 'sim' }), nao = el('input', { type: 'radio', name: nome, value: 'nao' });
        fs.append(el('label', {}, sim, ' Sim'), el('label', {}, nao, ' Não'));
        leitores.push(() => sim.checked ? [p.chave, true] : nao.checked ? [p.chave, false] : null);
      }
      caixa.append(fs);
    });
    return { caixa, ler: () => { const r = {}; for (const f of leitores) { const x = f(); if (!x) return null; r[x[0]] = x[1]; } return r; } };
  }
  async function enviarDecisoes(instancia, respostas, nota) {
    const r = await enviarBg({ tipo: 'wf_decidir', instancia_id: instancia, respostas, nota });
    if (!r || !r.ok) throw new Error((r && r.erro) || 'Erro desconhecido.');
  }
  // na conclusão: as perguntas desta etapa são obrigatórias; resolve true (registradas) ou false (cancelado)
  function pedirDecisoes(dados) {
    return new Promise(res => {
      const dlg = el('dialog', { className: 'oc-dialogo' });
      const f = formPerguntas(dados.perguntas, 'conc');
      const err = el('p', { className: 'oc-erro', 'aria-live': 'polite' });
      const ok = el('button', { type: 'button', className: 'oc-btn', textContent: 'Registrar e concluir' });
      const cancelar = el('button', { type: 'button', className: 'oc-btn oc-btn-sec', textContent: 'Cancelar conclusão' });
      dlg.append(el('h2', { textContent: 'Controladoria: decisões do fluxo' }),
        el('p', { textContent: `${dados.fluxo || 'Fluxo'} — ${dados.cnj || ''}. Responda antes de concluir: as próximas tarefas dependem destas respostas.` }),
        f.caixa, err, el('div', { className: 'oc-acoes' }, cancelar, ok));
      document.body.append(dlg);
      const fim = v => { dlg.close(); dlg.remove(); res(v); };
      ok.onclick = async () => {
        const r = f.ler(); if (!r) { err.textContent = 'Responda todas as perguntas.'; return; }
        ok.disabled = true; ok.textContent = 'Registrando…';
        try { await enviarDecisoes(dados.instancia_id, r, 'Registrada no Atlas, na conclusão da tarefa (extensão)'); fim(true); }
        catch (e) { err.textContent = 'Não foi possível registrar: ' + e.message; ok.disabled = false; ok.textContent = 'Registrar e concluir'; }
      };
      cancelar.onclick = () => fim(false);
      dlg.addEventListener('cancel', e => { e.preventDefault(); fim(false); });
      dlg.showModal();
    });
  }
  // bloco na janela da tarefa: responder já, sem esperar a conclusão
  async function blocoDecisoes(p, t) {
    const r = await enviarBg({ tipo: 'wf_decisoes', atlas_id: t.id });
    if (!r || !r.ok || !r.dados || !r.dados.encontrada || r.dados.sem_acesso || !p.isConnected) return;
    if (!aberta || aberta.tarefa.id !== t.id) return;
    const x = r.dados; let b = p.querySelector('.oc-wf'); if (b) b.remove();
    if (!x.perguntas || !x.perguntas.length) return;
    const f = formPerguntas(x.perguntas, 'jan');
    const err = el('p', { className: 'oc-erro', 'aria-live': 'polite' });
    const bt = el('button', { type: 'button', className: 'oc-btn', textContent: 'Registrar decisão' });
    bt.onclick = async () => {
      const resp = f.ler(); if (!resp) { err.textContent = 'Responda todas as perguntas.'; return; }
      bt.disabled = true; bt.textContent = 'Registrando…';
      try { await enviarDecisoes(x.instancia_id, resp, 'Registrada no Atlas, na janela da tarefa (extensão)');
        avisar('Controladoria:', 'decisão registrada. As próximas tarefas saem no próximo ciclo (até 10 minutos).'); blocoDecisoes(p, t).catch(() => {}); }
      catch (e) { err.textContent = 'Não foi possível registrar: ' + e.message; bt.disabled = false; bt.textContent = 'Registrar decisão'; }
    };
    b = el('div', { className: 'oc-wf' }, el('b', { textContent: `Decisões do fluxo (${x.fluxo || 'workflow'}):` }), f.caixa,
      el('div', { className: 'oc-acoes-linha' }, bt), err);
    p.append(b);
  }
  // aviso de decisões pendentes (advogado que concluiu sem responder; líder da equipe)
  let pendAviso = null;
  async function verPendencias() {
    const r = await enviarBg({ tipo: 'wf_pendencias' });
    const lista = r && r.ok && Array.isArray(r.dados) ? r.dados : [];
    if (pendAviso) { pendAviso.remove(); pendAviso = null; }
    if (!lista.length) return;
    pendAviso = el('button', { type: 'button', className: 'oc-wf-aviso', textContent: `Controladoria: ${lista.length} decisão(ões) do workflow pendente(s)` });
    pendAviso.onclick = () => abrirPendencias(lista);
    document.body.append(pendAviso);
  }
  function abrirPendencias(lista) {
    const dlg = el('dialog', { className: 'oc-dialogo oc-dialogo-largo' });
    const fechar = el('button', { type: 'button', className: 'oc-btn oc-btn-sec', textContent: 'Fechar' });
    dlg.append(el('h2', { textContent: 'Controladoria: decisões pendentes do workflow' }));
    lista.forEach((it, n) => {
      const f = formPerguntas(it.perguntas || [], 'pend' + n);
      const err = el('p', { className: 'oc-erro', 'aria-live': 'polite' });
      const bt = el('button', { type: 'button', className: 'oc-btn', textContent: 'Registrar' });
      const motivo = it.motivo === 'concluida_sem_resposta'
        ? `"${it.etapa_titulo || 'etapa'}" foi concluída${it.concluida_em ? ' em ' + new Date(it.concluida_em).toLocaleString('pt-BR') : ''} sem a decisão. As próximas etapas estão paradas.`
        : 'Aguardando a decisão do líder da equipe.';
      const bloco = el('section', { className: 'oc-pend-item' },
        el('p', {}, el('b', { textContent: `${it.fluxo || 'Fluxo'} — ${it.cnj || ''}` }), document.createTextNode(` · ${it.cliente || ''}${it.advogado ? ' · advogado(a): ' + it.advogado : ''}`)),
        el('p', { className: 'oc-sutil', textContent: motivo }), f.caixa, el('div', { className: 'oc-acoes-linha' }, bt), err);
      bt.onclick = async () => {
        const resp = f.ler(); if (!resp) { err.textContent = 'Responda todas as perguntas.'; return; }
        bt.disabled = true; bt.textContent = 'Registrando…';
        try { await enviarDecisoes(it.instancia_id, resp, 'Registrada no Atlas pelo aviso de pendências (extensão)');
          bloco.replaceChildren(el('p', { textContent: `Registrada: ${it.fluxo || 'fluxo'} — ${it.cnj || ''}.` })); verPendencias().catch(() => {}); }
        catch (e) { err.textContent = 'Não foi possível registrar: ' + e.message; bt.disabled = false; bt.textContent = 'Registrar'; }
      };
      dlg.append(bloco);
    });
    dlg.append(el('div', { className: 'oc-acoes' }, fechar)); document.body.append(dlg);
    const fim = () => { dlg.close(); dlg.remove(); };
    fechar.onclick = fim; dlg.addEventListener('cancel', e => { e.preventDefault(); fim(); });
    dlg.showModal();
  }

  // ------------------------------------------------------------ decisão de cada gravação
  async function decidir(pedido) {
    // 0.8.0: concluir (ou dar baixa) na tarefa de uma etapa com decisões pendentes exige responder antes
    for (const op of pedido.ops.filter(o => o.conclusao)) {
      const w = await enviarBg({ tipo: 'wf_decisoes', atlas_id: op.atlas_id });
      if (w && w.ok && w.dados && w.dados.exige_na_conclusao && (w.dados.perguntas || []).length) {
        if (!(await pedirDecisoes(w.dados))) {
          paraPagina({ canal: 'decisao', id: pedido.id, permitir: false, mensagem: 'Controladoria: conclusão cancelada — responda às decisões do fluxo antes de concluir.' });
          return;
        }
      }
    }
    const resultado = [];
    for (const op of pedido.ops) {
      const snap = aberta && aberta.tarefa && aberta.tarefa.id === op.atlas_id ? { titulo: aberta.tarefa.titulo } : {};
      let st = await status(op.atlas_id, snap, !!op.conclusao);
      if (st && op.conclusao) {   // 0039: checklist e anexos da modalidade
        const ex = await enviarBg({ tipo: 'execucao', advbox_id: op.atlas_id });
        if (ex && ex.ok && ex.dados && ex.dados.encontrada && !ex.dados.sem_acesso) st = Object.assign({}, st, { execucao: ex.dados });
      }
      resultado.push({ op, st, snap, avs: A.avaliarOperacao(op, st, '') });
    }
    let justificativa = null;
    const bloq = resultado.flatMap(r => r.avs.filter(a => a.decisao === 'bloquear'));
    // 0.8.1: só falta a justificativa da conclusão e o responsável já justificou num comentário do Atlas -> aceita
    if (bloq.length && resultado.length === 1 && bloq.every(a => a.precisa_justificativa && a.extra && a.extra.justificativa_conclusao)) {
      const c = await justificativaPorComentario(resultado[0].op.atlas_id);
      if (c) {
        justificativa = c.texto;
        resultado[0].avs = A.avaliarOperacao(resultado[0].op, resultado[0].st, justificativa).map(av => Object.assign(av, {
          extra: Object.assign({}, av.extra || {}, { justificativa_origem: 'comentario_atlas', comment_id: c.comment_id, comentado_em: c.em, autor_comentario: c.autor }) }));
        avisar('Controladoria:', `justificativa aceita: comentário de ${c.autor || 'responsável'} na tarefa (${new Date(c.em).toLocaleString('pt-BR')}).`);
      }
    }
    if (justificativa === null && bloq.length && bloq.every(a => a.precisa_justificativa)) {
      const minimo = (resultado.find(r => r.st) || {}).st?.justificativa_minima || 15;
      // 0.7.0: só a conclusão pede justificativa -> textos próprios
      const soConclusao = bloq.every(a => a.extra && a.extra.justificativa_conclusao);
      justificativa = await pedirJustificativa([...new Set(bloq.map(a => a.motivo))], minimo, soConclusao
        ? { titulo: 'Controladoria: justificativa da conclusão', ok: 'Concluir com justificativa', cancelar: 'Cancelar conclusão' } : null);
      if (justificativa) for (const r of resultado) r.avs = A.avaliarOperacao(r.op, r.st, justificativa);
    }
    const aindaBloq = resultado.flatMap(r => r.avs.filter(a => a.decisao === 'bloquear'));
    if (aindaBloq.length) {
      for (const r of resultado) for (const av of r.avs) if (av.decisao === 'bloquear') registrar(r.op.atlas_id, av, justificativa, r.snap);
      if (!(bloq.every(a => a.precisa_justificativa) && justificativa === null)) await informarBloqueio([...new Set(aindaBloq.map(a => a.motivo))]);
      paraPagina({ canal: 'decisao', id: pedido.id, permitir: false,
        mensagem: 'Controladoria: ' + (justificativa === null && bloq.every(a => a.precisa_justificativa) ? 'alteração cancelada (sem justificativa).' : aindaBloq[0].motivo) });
      return;
    }
    // 0.7.0: "em andamento" no Atlas = início da tratativa (registrado depois que o Atlas confirmar a gravação)
    const inicios = resultado.filter(r => r.op.em_andamento && r.st && !r.st.inicio_tratativa_em)
      .map(r => ({ atlas_id: r.op.atlas_id, inicio: true, snap: r.snap }));
    aguardando.set(pedido.id, resultado.flatMap(r => r.avs.map(av => ({ atlas_id: r.op.atlas_id, av, justificativa, snap: r.snap }))).concat(inicios));
    paraPagina({ canal: 'decisao', id: pedido.id, permitir: true });
  }
  // o evento só vale depois que o Atlas confirmou a gravação
  function aoResultado(m) {
    const lista = aguardando.get(m.id); if (!lista) return; aguardando.delete(m.id);
    if (!m.ok) return;
    for (const x of lista) {
      if (x.inicio) registrarInicio(x.atlas_id, x.snap, { acao: 'status_em_andamento_atlas', sistema: 'atlas' });
      else registrar(x.atlas_id, x.av, x.justificativa, x.snap);
      statusCache.delete(x.atlas_id);
    }
    if (lista.some(x => x.inicio)) avisar('Controladoria:', 'tarefa em andamento: início da tratativa registrado.');
    const viol = lista.filter(x => x.av && x.av.estado === 'violacao_detectada');
    if (viol.length) avisar('Controladoria:', viol[0].av.motivo);
  }

  // ------------------------------------------------------------ painel na janela da tarefa
  function janelaDom() {
    return [...document.querySelectorAll('[role="dialog"]')].find(d => [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Concluir'));
  }
  function painel() {
    const d = janelaDom(); if (!d) return null;
    let p = d.querySelector('.oc-painel');
    if (!p) {
      p = document.createElement('div'); p.className = 'oc-painel'; p.setAttribute('role', 'status');
      const alvo = [...d.querySelectorAll('button')].find(b => b.textContent.trim() === 'Concluir');
      const barra = alvo && alvo.parentElement;
      (barra && barra.parentElement ? barra.parentElement : d).insertBefore(p, barra && barra.parentElement ? barra : null);
      p.addEventListener('click', e => e.stopPropagation());
    }
    return p;
  }
  async function aoAbrir(m) {
    aberta = { tarefa: m.tarefa, usuario: m.usuario };
    const p = painel(); if (!p) return;
    p.textContent = 'Controladoria: consultando…';
    const snap = { titulo: m.tarefa.titulo, vencimento: m.tarefa.vencimento, prazo_fatal: m.tarefa.prazo_fatal, status_atlas: m.tarefa.status,
                   usuario_atlas: m.usuario ? m.usuario.nome : null };
    const st = await status(m.tarefa.id, snap, true);
    if (!aberta || aberta.tarefa.id !== m.tarefa.id) return;
    desenhar(p, m.tarefa, st, snap);
  }
  function desenhar(p, t, st, snap) {
    desenharTratativa(p, t, st, snap);
    if (st) blocoD4(p, t).then(() => blocoExecucao(p, t)).then(() => blocoDecisoes(p, t)).catch(() => {});
  }
  // 0039: execução da modalidade — orientações, links, checklist e anexos (peça e parecer de autoavaliação)
  const TIPOS_ANEXO = { peca: 'Peça', parecer_autoavaliacao: 'Parecer de autoavaliação', outro: 'Outro' };
  const el = (tag, props, ...filhos) => { const e = Object.assign(document.createElement(tag), props || {}); filhos.flat().forEach(f => f !== null && f !== undefined && e.append(f)); return e; };
  function linkExterno(url, texto) { if (!/^https:\/\//.test(url || '')) return null; return el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: texto }); }
  async function blocoExecucao(p, t, aberto) {
    const r = await enviarBg({ tipo: 'execucao', advbox_id: t.id });
    if (!r || !r.ok || !r.dados || !r.dados.encontrada || r.dados.sem_acesso || !p.isConnected) return;
    if (!aberta || aberta.tarefa.id !== t.id) return;
    const x = r.dados; const m = x.modalidade;
    let b = p.querySelector('.oc-exec'); if (b) b.remove();
    if (!m) return;
    const pend = x.pendencias || [];
    b = el('details', { className: 'oc-exec' + (x.exigido && pend.length ? ' oc-exec-pendente' : ''), open: !!aberto });
    b.append(el('summary', { textContent: `Execução — ${m.nome}${m.ativa ? '' : ' (modelo inativo)'}: ` +
      (!x.exigido ? 'sem exigência' : pend.length ? `${pend.length} pendência(s) para concluir` : 'pronta para concluir') }));
    if (m.orientacoes) b.append(el('p', { textContent: 'Orientações: ' + m.orientacoes }));
    const links = [linkExterno(m.link_treinamento, 'Material de treinamento'), linkExterno(m.link_notebooklm, 'Conferência técnica no NotebookLM')].filter(Boolean);
    if (links.length) b.append(el('p', {}, links.flatMap((l, i) => i ? [' · ', l] : [l])));
    const ul = el('ul', { className: 'oc-checklist' });
    for (const it of x.checklist || []) {
      const cb = el('input', { type: 'checkbox', checked: !!it.marcado, disabled: !x.pode_editar });
      cb.onchange = async () => {
        cb.disabled = true;
        const s = await enviarBg({ tipo: 'execucao_marcar', advbox_id: t.id, item: it.id, marcado: cb.checked });
        if (!s || !s.ok) { avisar('Não foi possível marcar o item.', (s && s.erro) || 'Erro desconhecido.'); cb.checked = !cb.checked; cb.disabled = false; return; }
        blocoExecucao(p, t, true).catch(() => {});
      };
      ul.append(el('li', {}, el('label', {}, cb, ' ' + it.texto)));
    }
    b.append(ul);
    const anexos = x.anexos || [];
    b.append(el('p', { textContent: 'Anexos: ' + (anexos.length ? anexos.map(a => `${TIPOS_ANEXO[a.tipo] || a.tipo}: ${a.nome}`).join('; ') : 'nenhum') }));
    if (x.pode_editar) {
      const tipo = el('select', {}, Object.entries(TIPOS_ANEXO).map(([k, v]) => el('option', { value: k, textContent: v })));
      const arq = el('input', { type: 'file', accept: '.pdf,.doc,.docx,.odt,.txt,.rtf' });
      const bt = el('button', { type: 'button', className: 'oc-btn', textContent: 'Anexar' });
      bt.onclick = async () => {
        const f = arq.files && arq.files[0];
        if (!f) { avisar('Controladoria:', 'Escolha o arquivo.'); return; }
        if (f.size > (x.anexo_tamanho_maximo_mb || 20) * 1048576) { avisar('Controladoria:', `Arquivo maior que ${x.anexo_tamanho_maximo_mb || 20} MB.`); return; }
        bt.disabled = true; bt.textContent = 'Enviando…';
        const u8 = new Uint8Array(await f.arrayBuffer()); let bin = '';
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        const s = await enviarBg({ tipo: 'anexo', advbox_id: t.id, tarefa_id: x.tarefa_id, tipo_anexo: tipo.value, nome: f.name, mime: f.type, tamanho: f.size, base64: btoa(bin) });
        if (!s || !s.ok) { avisar('Não foi possível anexar.', (s && s.erro) || 'Erro desconhecido.'); bt.disabled = false; bt.textContent = 'Anexar'; return; }
        blocoExecucao(p, t, true).catch(() => {});
      };
      b.append(el('div', { className: 'oc-acoes-linha' }, tipo, arq, bt));
    }
    if (x.exigido && pend.length) b.append(el('p', { className: 'oc-erro', textContent: 'Para concluir: ' + pend.join('; ') }));
    p.append(b);
  }
  // 0037: D-4 (data de entrega do advogado) e exceção "entrega após o D-4", marcada por líder ou controladoria
  const dataBr = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : null;
  async function blocoD4(p, t) {
    const r = await enviarBg({ tipo: 'excecao_d4', advbox_id: t.id });
    if (!r || !r.ok || !r.dados || !r.dados.encontrada || !p.isConnected) return;
    if (!aberta || aberta.tarefa.id !== t.id) return;
    const x = r.dados;
    if (!x.ativa && !x.d4) return;                  // sem PF Judicial e sem exceção: nada a mostrar
    let b = p.querySelector('.oc-d4'); if (b) b.remove();
    b = document.createElement('div'); b.className = 'oc-d4'; p.append(b);
    if (x.ativa) {
      const tag = document.createElement('span'); tag.className = 'oc-tag'; tag.textContent = 'entrega após o D-4 autorizada';
      b.append(tag, document.createTextNode(` ${x.d4 ? 'D-4: ' + dataBr(x.d4) + '. ' : ''}Por ${x.por || '—'}${x.em ? ' em ' + new Date(x.em).toLocaleString('pt-BR') : ''}: ${x.justificativa || ''}`));
    } else {
      b.append(document.createTextNode(`D-4 (entrega): ${dataBr(x.d4)}${x.pf_judicial ? ' · PF Judicial: ' + dataBr(x.pf_judicial) : ''}. `));
    }
    if (!x.pode_definir || (!x.ativa && t.status === 'done')) return;
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'oc-btn oc-btn-sec';
    btn.textContent = x.ativa ? 'Retirar exceção' : 'Autorizar entrega após o D-4';
    btn.onclick = async () => {
      const just = await pedirJustificativa([x.ativa
          ? 'A tarefa volta a seguir o D-4 normalmente.'
          : 'Exceção: a tarefa poderá ser entregue depois do D-4 e sai dos alertas de D-4. O PF Judicial continua valendo.'],
        x.justificativa_minima || 15,
        { titulo: x.ativa ? 'Controladoria: retirar a exceção de D-4' : 'Controladoria: autorizar entrega após o D-4',
          ok: x.ativa ? 'Retirar exceção' : 'Autorizar', cancelar: 'Cancelar' });
      if (just === null) return;
      btn.disabled = true; btn.textContent = 'Registrando…';
      const s = await enviarBg({ tipo: 'excecao_d4', advbox_id: t.id, ativa: !x.ativa, justificativa: just });
      if (!s || !s.ok) { avisar('Não foi possível registrar a exceção.', (s && s.erro) || 'Erro desconhecido.'); }
      blocoD4(p, t).catch(() => {});
    };
    b.append(btn);
  }
  function desenharTratativa(p, t, st, snap) {
    p.textContent = '';
    const tit = document.createElement('b'); tit.textContent = 'Controladoria: '; p.append(tit);
    if (!st) { p.append(document.createTextNode('sem conexão ou sem login na extensão — esta tarefa não está sendo monitorada.')); return; }
    if (st.papel === 'lider') { const s = document.createElement('span'); s.className = 'oc-tag'; s.textContent = 'líder: alterações liberadas (registradas)'; p.append(s, document.createTextNode(' ')); }
    if (st.inicio_tratativa_em) {
      p.append(document.createTextNode(`tratativa iniciada em ${new Date(st.inicio_tratativa_em).toLocaleString('pt-BR')}${st.inicio_por ? ' por ' + st.inicio_por : ''}.`));
      return;
    }
    if (t.status === 'done') { p.append(document.createTextNode('tarefa concluída sem início da tratativa registrado.')); return; }
    p.append(document.createTextNode('tratativa não iniciada. '));
    const b = document.createElement('button'); b.type = 'button'; b.className = 'oc-btn'; b.textContent = 'Iniciar tratativa';
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Registrando…';
      const r = await registrarInicio(t.id, snap, { acao: 'botao_iniciar_tratativa', sistema: 'atlas' });
      if (r && r.ok) { statusCache.delete(t.id); const novo = await status(t.id, snap, true); desenhar(p, t, novo, snap); }
      else { b.disabled = false; b.textContent = 'Iniciar tratativa';
        avisar('Não foi possível registrar o início.', r && r.enfileirado ? 'Sem conexão: ficou na fila e será reenviado; o início só vale após a confirmação.' : (r && r.erro) || 'Erro desconhecido.'); }
    };
    p.append(b);
  }

  window.addEventListener('message', ev => {
    if (ev.source !== window || !ev.data || ev.data.__oc !== 'atlas-pagina') return;
    const m = ev.data;
    if (m.canal === 'ola') paraPagina({ canal: 'pronto' });
    if (m.canal === 'decidir' && Array.isArray(m.ops)) decidir(m).catch(e => paraPagina({ canal: 'decisao', id: m.id, permitir: true, erro: String(e) }));
    if (m.canal === 'resultado') aoResultado(m);
    if (m.canal === 'tarefa_aberta' && m.tarefa && A.UUID.test(m.tarefa.id || '')) aoAbrir(m);
    if (m.canal === 'tarefa_fechada') aberta = null;
  });
  paraPagina({ canal: 'pronto' });
  // 0.8.0: aviso de decisões pendentes ao abrir o Atlas e a cada 10 minutos
  setTimeout(() => verPendencias().catch(() => {}), 1500);
  setInterval(() => verPendencias().catch(() => {}), 600000);
})();
