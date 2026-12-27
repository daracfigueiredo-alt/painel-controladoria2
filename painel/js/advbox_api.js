/* Área "ADVBOX (API)" (0072, 01/12/2026): ligação do painel com a API do ADVBOX pela Edge Function advbox-sync.
 * O token do ADVBOX fica só no servidor (segredo ADVBOX_API_TOKEN). Tudo aqui é da controladoria (admin).
 * Todo texto vindo de dados entra por textContent (UI.h). */
(function () {
  'use strict';
  const { h, dataHora, data, num, tabela, aviso } = UI;
  let ctx = null, raiz = null, painel = null;
  const msg = { acoes: null, criar: null };   // último resultado de cada bloco: continua visível depois de redesenhar

  const ACOES = {
    testar:      { rotulo: 'Testar conexão',              andamento: 'Testando…',   titulo: 'Conexão e configurações' },
    tarefas:     { rotulo: 'Ler tarefas',                 andamento: 'Lendo tarefas…', titulo: 'Tarefas' },
    publicacoes: { rotulo: 'Ler publicações',             andamento: 'Lendo publicações…', titulo: 'Publicações' },
    processos:   { rotulo: 'Ler processos',               andamento: 'Lendo processos…', titulo: 'Processos e clientes' },
    andamentos:  { rotulo: 'Ler andamentos',              andamento: 'Lendo andamentos…', titulo: 'Andamentos' }
  };
  const OUTRAS = { fotografia: 'Fotografia da base (Atlas + ADVBOX)' };   // 0083: chamada depois de "Ler tarefas"
  const SITUACAO = { aprovada: ['Aguardando envio', 'tag-neutra'], enviando: ['Enviando', 'tag-alerta'], criada: ['Criada no ADVBOX', 'tag-ok'],
    erro: ['Recusada pelo ADVBOX', 'tag-erro'], verificar: ['Sem resposta: conferir', 'tag-alerta'], cancelada: ['Cancelada', 'tag-neutra'] };

  async function chamar(corpo) {
    const { data: d, error } = await ctx.sb.functions.invoke('advbox-sync', { body: corpo });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); msg = j.erro || msg; } catch (e) { /* sem corpo */ }
      throw new Error(msg);
    }
    return d;
  }
  async function rpc(nome, args) {
    const { data: d, error } = await ctx.sb.rpc(nome, args || {});
    if (error) throw new Error(error.message);
    return d;
  }

  async function abrir(container, contexto) {
    ctx = contexto; raiz = container;
    raiz.append(
      h('h1', {}, 'ADVBOX (API)'),
      h('p', { class: 'subtitulo' }, 'Tarefas, publicações, processos e andamentos lidos direto do ADVBOX, sem exportar planilha.'),
      h('section', { class: 'cartao', id: 'adv-situacao' }, h('p', { class: 'sutil' }, 'Carregando…')),
      h('section', { class: 'cartao', id: 'adv-acoes' }),
      h('section', { class: 'cartao', id: 'adv-config' }),
      h('section', { class: 'cartao', id: 'adv-criar' }),
      h('section', { class: 'cartao', id: 'adv-pedidos' }),
      h('section', { class: 'cartao', id: 'adv-andamentos' })
    );
    await recarregar();
  }

  async function recarregar() {
    try { painel = await rpc('advbox_painel'); }
    catch (e) { raiz.querySelector('#adv-situacao').replaceChildren(aviso('erro', 'Não foi possível ler a situação: ' + e.message)); return; }
    desenharSituacao(); desenharAcoes(); desenharConfig(); desenharCriar(); desenharPedidos(); desenharAndamentos();
  }
  const item = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const par = k => (painel.parametros || {})[k];

  // ------------------------------------------------------------------ situação
  function desenharSituacao() {
    const el = raiz.querySelector('#adv-situacao'); el.textContent = '';
    const u = painel.ultimas || {};
    const ult = a => { const x = u[a]; if (!x) return 'nunca';
      return dataHora(x.em) + (x.ok ? '' : ' — com erro') + (x.origem === 'agendamento' ? ' (automática)' : ''); };
    el.append(h('h2', {}, 'Situação'),
      h('dl', { class: 'resumo' },
        item('Conexão (configurações lidas)', painel.settings_lido_em ? dataHora(painel.settings_lido_em) : 'ainda não testada'),
        item('Usuários do ADVBOX ligados a colaboradores', num(painel.colaboradores_ligados)),
        item('Tarefas no último retrato', `${num(painel.tarefas.total)} (${num(painel.tarefas.pendentes)} pendentes)`),
        item('Última leitura de tarefas', ult('tarefas')),
        item('Última leitura de publicações', ult('publicacoes')),
        item('Processos lidos', num(painel.processos)),
        item('Andamentos (7 dias)', num(painel.andamentos_7d)),
        item('Base atual', painel.base_atual ? `lote #${painel.base_atual.lote}: ${num(painel.base_atual.linhas_atlas)} do Atlas + ${num(painel.base_atual.linhas_advbox)} do ADVBOX` : 'sem base')));
    const erros = Object.entries(u).filter(([, x]) => !x.ok);
    for (const [a, x] of erros) el.append(aviso('erro', `Última execução de "${(ACOES[a] || {}).titulo || OUTRAS[a] || a}" falhou em ${dataHora(x.em)}: ${x.erro || 'erro'}`));
    if (!painel.settings_lido_em) el.append(aviso('info', 'Primeiro passo: guarde o token no Supabase (segredo ADVBOX_API_TOKEN da função advbox-sync) e clique em "Testar conexão".'));
  }

  // ------------------------------------------------------------------ leituras
  function desenharAcoes() {
    const el = raiz.querySelector('#adv-acoes'); el.textContent = '';
    const saida = h('div', { 'aria-live': 'polite' }, msg.acoes);
    const botoes = Object.entries(ACOES).map(([acao, a]) =>
      h('button', { type: 'button', class: acao === 'testar' ? 'btn btn-sec' : 'btn', onclick: ev => executar(ev.currentTarget, { acao }) }, a.rotulo));
    const btCad = h('button', { type: 'button', class: 'btn btn-sec', onclick: ev => executar(ev.currentTarget, { acao: 'processos', enviar_cadastro: true }) },
      'Ler processos e enviar ao cadastro no Atlas');
    el.append(h('h2', {}, 'Ler do ADVBOX agora'),
      h('p', { class: 'sutil' }, 'A API do ADVBOX aceita 30 leituras por minuto: cada botão faz as leituras em sequência, com pausa entre elas. ',
        'As rotinas automáticas (se ligadas) fazem o mesmo sozinhas.'),
      h('div', { class: 'acoes' }, ...botoes), h('div', { class: 'acoes' }, btCad),
      h('p', { class: 'sutil' }, '"Enviar ao cadastro no Atlas" faz o papel da planilha "Base de processos": os processos entram na prévia da área ',
        'Cadastro de processos no Atlas. Nada é enviado ao Atlas sem a sua aprovação lá.'),
      saida);
    async function executar(bt, corpo) {
      const rot = bt.textContent; bt.disabled = true; bt.textContent = (ACOES[corpo.acao] || {}).andamento || 'Lendo…'; saida.textContent = ''; msg.acoes = null;
      try {
        const r = await chamar(corpo);
        // 0083: a fotografia da base é outra chamada (leitura e base juntas passavam dos 150 s da Edge Function)
        if (corpo.acao === 'tarefas' && r.base_pendente) {
          bt.textContent = 'Atualizando a base…';
          try { r.base = await chamar({ acao: 'fotografia' }); }
          catch (e) { r.erro_base = e.message; }
        }
        msg.acoes = aviso(r.erro_base ? 'erro' : 'ok', resumo(corpo, r));
      } catch (e) { msg.acoes = aviso('erro', 'ADVBOX: ' + e.message); }
      bt.disabled = false; bt.textContent = rot;
      await recarregar();
    }
  }
  function resumo(corpo, r) {
    switch (corpo.acao) {
      case 'testar': return `Conectado ao ADVBOX: ${num(r.usuarios)} usuários e ${num(r.tipos_de_tarefa)} tipos de tarefa. ${num(r.colaboradores_ligados)} usuário(s) ligado(s) a colaboradores pelo nome.`;
      case 'tarefas': return `${num(r.lidas)} tarefas lidas em ${r.segundos} s (${num(r.retrato.pendentes)} pendentes, ${num(r.retrato.concluidas)} concluídas, ${num(r.retrato.sem_responsavel)} sem responsável). ` +
        (r.erro_base ? `As tarefas foram lidas, mas a base NÃO foi atualizada: ${r.erro_base} A base atual continua a anterior.`
          : r.base && r.base.concluida === false ? `Base em atualização: lote #${r.base.lote_id} (${num(r.base.linhas_atlas)} do Atlas + ${num(r.base.linhas_advbox)} do ADVBOX), `
              + `${num(r.base.feitas)} de ${num(r.base.partes)} partes importadas; o banco termina o resto em poucos minutos. Até lá, vale a base anterior.`
          : r.base ? `Base atualizada: lote #${r.base.lote_id}, ${num(r.base.linhas_atlas)} do Atlas + ${num(r.base.linhas_advbox)} do ADVBOX; ${num(r.base.novas)} novas, ${num(r.base.rejeitadas)} rejeitadas.`
          : 'As tarefas ainda NÃO entram na base (opção desligada abaixo).') +
        (r.leitura ? ` Leitura: ${num(r.leitura.total_api)} informadas pelo ADVBOX, ${num(r.leitura.unicos)} únicas recebidas` +
          (r.leitura.repetidos ? `, ${num(r.leitura.repetidos)} repetidas descartadas` : '') + '.' : '') +
        (r.aviso ? ' Atenção: ' + r.aviso : '');
      case 'publicacoes': return `${num(r.lidas)} publicações recebidas de ${data(r.periodo.de)} a ${data(r.periodo.ate)} (${num(r.novas)} novas). ` +
        (r.completa ? 'Leitura completa: vale para o double check.' : 'Leitura incompleta: não serve para concluir ausência.');
      case 'processos': return `${num(r.lidos)} processos lidos (${num(r.novos)} novos, ${num(r.atualizados)} atualizados).` +
        (r.cadastro_atlas ? ` Cadastro no Atlas: ${num(r.cadastro_atlas.linhas_com_processo)} com número CNJ (${num(r.cadastro_atlas.novos)} novos na lista).` : '');
      case 'andamentos': return `${num(r.lidos)} processos com andamento de ${data(r.periodo.de)} a ${data(r.periodo.ate)}; ${num(r.novos)} andamento(s) novo(s).`;
      default: return 'Concluído.';
    }
  }

  // ------------------------------------------------------------------ opções (parâmetros, com motivo)
  function desenharConfig() {
    const el = raiz.querySelector('#adv-config'); el.textContent = '';
    const base = par('advbox_tarefas_na_base') === true, auto = par('advbox_agendamentos_ativos') === true;
    const saida = h('div', { 'aria-live': 'polite' });
    const linha = (chave, ligado, titulo, texto) => {
      const motivo = h('input', { type: 'text', placeholder: 'Motivo (obrigatório)', 'aria-label': 'Motivo da mudança: ' + titulo });
      const bt = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: async () => {
        bt.disabled = true; saida.textContent = '';
        const { error } = await ctx.sb.rpc('admin_definir_parametro', { p_chave: chave, p_valor: !ligado, p_confirmado: true, p_motivo: motivo.value });
        bt.disabled = false;
        if (error) { saida.append(aviso('erro', error.message)); return; }
        await recarregar();
      } }, ligado ? 'Desligar' : 'Ligar');
      return h('div', { class: 'wfm-campo' }, h('span', {}, titulo, ' ', h('span', { class: 'tag ' + (ligado ? 'tag-ok' : 'tag-neutra') }, ligado ? 'ligado' : 'desligado')),
        h('p', { class: 'sutil' }, texto), h('div', { class: 'form-linha' }, motivo, bt));
    };
    el.append(h('h2', {}, 'Opções'),
      linha('advbox_tarefas_na_base', base, 'Tarefas do ADVBOX na base do painel',
        'Ligado: cada fotografia da base passa a ter as tarefas do Atlas e as do ADVBOX (indicadores, D-4, prazos em risco, tratativa). ' +
        'Substitui a importação diária do Excel. Confira os números da leitura de tarefas antes de ligar.'),
      linha('advbox_agendamentos_ativos', auto, 'Rotinas automáticas',
        'Tarefas às 16:30 em dias úteis (a base é gravada às 16:40, junto com o Atlas), publicações a cada 2 horas das 8h às 20h, processos às 23:30 e andamentos às 6:10.'),
      saida);
  }

  // ------------------------------------------------------------------ criar tarefa
  function desenharCriar() {
    const el = raiz.querySelector('#adv-criar'); el.textContent = '';
    el.append(h('h2', {}, 'Criar tarefa no ADVBOX'));
    if (!painel.settings_lido_em) { el.append(aviso('info', 'Teste a conexão primeiro: a lista de usuários e de tipos de tarefa vem do ADVBOX.')); return; }
    if (!painel.processos) { el.append(aviso('info', 'Leia os processos primeiro ("Ler processos"): a tarefa é criada dentro de um processo do ADVBOX.')); return; }
    const saida = h('div', { 'aria-live': 'polite' }, msg.criar); msg.criar = null;
    let processo = null;
    const busca = h('input', { type: 'search', placeholder: 'Número, cliente, CPF/CNPJ ou pasta (3+ letras)' });
    const achados = h('div', {});
    const escolhido = h('p', { class: 'sutil' }, 'Nenhum processo escolhido.');
    let tempo = null;
    busca.addEventListener('input', () => { clearTimeout(tempo); tempo = setTimeout(buscar, 300); });
    async function buscar() {
      achados.textContent = '';
      if (busca.value.trim().length < 3) return;
      try {
        const lista = await rpc('advbox_processos_buscar', { p_busca: busca.value });
        achados.append(lista.length ? h('ul', { class: 'lista-simples' }, lista.map(p => h('li', {},
          h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => { processo = p; achados.textContent = '';
            escolhido.textContent = `Processo: ${p.numero || 'sem número'} — ${p.clientes || 'sem cliente'} (${p.tipo || 'tipo não informado'})${p.encerrado ? ' — ENCERRADO' : ''}`; } }, 'Escolher'),
          ' ', `${p.numero || 'sem número'} · ${p.clientes || '—'} · ${p.tipo || '—'}${p.encerrado ? ' · encerrado' : ''}`)))
          : h('p', { class: 'sutil' }, 'Nenhum processo encontrado entre os lidos do ADVBOX.'));
      } catch (e) { achados.append(aviso('erro', e.message)); }
    }
    const opcoes = (lista, rotulo) => lista.map(x => h('option', { value: String(x.id) }, x[rotulo]));
    const tipo = h('select', { required: true }, h('option', { value: '' }, 'Escolha…'), ...opcoes(painel.tipos_tarefa, 'nome'));
    const de = h('select', { required: true }, h('option', { value: '' }, 'Escolha…'), ...opcoes(painel.usuarios, 'nome'));
    const resp = h('select', { multiple: true, size: 6, required: true }, ...opcoes(painel.usuarios, 'nome'));
    const dataIni = h('input', { type: 'date', required: true }), hora = h('input', { type: 'time' }), pf = h('input', { type: 'date' });
    const local = h('input', { type: 'text' }), coment = h('textarea', { rows: 3 }), motivo = h('input', { type: 'text', placeholder: 'Mínimo de 10 caracteres' });
    const urg = h('input', { type: 'checkbox' }), imp = h('input', { type: 'checkbox' }), conf = h('input', { type: 'checkbox' });
    const campo = (rot, el2, extra) => h('label', { class: 'wfm-campo' }, h('span', {}, rot), el2, extra ? h('small', { class: 'sutil' }, extra) : null);
    const bt = h('button', { type: 'button', class: 'btn', onclick: enviar }, 'Criar no ADVBOX');
    el.append(
      h('p', { class: 'sutil' }, 'A tarefa é criada de verdade no ADVBOX e os responsáveis são notificados por ele. Limite da API: 500 criações por dia. ',
        'Para testes, use o processo "TESTE 1.0".'),
      h('label', { class: 'wfm-campo' }, h('span', {}, 'Processo'), busca), achados, escolhido,
      h('div', { class: 'wfm-grade' },
        campo('Tipo de tarefa', tipo), campo('Criada por (usuário do ADVBOX)', de),
        campo('Responsáveis', resp, 'Ctrl/Cmd + clique para escolher mais de um.'),
        campo('Data da tarefa', dataIni), campo('Hora (opcional)', hora), campo('Prazo fatal (opcional)', pf), campo('Local (opcional)', local)),
      campo('Comentários (vão para a tarefa no ADVBOX)', coment),
      h('label', { class: 'wfm-check' }, urg, 'Urgente'), h('label', { class: 'wfm-check' }, imp, 'Importante'),
      campo('Motivo (fica no histórico da controladoria)', motivo),
      h('label', { class: 'wfm-check' }, conf, 'Confirmo: a tarefa será criada no ADVBOX e os responsáveis serão notificados.'),
      h('div', { class: 'acoes' }, bt), saida);
    async function enviar() {
      saida.textContent = '';
      if (!processo) { saida.append(aviso('erro', 'Escolha o processo.')); return; }
      bt.disabled = true; bt.textContent = 'Criando…';
      try {
        const p = await rpc('advbox_tarefa_solicitar', { p_dados: {
          lawsuit_id: processo.id, tasks_id: tipo.value, de_usuario: de.value, responsaveis: [...resp.selectedOptions].map(o => o.value),
          data_inicio: dataIni.value, hora_inicio: hora.value || null, prazo_fatal: pf.value || null, local: local.value, comentarios: coment.value,
          urgente: urg.checked, importante: imp.checked, motivo: motivo.value, confirmo: conf.checked } });
        try {
          const r = await chamar({ acao: 'criar_tarefa', id: p.id });
          msg.criar = aviso('ok', `Tarefa criada no ADVBOX (ID ${r.posts_id}).`);
        } catch (e) { msg.criar = aviso('erro', 'Pedido registrado, mas o ADVBOX não confirmou: ' + e.message + ' Veja a lista de pedidos abaixo.'); }
        await recarregar(); return;
      } catch (e) { saida.append(aviso('erro', e.message)); }
      finally { bt.disabled = false; bt.textContent = 'Criar no ADVBOX'; }
    }
  }

  // ------------------------------------------------------------------ pedidos de criação
  function desenharPedidos() {
    const el = raiz.querySelector('#adv-pedidos'); el.textContent = '';
    const saida = h('div', { 'aria-live': 'polite' });
    const acao = async (bt, fn) => { bt.disabled = true; saida.textContent = '';
      try { await fn(); await recarregar(); } catch (e) { saida.append(aviso('erro', e.message)); bt.disabled = false; } };
    const botoes = c => {
      const b = [];
      if (c.situacao === 'aprovada' || c.situacao === 'erro') {
        const env = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => acao(env, () => chamar({ acao: 'criar_tarefa', id: c.id })) },
          c.situacao === 'erro' ? 'Enviar de novo' : 'Enviar');
        const can = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => {
          const m = h('input', { type: 'text', placeholder: 'Motivo do cancelamento' });
          const ok = h('button', { type: 'button', class: 'btn btn-peq', onclick: () => acao(ok, () => rpc('advbox_criacao_cancelar', { p_id: c.id, p_motivo: m.value })) }, 'Confirmar');
          can.replaceWith(h('span', { class: 'form-linha' }, m, ok)); } }, 'Cancelar');
        b.push(env, ' ', can);
      }
      if (c.situacao === 'verificar') {
        const cf = h('button', { type: 'button', class: 'btn btn-sec btn-peq', onclick: () => acao(cf, async () => {
          const r = await chamar({ acao: 'conferir_criacao', id: c.id });
          if (r.achada === null) throw new Error(r.mensagem || 'Confira na tela do ADVBOX.');
        }) }, 'Conferir no ADVBOX');
        b.push(cf);
      }
      return b;
    };
    el.append(h('h2', {}, 'Pedidos de criação (últimos 50)'),
      tabela([
        { titulo: 'Pedido', valor: c => dataHora(c.criado_em) },
        { titulo: 'Processo', valor: c => c.cnj || '—' },
        { titulo: 'Tarefa', valor: c => c.tarefa || '—' },
        { titulo: 'Responsáveis', valor: c => c.responsaveis || '—' },
        { titulo: 'Data / PF', valor: c => `${data(c.data)}${c.prazo_fatal ? ' / ' + data(c.prazo_fatal) : ''}` },
        { titulo: 'Situação', valor: c => { const s = SITUACAO[c.situacao] || [c.situacao, 'tag-neutra'];
            return h('span', {}, h('span', { class: 'tag ' + s[1] }, s[0]), c.posts_id ? ` ID ${c.posts_id}` : '', c.erro ? h('div', { class: 'sutil' }, c.erro) : null); } },
        { titulo: 'Ações', valor: botoes }
      ], painel.criacoes, { vazio: 'Nenhum pedido de criação ainda.' }), saida);
  }

  // ------------------------------------------------------------------ andamentos
  function desenharAndamentos() {
    const el = raiz.querySelector('#adv-andamentos'); el.textContent = '';
    const busca = h('input', { type: 'search', placeholder: 'Processo, cliente ou texto' });
    const dias = h('select', {}, ['7', '15', '30', '90'].map(d => h('option', { value: d }, d + ' dias')));
    const lista = h('div', {});
    const carregar = async () => {
      lista.textContent = '';
      try {
        const l = await rpc('advbox_andamentos_listar', { p_busca: busca.value || null, p_dias: Number(dias.value), p_limite: 300 });
        lista.append(tabela([
          { titulo: 'Data', valor: a => dataHora(a.data) },
          { titulo: 'Processo', valor: a => a.cnj || '—' },
          { titulo: 'Clientes', valor: a => a.clientes || '—' },
          { titulo: 'Andamento', larga: true, valor: a => h('span', {}, a.titulo || '—', a.cabecalho ? h('div', { class: 'sutil' }, a.cabecalho) : null) },
          { titulo: 'Responsável', valor: a => a.responsavel || '—' }
        ], l, { vazio: 'Nenhum andamento no período (use "Ler andamentos").', compacta: true }));
      } catch (e) { lista.append(aviso('erro', e.message)); }
    };
    let t = null; busca.addEventListener('input', () => { clearTimeout(t); t = setTimeout(carregar, 300); });
    dias.addEventListener('change', carregar);
    el.append(h('h2', {}, 'Últimos andamentos'),
      h('div', { class: 'filtros-barra' }, h('label', { class: 'filtro filtro-largo' }, 'Buscar', busca), h('label', { class: 'filtro' }, 'Período', dias)), lista);
    carregar();
  }

  window.AdvboxApi = { abrir };
})();
