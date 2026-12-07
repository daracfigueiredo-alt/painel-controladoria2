/* Menu "Documentos do cliente" (0077, 07/12/2026): arquivos que os clientes enviam pelo WhatsApp (ChatGuru),
 * guardados pela Edge Function chatguru-webhook no bucket privado "documentos_clientes".
 * Quem vê: controladoria e diretoria (tudo); líder e advogados da equipe do cliente. A diretoria só acompanha.
 * Vincular a cliente/processo: só a controladoria. O arquivo abre por link assinado de 2 minutos.
 * Todo texto vindo de dados entra por textContent (UI.h). */
(function () {
  'use strict';
  const { h, dataHora, num, tabela, aviso } = UI;
  const BUCKET = 'documentos_clientes';
  const POR_PAGINA = 50;
  const METODO = { nome_chat: 'pelo código no nome do chat', campo_personalizado: 'pelo código num campo do chat',
                   telefone: 'pelo telefone já associado ao cliente', manual: 'vinculado pela controladoria' };
  const AVISO = { ignorado_tipo: 'Tipo descartado (áudio, vídeo…)', ignorado_mime: 'Arquivo de tipo não aceito', grande_demais: 'Arquivo grande demais',
                  sem_arquivo: 'Mídia sem link do arquivo', erro_download: 'Falha ao baixar', erro: 'Erro' };
  const EVENTO = { recebido: 'Recebido pelo ChatGuru', vinculo: 'Vínculo alterado', conferido: 'Conferido', desconferido: 'Conferência desfeita', categoria: 'Categoria' };

  async function rpc(ctx, nome, args) {
    const { data: d, error } = await ctx.sb.rpc(nome, args || {});
    if (error) throw new Error(error.message);
    return d;
  }
  const tamanho = b => b == null ? '—' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1).replace('.', ',')} MB`;
  const tipoCurto = m => /pdf/.test(m) ? 'PDF' : /^image\//.test(m) ? 'Imagem' : /word|opendocument\.text|msword/.test(m) ? 'Word'
    : /sheet|excel|csv/.test(m) ? 'Planilha' : /text\//.test(m) ? 'Texto' : 'Arquivo';
  // nome do cliente sem o código repetido ("D577 - Cicero" com o código D577 → "Cicero")
  const semCodigo = (nome, cod) => cod && nome ? String(nome).replace(new RegExp('^\\s*' + cod + '\\s*-\\s*', 'i'), '') : nome;
  const telefone = c => { const d = String(c || ''); const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d); return m ? `(${m[1]}) ${m[2]}-${m[3]}` : d || '—'; };
  const kpi = (rotulo, valor, desc, atencao, aoClicar) => h(aoClicar ? 'button' : 'div', {
    type: aoClicar ? 'button' : null, onclick: aoClicar || null,
    class: 'kpi' + (aoClicar ? '' : ' kpi-estatico') + (atencao ? ' kpi-atencao' : '') },
    h('span', { class: 'kpi-rotulo' }, rotulo), h('span', { class: 'kpi-valor' }, valor), desc ? h('span', { class: 'kpi-desc' }, desc) : null);

  async function abrirArquivo(ctx, d, baixar) {
    // abre a aba antes do await (o navegador bloqueia janelas abertas depois de uma espera)
    const janela = baixar ? null : window.open('about:blank', '_blank');
    try {
      const { data: s, error } = await ctx.sb.storage.from(BUCKET).createSignedUrl(d.caminho, 120, baixar ? { download: d.nome_arquivo } : undefined);
      if (error) throw new Error(error.message);
      if (janela) { janela.opener = null; janela.location.href = s.signedUrl; return; }
      const a = h('a', { href: s.signedUrl, rel: 'noopener' }); document.body.append(a); a.click(); setTimeout(() => a.remove(), 1000);
    } catch (e) {
      if (janela) janela.close();
      alertar('Não foi possível abrir o arquivo: ' + e.message);
    }
  }
  let saidaGlobal = null;
  const alertar = msg => { if (saidaGlobal) saidaGlobal.replaceChildren(aviso('erro', msg)); };

  async function abrir(raiz, ctx) {
    const papel = ctx.perfil.papel;
    const leTudo = papel === 'admin' || papel === 'diretoria';
    const soLeitura = papel === 'diretoria';
    const filtro = { busca: '', situacao: leTudo ? '' : 'nao_conferidos', equipe_id: '', categoria: '', de: '', ate: '' };
    let resumo = null, itens = [], total = 0;

    raiz.append(h('h1', {}, 'Documentos do cliente'),
      h('p', { class: 'subtitulo' }, 'Arquivos que os clientes enviam pelo WhatsApp (ChatGuru): PDF, Word, planilhas e fotos. ',
        'Cada arquivo chega com uma cópia guardada no sistema, ligado ao cliente pelo código no nome do chat ou pelo telefone. ',
        leTudo ? 'A controladoria e a diretoria veem todos.' : 'Você vê os documentos dos clientes da sua equipe.'));
    saidaGlobal = h('div', { 'aria-live': 'polite' });
    const topo = h('div', {}), barra = h('div', {}), lista = h('div', {}), extra = h('div', {});
    raiz.append(saidaGlobal, topo, barra, lista, extra);

    async function carregarResumo() {
      try { resumo = await rpc(ctx, 'docs_clientes_resumo'); }
      catch (e) { topo.replaceChildren(aviso('erro', 'Não foi possível carregar: ' + e.message)); return false; }
      const semEquipe = !leTudo && !(resumo.minhas_equipes || []).length;
      const ir = s => () => { filtro.situacao = s; desenharFiltros(); carregar(); };
      topo.replaceChildren(
        semEquipe ? aviso('alerta', 'Sua conta não está ligada a uma equipe, por isso nenhum documento aparece. Peça à controladoria para definir a sua equipe no cadastro de colaboradores.') : '',
        h('section', { class: 'kpis', 'aria-label': 'Resumo' },
          kpi('Documentos', num(resumo.total), resumo.ultimo_recebido ? 'último em ' + dataHora(resumo.ultimo_recebido) : 'nenhum recebido ainda', false, ir('')),
          kpi('Não conferidos', num(resumo.nao_conferidos), null, resumo.nao_conferidos > 0, ir('nao_conferidos')),
          leTudo ? kpi('Sem cliente', num(resumo.sem_cliente), 'a controladoria vincula', resumo.sem_cliente > 0, ir('sem_cliente')) : null,
          kpi('Últimos 7 dias', num(resumo.ultimos_7_dias)),
          resumo.avisos_7_dias != null ? kpi('Avisos (7 dias)', num(resumo.avisos_7_dias), 'mídias não guardadas', resumo.avisos_7_dias > 0,
            () => extra.querySelector('details')?.setAttribute('open', '')) : null));
      return true;
    }

    function desenharFiltros() {
      const busca = h('input', { type: 'search', value: filtro.busca, placeholder: 'Cliente, código, arquivo, telefone ou processo', 'aria-label': 'Buscar' });
      let espera = null;
      busca.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(() => { filtro.busca = busca.value.trim(); carregar(); }, 350); });
      const sel = (rotulo, chave, opcoes) => h('label', { class: 'filtro' }, h('span', {}, rotulo),
        h('select', { 'aria-label': rotulo, onchange: e => { filtro[chave] = e.target.value; carregar(); } },
          opcoes.map(([v, t]) => h('option', { value: v, selected: String(filtro[chave]) === String(v) }, t))));
      const dataF = (rotulo, chave) => h('label', { class: 'filtro' }, h('span', {}, rotulo),
        h('input', { type: 'date', 'aria-label': rotulo === 'até' ? 'Recebidos até' : rotulo, value: filtro[chave], onchange: e => { filtro[chave] = e.target.value; carregar(); } }));
      const equipes = (resumo.equipes || []).filter(e => leTudo || (resumo.minhas_equipes || []).includes(e.id));
      barra.replaceChildren(h('form', { class: 'filtros-barra', onsubmit: e => e.preventDefault(), 'aria-label': 'Filtros' },
        h('label', { class: 'filtro filtro-largo' }, h('span', {}, 'Buscar'), busca),
        sel('Situação', 'situacao', [['', 'Todos'], ['nao_conferidos', 'Não conferidos'], ['conferidos', 'Conferidos'], ...(leTudo ? [['sem_cliente', 'Sem cliente']] : [])]),
        equipes.length > 1 ? sel('Equipe', 'equipe_id', [['', 'Todas'], ...equipes.map(e => [e.id, e.nome])]) : null,
        sel('Categoria', 'categoria', [['', 'Todas'], ['(sem categoria)', 'Sem categoria'], ...(resumo.categorias || []).map(c => [c, c])]),
        dataF('Recebidos de', 'de'), dataF('até', 'ate')));
    }

    async function carregar(mais) {
      if (!mais) { itens = []; lista.replaceChildren(h('p', { class: 'sutil' }, 'Carregando…')); }
      let r;
      try { r = await rpc(ctx, 'docs_clientes_listar', { p_filtros: filtro, p_limite: POR_PAGINA, p_offset: itens.length }); }
      catch (e) { lista.replaceChildren(aviso('erro', 'Não foi possível carregar a lista: ' + e.message)); return; }
      itens = itens.concat(r.itens); total = r.total;
      desenharLista();
    }

    function desenharLista() {
      const t = tabela([
        { titulo: 'Recebido', valor: d => dataHora(d.enviado_em || d.recebido_em) },
        { titulo: 'Cliente', larga: true, valor: d => h('span', {},
            d.codigo_cliente ? h('strong', {}, d.codigo_cliente + ' ') : h('span', { class: 'tag tag-alerta' }, 'sem cliente'),
            ' ', semCodigo(d.cliente_nome, d.codigo_cliente) || d.nome_chat || '—',
            h('br'), h('span', { class: 'sutil' }, telefone(d.celular), d.processo_cnj ? ' · ' + d.processo_cnj : '')) },
        { titulo: 'Arquivo', larga: true, valor: d => h('span', {}, d.nome_arquivo, h('br'), h('span', { class: 'sutil' }, `${tipoCurto(d.mime)} · ${tamanho(d.tamanho)}`)) },
        { titulo: 'Equipe', valor: d => d.equipe || '—' },
        { titulo: 'Categoria', valor: d => soLeitura ? (d.categoria || '—') : seletorCategoria(d) },
        { titulo: 'Situação', valor: d => d.conferido
            ? h('span', { class: 'tag tag-ok', title: `${d.conferido_por || ''} em ${dataHora(d.conferido_em)}` }, 'conferido')
            : h('span', { class: 'tag tag-alerta' }, 'a conferir') },
        { titulo: 'Ações', valor: d => h('span', { class: 'docs-acoes' },
            h('button', { type: 'button', class: 'btn btn-peq', onclick: () => abrirArquivo(ctx, d, false) }, 'Abrir'),
            h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => abrirArquivo(ctx, d, true) }, 'Baixar'),
            h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => detalhe(d) }, 'Detalhes')) }
      ], itens, { compacta: true, vazio: resumo.total ? 'Nenhum documento nesta seleção.' : 'Nenhum documento recebido ainda.' });
      lista.replaceChildren(h('section', { class: 'cartao docs-lista' },
        h('p', { class: 'sutil' }, total > itens.length ? `Mostrando ${num(itens.length)} de ${num(total)} documento(s).` : `${num(total)} documento(s).`),
        t, total > itens.length ? h('button', { type: 'button', class: 'btn btn-sec', onclick: () => carregar(true) }, 'Carregar mais') : null));
    }

    function seletorCategoria(d) {
      return h('select', { class: 'docs-categoria', 'aria-label': `Categoria de ${d.nome_arquivo}`, onchange: async e => {
        const alvo = e.target; alvo.disabled = true;
        try { Object.assign(d, await rpc(ctx, 'docs_cliente_categoria', { p_id: d.id, p_categoria: alvo.value })); }
        catch (er) { saidaGlobal.replaceChildren(aviso('erro', er.message)); alvo.value = d.categoria || ''; }
        alvo.disabled = false;
      } }, h('option', { value: '' }, '—'), (resumo.categorias || []).map(c => h('option', { value: c, selected: c === d.categoria }, c)));
    }

    // ---------------------------------------------------------------- detalhe de um documento
    let dialogo = null;
    async function detalhe(d) {
      if (!dialogo) { dialogo = h('dialog', { class: 'detalhe', 'aria-labelledby': 'doc-titulo' }); document.body.append(dialogo); }
      const corpo = h('div', { class: 'detalhe-corpo' });
      dialogo.replaceChildren(h('div', { class: 'detalhe-topo' },
        h('div', {}, h('h2', { id: 'doc-titulo' }, d.nome_arquivo), h('p', { class: 'sutil' }, `${tipoCurto(d.mime)} · ${tamanho(d.tamanho)} · recebido em ${dataHora(d.enviado_em || d.recebido_em)}`)),
        h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => dialogo.close() }, 'Fechar')), corpo);
      if (!dialogo.open) dialogo.showModal(); else dialogo.scrollTop = 0;
      const linha = (r, v) => h('tr', {}, h('td', { class: 'docs-rotulo' }, r), h('td', {}, v));
      corpo.append(h('div', { class: 'form-linha' },
          h('button', { type: 'button', class: 'btn btn-peq', onclick: () => abrirArquivo(ctx, d, false) }, 'Abrir'),
          h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => abrirArquivo(ctx, d, true) }, 'Baixar'),
          d.link_chat && /^https:\/\//.test(d.link_chat) ? h('a', { class: 'btn btn-sec btn-peq', href: d.link_chat, target: '_blank', rel: 'noopener noreferrer' }, 'Abrir a conversa no ChatGuru') : null),
        h('div', { class: 'tab-rolagem' }, h('table', { class: 'tab tab-compacta docs-ficha' }, h('tbody', {},
          linha('Cliente', d.codigo_cliente ? `${d.codigo_cliente}${d.cliente_nome ? ' — ' + semCodigo(d.cliente_nome, d.codigo_cliente) : ' (código sem cliente único no Atlas)'}` : 'Sem cliente'),
          linha('Vínculo', d.vinculo_metodo ? METODO[d.vinculo_metodo] : '—'),
          linha('Equipe', d.equipe || '—'),
          linha('Processo', d.processo_cnj || '—'),
          linha('Chat no ChatGuru', d.nome_chat || '—'),
          linha('Telefone', telefone(d.celular)),
          linha('Legenda enviada', d.legenda || '—'),
          linha('Atendente no ChatGuru', d.responsavel_nome || '—'),
          linha('Conferência', d.conferido ? `Conferido por ${d.conferido_por || '—'} em ${dataHora(d.conferido_em)}` : 'A conferir'),
          linha('Nota', d.nota || '—')))));

      const saida = h('div', { 'aria-live': 'polite' });
      const atualizar = novo => { Object.assign(d, novo); desenharLista(); carregarResumo(); detalhe(d); };
      if (!soLeitura) {
        const nota = h('textarea', { rows: 2, placeholder: d.conferido ? 'Motivo para desfazer (mínimo de 10 caracteres)' : 'Nota (opcional): o que foi conferido, o que falta…', 'aria-label': 'Nota da conferência' });
        nota.value = d.conferido ? '' : (d.nota || '');
        corpo.append(h('section', { class: 'cartao' }, h('h3', {}, 'Conferência'),
          h('div', { class: 'form-linha' }, nota,
            h('button', { type: 'button', class: d.conferido ? 'btn btn-sec' : 'btn', onclick: async ev => {
              const bt = ev.currentTarget; bt.disabled = true; saida.textContent = '';   // currentTarget some depois do await
              try { atualizar(await rpc(ctx, 'docs_cliente_conferir', { p_id: d.id, p_conferido: !d.conferido, p_nota: nota.value })); }
              catch (e) { saida.append(aviso('erro', e.message)); bt.disabled = false; }
            } }, d.conferido ? 'Desfazer a conferência' : 'Marcar como conferido'))));
      }
      if (resumo.pode_vincular) corpo.append(formVinculo(d, atualizar));
      corpo.append(saida);
      const hist = h('section', { class: 'cartao' }, h('h3', {}, 'Histórico'), h('p', { class: 'sutil' }, 'Carregando…'));
      corpo.append(hist);
      try {
        const ev = await rpc(ctx, 'docs_cliente_historico', { p_id: d.id });
        hist.replaceChildren(h('h3', {}, 'Histórico'), tabela([
          { titulo: 'Quando', valor: e => dataHora(e.em) },
          { titulo: 'O quê', valor: e => EVENTO[e.tipo] || e.tipo },
          { titulo: 'Detalhe', larga: true, valor: e => {
              const x = e.detalhe || {};
              if (e.tipo === 'categoria') return x.categoria || 'sem categoria';
              if (e.tipo === 'recebido' || e.tipo === 'vinculo') return [x.codigo ? 'cliente ' + x.codigo : 'sem cliente', x.metodo ? METODO[x.metodo] : '',
                x.processo_cnj ? 'processo ' + x.processo_cnj : '', x.motivo ? 'motivo: ' + x.motivo : ''].filter(Boolean).join(' · ');
              return x.nota || '—'; } },
          { titulo: 'Quem', valor: e => e.usuario }
        ], ev, { compacta: true }));
      } catch (e) { hist.replaceChildren(aviso('erro', e.message)); }
    }

    function formVinculo(d, atualizar) {
      const saida = h('div', { 'aria-live': 'polite' });
      let escolhido = d.cliente_id ? { id: d.cliente_id, codigo: d.codigo_cliente, nome: d.cliente_nome } : null;
      const mostra = h('p', { class: 'sutil' }, escolhido ? `Cliente: ${escolhido.codigo || ''} — ${semCodigo(escolhido.nome, escolhido.codigo) || ''}` : 'Nenhum cliente escolhido.');
      const resultados = h('div', {});
      const busca = h('input', { type: 'search', placeholder: 'Buscar cliente no Atlas (código ou nome)', 'aria-label': 'Buscar cliente no Atlas' });
      let espera = null;
      busca.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(async () => {
        if (busca.value.trim().length < 2) { resultados.textContent = ''; return; }
        try {
          const r = await rpc(ctx, 'docs_clientes_buscar_cliente', { p_texto: busca.value });
          resultados.replaceChildren(r.length ? h('ul', { class: 'lista-simples' }, r.map(c => h('li', {},
            h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => {
              escolhido = c; codigo.value = c.codigo || ''; mostra.textContent = `Cliente: ${c.codigo || ''} — ${semCodigo(c.nome, c.codigo)}${c.equipe ? ' (' + c.equipe + ')' : ''}`; resultados.textContent = '';
            } }, `${c.codigo || 's/ código'} — ${c.nome}`)))) : h('p', { class: 'sutil' }, 'Nenhum cliente encontrado.'));
        } catch (e) { resultados.replaceChildren(aviso('erro', e.message)); }
      }, 300); });
      const codigo = h('input', { type: 'text', value: d.codigo_cliente || '', placeholder: 'Código (ex.: D577)', 'aria-label': 'Código do cliente', size: 8,
        oninput: () => { if (escolhido && codigo.value.toUpperCase().replace(/[\s-]/g, '') !== (escolhido.codigo || '')) { escolhido = null; mostra.textContent = 'Só o código (o sistema procura o cliente no Atlas).'; } } });
      const processo = h('input', { type: 'text', value: d.processo_cnj || '', placeholder: 'Processo (opcional, número CNJ)', 'aria-label': 'Processo' });
      const lembrar = h('input', { type: 'checkbox', disabled: !d.celular });
      const motivo = h('input', { type: 'text', placeholder: 'Motivo (obrigatório)', 'aria-label': 'Motivo do vínculo', class: 'filtro-largo' });
      return h('section', { class: 'cartao' }, h('h3', {}, 'Vincular a cliente e processo'),
        h('p', { class: 'sutil' }, 'A equipe sai da letra do código. Deixe o código vazio para retirar o vínculo.'),
        h('div', { class: 'form-linha' }, busca), resultados, mostra,
        h('div', { class: 'form-linha' }, codigo, processo),
        h('label', { class: 'filtro-check' }, lembrar, ` Lembrar este telefone (${telefone(d.celular)}) para este cliente: os próximos documentos dele já chegam vinculados`),
        h('div', { class: 'form-linha' }, motivo, h('button', { type: 'button', class: 'btn', onclick: async ev => {
          const bt = ev.currentTarget; bt.disabled = true; saida.textContent = '';   // currentTarget some depois do await
          try {
            const r = await rpc(ctx, 'docs_cliente_vincular', { p_id: d.id, p_cliente_id: escolhido ? escolhido.id : null,
              p_codigo: codigo.value.trim() || null, p_processo: processo.value.trim() || null, p_lembrar_telefone: lembrar.checked, p_motivo: motivo.value });
            if (r.outros_vinculados) { saidaGlobal.replaceChildren(aviso('ok', `${num(r.outros_vinculados)} outro(s) documento(s) desse telefone também foram vinculados.`)); carregar(); }
            atualizar(r);
          } catch (e) { saida.append(aviso('erro', e.message)); bt.disabled = false; }
        } }, 'Salvar vínculo')), saida);
    }

    // ---------------------------------------------------------------- avisos de recebimento (controladoria e diretoria)
    function desenharAvisos() {
      if (!leTudo) return;
      const area = h('div', {}, h('p', { class: 'sutil' }, 'Carregando…'));
      const det = h('details', { class: 'cartao', ontoggle: async () => {
        if (!det.open) return;
        try {
          const av = await rpc(ctx, 'docs_clientes_avisos', { p_limite: 100 });
          area.replaceChildren(h('p', { class: 'sutil' }, 'Mídias que chegaram do ChatGuru e não foram guardadas como documento. Texto das mensagens não é registrado.'),
            tabela([
              { titulo: 'Quando', valor: a => dataHora(a.em) },
              { titulo: 'Resultado', valor: a => AVISO[a.resultado] || a.resultado },
              { titulo: 'Tipo da mensagem', valor: a => a.tipo_mensagem || '—' },
              { titulo: 'Detalhe', larga: true, valor: a => { const x = a.detalhe || {};
                  return [x.mime, x.bytes ? tamanho(x.bytes) : '', x.limite_mb ? `limite ${x.limite_mb} MB` : '', x.motivo || '', x.campos ? 'campos: ' + x.campos.join(', ') : '']
                    .filter(Boolean).join(' · ') || '—'; } }
            ], av, { compacta: true, vazio: 'Nenhum aviso.' }));
        } catch (e) { area.replaceChildren(aviso('erro', e.message)); }
      } }, h('summary', {}, 'Avisos de recebimento'), area);
      extra.replaceChildren(det);
    }

    if (!(await carregarResumo())) return;
    desenharFiltros();
    desenharAvisos();
    await carregar();
  }

  window.DocumentosClientes = { abrir };
})();
