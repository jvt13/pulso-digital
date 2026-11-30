const state = {
  csrf: null,
  user: null,
  initialized: false,
  view: 'dashboard',
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  queries: {},
};

const root = document.querySelector('#view-root');
const boot = document.querySelector('#boot');
const loginScreen = document.querySelector('#login-screen');
const appShell = document.querySelector('#app-shell');
const title = document.querySelector('#view-title');
const toast = document.querySelector('#toast');
const titles = {
  dashboard: 'Visão geral',
  radar: 'Radar de tendências',
  articles: 'Redação',
  images: 'Imagens',
  publications: 'Publicações',
  automation: 'Automação',
  ai: 'Consumo de IA',
  system: 'Sistema e backup',
  settings: 'Configurações',
  audit: 'Histórico administrativo',
};

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('pt-BR');
}

function formatDate(value, withTime = true) {
  if (!value) return 'Indisponível';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return new Intl.DateTimeFormat('pt-BR', withTime ? {dateStyle: 'short', timeStyle: 'short'} : {dateStyle: 'short'}).format(date);
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function badge(value, label = value) {
  const safe = String(value || 'unknown').toLowerCase().replace(/[^a-z0-9-]/g, '');
  return `<span class="badge ${safe}">${escapeHtml(label || 'Indisponível')}</span>`;
}

function metric(label, value, note = '', tone = '') {
  return `<article class="metric-card ${tone}">
    <div class="metric-label">${escapeHtml(label)}</div>
    <div class="metric-value">${typeof value === 'number' ? formatNumber(value) : escapeHtml(value ?? '—')}</div>
    <div class="metric-note">${escapeHtml(note)}</div>
  </article>`;
}

function empty(message) {
  return `<div class="empty-state"><div>◇</div><h2>Nada para mostrar</h2><p>${escapeHtml(message)}</p></div>`;
}

function loading() {
  root.innerHTML = '<div class="loading-panel"><div class="spinner"></div><p>Carregando dados operacionais…</p></div>';
}

function showToast(message, type = '') {
  toast.textContent = message;
  toast.className = `toast ${type}`;
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 4200);
}

async function api(path, options = {}) {
  const headers = {'Accept': 'application/json', ...(options.headers || {})};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  if (state.csrf && !['GET', 'HEAD'].includes(options.method || 'GET')) headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(path, {...options, headers, credentials: 'same-origin'});
  const type = response.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    throw new ApiError(payload?.error?.message || `Falha HTTP ${response.status}.`, payload?.error?.code || 'HTTP', response.status);
  }
  return payload;
}

function setTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
}

async function verifySession() {
  try {
    const payload = await api('/api/auth/session');
    state.initialized = payload.initialized;
    if (payload.authenticated) {
      state.csrf = payload.csrfToken;
      state.user = payload.user;
      boot.hidden = true;
      loginScreen.hidden = true;
      appShell.hidden = false;
      await navigate('dashboard');
    } else {
      boot.hidden = true;
      loginScreen.hidden = false;
      document.querySelector('#login-help').textContent = payload.initialized
        ? 'Use a credencial local configurada no servidor.'
        : 'Nenhuma credencial administrativa foi configurada. Execute o comando de configuração no terminal local.';
      if (!payload.initialized) document.querySelector('#login-form button').disabled = true;
    }
  } catch (error) {
    boot.hidden = true;
    loginScreen.hidden = false;
    showToast(error.message, 'error');
  }
}

async function login(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const errorBox = document.querySelector('#login-error');
  errorBox.hidden = true;
  button.disabled = true;
  button.textContent = 'Entrando…';
  try {
    const payload = await api('/api/auth/login', {
      method: 'POST',
      body: {username: form.username.value, password: form.password.value},
    });
    state.csrf = payload.csrfToken;
    state.user = payload.user;
    form.reset();
    loginScreen.hidden = true;
    appShell.hidden = false;
    await navigate('dashboard');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Entrar';
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', {method: 'POST'});
  } catch {}
  state.csrf = null;
  state.user = null;
  appShell.hidden = true;
  loginScreen.hidden = false;
  closeDrawer();
}

function closeMobileNav() {
  document.querySelector('#sidebar').classList.remove('open');
  document.querySelector('#nav-backdrop').classList.remove('show');
}

async function navigate(view) {
  if (!titles[view]) return;
  state.view = view;
  title.textContent = titles[view];
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  closeMobileNav();
  loading();
  try {
    await views[view]();
    root.focus({preventScroll: true});
  } catch (error) {
    root.innerHTML = `<div class="notice danger"><strong>Não foi possível carregar esta área.</strong><br>${escapeHtml(error.message)}</div>`;
    showToast(error.message, 'error');
  }
}

function pager(data, action = 'page') {
  const pagination = data?.pagination;
  if (!pagination || pagination.pages <= 1) return '';
  return `<div class="pagination">
    <button class="ghost compact" data-action="${action}" data-page="${pagination.page - 1}" ${pagination.page <= 1 ? 'disabled' : ''}>Anterior</button>
    <span>${pagination.page} de ${pagination.pages}</span>
    <button class="ghost compact" data-action="${action}" data-page="${pagination.page + 1}" ${pagination.page >= pagination.pages ? 'disabled' : ''}>Próxima</button>
  </div>`;
}

const views = {
  async dashboard() {
    const {data} = await api('/api/dashboard');
    state.fixtureMode = data.source === 'fixture';
    document.querySelector('#fixture-banner').hidden = !state.fixtureMode;
    const automationText = data.automation.paused ? 'Pausada' : 'Não pausada';
    root.innerHTML = `
      <div class="page-head">
        <div><p>Indicadores do banco operacional local. Produção na VPS não está conectada a esta sessão.</p></div>
        <div class="table-actions">${data.source === 'fixture' ? badge('warning', 'DADOS SINTÉTICOS') : badge('ok', 'DADOS LOCAIS')}<button class="secondary" data-action="refresh">Atualizar</button></div>
      </div>
      <section class="cards-grid">
        ${metric('Pautas captadas', data.cards.capturedTopics, 'Radar persistente')}
        ${metric('Disponíveis', data.cards.availableTopics, 'Novas ou na fila')}
        ${metric('Descartadas', data.cards.dismissedTopics, 'Com decisão registrada')}
        ${metric('Rascunhos', data.cards.drafts, 'Em preparação')}
        ${metric('Validadas', data.cards.validatedArticles, 'Validação editorial')}
        ${metric('Publicações', data.cards.publications, 'Catálogo existente')}
        ${metric('Imagens pendentes', data.cards.pendingImages, 'Requerem atenção', data.cards.pendingImages ? 'alert' : 'good')}
        ${metric('Jobs bloqueados', data.cards.blockedJobs, 'Automação', data.cards.blockedJobs ? 'alert' : 'good')}
        ${metric('Erros operacionais', data.cards.operationalErrors, 'Histórico persistido', data.cards.operationalErrors ? 'alert' : 'good')}
        ${metric('Tokens contabilizados', data.cards.chargedTokens, 'Sem conversão financeira')}
      </section>
      <div class="split-grid">
        <section class="panel">
          <div class="panel-head"><h2>Estado operacional</h2>${badge(data.automation.paused ? 'ok' : 'warning', automationText)}</div>
          <dl class="detail-list">
            <dt>Automação</dt><dd>${escapeHtml(automationText)}</dd>
            <dt>Próxima execução</dt><dd>${formatDate(data.automation.nextRunAt)}</dd>
            <dt>Última execução</dt><dd>${formatDate(data.automation.lastRunAt)}</dd>
            <dt>IA</dt><dd>${data.ai.enabled ? 'Habilitada' : 'Desativada'} · ${escapeHtml(data.ai.provider)} / ${escapeHtml(data.ai.model)}</dd>
            <dt>Revisão</dt><dd>${escapeHtml(data.ai.reviewProvider)}</dd>
            <dt>Aprovação automática</dt><dd>Bloqueada</dd>
            <dt>Publicação automática</dt><dd>Bloqueada</dd>
            <dt>Último backup</dt><dd>${data.lastBackup ? `${escapeHtml(data.lastBackup.archive)} · ${formatDate(data.lastBackup.createdAt)}` : 'Nenhum backup local encontrado'}</dd>
          </dl>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Últimas atividades</h2><span class="muted">${formatDate(data.generatedAt)}</span></div>
          <div class="activity-list">${data.recentActivity.length ? data.recentActivity.map((item) => `
            <div class="activity-item"><strong>${escapeHtml(item.action)}</strong><p>${escapeHtml(item.namespace || item.entityId || 'Sistema')} · ${formatDate(item.at)}</p></div>
          `).join('') : '<p class="muted">Nenhuma atividade operacional recente.</p>'}</div>
        </section>
      </div>`;
  },

  async radar() {
    const query = state.queries.radar || {};
    const {data} = await api(`/api/radar?${new URLSearchParams(query)}`);
    root.innerHTML = `
      <div class="page-head"><div><p>Pautas lidas do radar existente. Consultas externas continuam bloqueadas.</p></div><span class="badge warning">Coleta externa bloqueada</span></div>
      <form class="toolbar" data-form="radar-filter">
        <input type="search" name="q" placeholder="Pesquisar título ou ID" value="${escapeHtml(query.q || '')}">
        <select name="category"><option value="">Todas as editorias</option>${data.filters.categories.map((item) => `<option ${query.category === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <select name="status"><option value="">Todos os estados</option>${data.filters.statuses.map((item) => `<option ${query.status === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <input name="source" placeholder="Origem" value="${escapeHtml(query.source || '')}">
        <button class="primary compact" type="submit">Filtrar</button>
      </form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Pauta</th><th>Editoria</th><th>Score</th><th>Status</th><th>Última observação</th><th>Ações</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr class="clickable-row" data-action="radar-detail" data-id="${item.id}">
          <td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(item.sources.join(' · ') || item.id)}</span></td>
          <td>${escapeHtml(item.category || '—')}</td>
          <td>${escapeHtml(item.editorialScore ?? item.score ?? '—')}</td>
          <td>${badge(item.status)}</td>
          <td>${formatDate(item.lastSeenAt)}</td>
          <td><div class="table-actions">
            <button class="secondary compact" data-action="radar-select" data-id="${item.id}">Selecionar</button>
            <button class="ghost compact" data-action="radar-dismiss" data-id="${item.id}">Descartar</button>
          </div></td>
        </tr>`).join('')}</tbody></table></div>${pager(data, 'radar-page')}` : empty('Nenhuma pauta atende aos filtros.')}`;
  },

  async articles() {
    const query = state.queries.articles || {};
    const {data} = await api(`/api/articles?${new URLSearchParams(query)}`);
    root.innerHTML = `
      <div class="page-head"><div><p>Matérias em preparação e registros do motor editorial existente.</p></div><span class="badge warning">Aprovação humana obrigatória</span></div>
      <form class="toolbar" data-form="article-filter">
        <input type="search" name="q" placeholder="Pesquisar título ou ID" value="${escapeHtml(query.q || '')}">
        <select name="state"><option value="">Todos os estados</option>${data.filters.states.map((item) => `<option ${query.state === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <select name="category"><option value="">Todas as editorias</option>${['tecnologia','ia','games','espaco','tendencias'].map((item) => `<option ${query.category === item ? 'selected' : ''}>${item}</option>`).join('')}</select>
        <button class="primary compact" type="submit">Filtrar</button>
      </form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Título</th><th>Editoria</th><th>Estado</th><th>Validação</th><th>Revisão</th><th>Atualização</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr class="clickable-row" data-action="article-detail" data-id="${item.topicId || item.editorialId}">
          <td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(item.editorialId || '')}</span></td>
          <td>${escapeHtml(item.category)}</td><td>${badge(item.state)}</td>
          <td>${item.validation === null ? '—' : item.validation ? 'Aprovada' : 'Bloqueada'}</td>
          <td>${item.approval ? 'Humana' : item.policyAuthorization ? 'Política isolada' : 'Pendente'}</td>
          <td>${formatDate(item.updatedAt)}</td>
        </tr>`).join('')}</tbody></table></div>${pager(data, 'articles-page')}` : empty('Nenhuma matéria em preparação.')}`;
  },

  async images() {
    const {data} = await api('/api/images');
    root.innerHTML = `<div class="page-head"><div><p>Assets privados associados ao acervo editorial. Caminhos internos não são expostos.</p></div><span class="badge">${data.length} assets</span></div>
      ${data.length ? `<div class="image-grid">${data.map((image) => `<article class="image-card">
        <img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.rights?.alt || image.articleTitle)}" loading="lazy">
        <div class="image-card-body"><h3>${escapeHtml(image.articleTitle)}</h3><p>${escapeHtml(image.name)} · ${formatBytes(image.bytes)}</p>
        ${badge(image.status)} ${image.rights ? '<span class="badge ok">Direitos registrados</span>' : '<span class="badge warning">Direitos indisponíveis</span>'}
        <p>${escapeHtml(image.rights?.caption || image.rights?.alt || 'Manifesto não associado')}</p></div>
      </article>`).join('')}</div>` : empty('Nenhuma imagem operacional encontrada.')}`;
  },

  async publications() {
    const query = state.queries.publications || {};
    const {data} = await api(`/api/publications?${new URLSearchParams(query)}`);
    root.innerHTML = `<div class="page-head"><div><p>Catálogo publicado existente. Nenhuma alteração real será feita por esta interface.</p></div><span class="badge warning">Somente leitura</span></div>
      <form class="toolbar" data-form="publication-filter"><input type="search" name="q" value="${escapeHtml(query.q || '')}" placeholder="Pesquisar título"><button class="primary compact" type="submit">Filtrar</button></form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Título</th><th>Editoria</th><th>Publicação</th><th>Canonical</th><th>Estado</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr><td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(item.slug)}</span></td><td>${escapeHtml(item.category)}</td><td>${formatDate(item.publishedAt)}</td><td><span class="code-inline">${escapeHtml(item.seo.canonical)}</span></td><td>${badge(item.state)}</td></tr>`).join('')}
      </tbody></table></div>${pager(data, 'publications-page')}` : empty('Nenhuma publicação encontrada.')}`;
  },

  async automation() {
    const {data} = await api('/api/automation');
    const status = data.status;
    root.innerHTML = `
      <div class="page-head"><div><p>Controle integrado ao orquestrador. Ações reais e com custo permanecem bloqueadas.</p></div>
        <div class="table-actions"><button class="secondary compact" data-action="automation-plan">Simular planejamento</button><button class="danger compact" data-action="automation-pause" ${status.paused ? 'disabled' : ''}>Pausar automação</button></div>
      </div>
      <section class="cards-grid">${metric('Estado', status.paused ? 'Pausada' : 'Não pausada', 'Controle explícito')}${metric('Próxima execução', formatDate(status.nextRunAt, false), 'Planejamento persistido')}${metric('Jobs abertos', status.jobs.open, 'Fila atual')}${metric('Falhas', status.jobs.failed, 'Histórico', status.jobs.failed ? 'alert' : 'good')}${metric('Bloqueios', status.jobs.blocked, 'Intervenção necessária', status.jobs.blocked ? 'alert' : 'good')}</section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Agendamentos</h2></div><div class="table-wrap"><table><thead><tr><th>Atividade</th><th>Próxima</th><th>Última</th><th>Resultado</th></tr></thead><tbody>
          ${status.schedules.map((schedule) => `<tr><td>${escapeHtml(schedule.activity)}</td><td>${formatDate(schedule.nextRunAt)}</td><td>${formatDate(schedule.lastRunAt)}</td><td>${badge(schedule.lastStatus || 'pending')}</td></tr>`).join('')}
        </tbody></table></div></section>
        <section class="panel"><div class="panel-head"><h2>Limites</h2></div><dl class="detail-list"><dt>Matérias/dia</dt><dd>${status.limits.maxArticlesPerDay}</dd><dt>Tokens/dia</dt><dd>${formatNumber(status.limits.maxDailyTokens)}</dd><dt>Gasto mensal</dt><dd>US$ ${status.limits.maxMonthlySpendUsd}</dd><dt>Chamadas simultâneas</dt><dd>${status.limits.maxConcurrentAiRequests}</dd><dt>Retomada real</dt><dd>Bloqueada nesta versão</dd></dl><div class="notice">${escapeHtml(data.controls.reason)}</div></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Jobs recentes</h2></div>${data.jobs.length ? `<div class="table-wrap"><table><thead><tr><th>Job</th><th>Pauta</th><th>Etapa</th><th>Status</th><th>Erro</th></tr></thead><tbody>
        ${data.jobs.slice(0, 50).map((job) => `<tr class="clickable-row" data-action="automation-job" data-id="${escapeHtml(job.id)}"><td>${escapeHtml(job.id)}</td><td>${escapeHtml(job.topicId || '—')}</td><td>${escapeHtml(job.stage || '—')}</td><td>${badge(job.status)}</td><td>${escapeHtml(job.error?.message || '—')}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Nenhum job registrado.</p>'}</section>
      <section class="panel"><div class="panel-head"><h2>Eventos recentes</h2></div><div class="event-list">${data.events.slice(0, 30).map((event) => `<div class="event-item"><span class="event-meta">${formatDate(event.at)} · ${escapeHtml(event.type)} · ${escapeHtml(event.severity)}</span><p>${escapeHtml(event.message)}</p></div>`).join('') || '<p class="muted">Sem eventos.</p>'}</div></section>`;
  },

  async ai() {
    const {data} = await api('/api/ai');
    if (!data.available) {
      root.innerHTML = `<div class="notice danger">Consumo de IA indisponível: ${escapeHtml(data.reason)}</div>`;
      return;
    }
    root.innerHTML = `
      <div class="page-head"><div><p>Consumo existente no banco operacional. Nenhuma chamada real é executada por esta interface.</p></div><span class="badge warning">Cota gratuita: ${escapeHtml(data.freeTierClaim)}</span></div>
      <section class="cards-grid">${metric('Chamadas', data.totals.calls, 'Histórico')}${metric('Incompletas', data.totals.incomplete, 'Requerem análise', data.totals.incomplete ? 'alert' : 'good')}${metric('Reservados', data.totals.reserved, 'Estimativa')}${metric('Reais', data.totals.actual, 'Tokens medidos')}${metric('Contabilizados', data.totals.charged, 'Cobrança lógica')}</section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Provedores</h2></div><div class="table-wrap"><table><thead><tr><th>Provedor</th><th>Modelo</th><th>Função</th><th>Habilitado</th><th>Credencial</th></tr></thead><tbody>
          ${data.providers.map((item) => `<tr><td>${escapeHtml(item.provider)}</td><td>${escapeHtml(item.model)}</td><td>${escapeHtml(item.role)}</td><td>${badge(item.enabled ? 'ok' : 'warning', item.enabled ? 'Sim' : 'Não')}</td><td>${item.credentialConfigured ? 'Configurada' : 'Ausente'}</td></tr>`).join('')}
        </tbody></table></div><div class="notice info">Tokens não são convertidos em dinheiro sem tabela de preços validada.</div></section>
        <section class="panel"><div class="panel-head"><h2>Distribuição</h2></div><h3>Por etapa</h3><dl class="detail-list">${Object.entries(data.totals.byStage).map(([stage, tokens]) => `<dt>${escapeHtml(stage)}</dt><dd>${formatNumber(tokens)} tokens contabilizados</dd>`).join('') || '<dt>Etapas</dt><dd>Não informadas nos registros existentes</dd>'}</dl><h3>Por período</h3><dl class="detail-list">${Object.entries(data.totals.byPeriod || {}).map(([period, tokens]) => `<dt>${escapeHtml(period)}</dt><dd>${formatNumber(tokens)} tokens contabilizados</dd>`).join('') || '<dt>Período</dt><dd>Indisponível</dd>'}</dl></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Chamadas recentes</h2></div><div class="table-wrap"><table><thead><tr><th>Data</th><th>Provedor</th><th>Modelo</th><th>Status</th><th>Erro</th><th>Entrada</th><th>Saída</th><th>Raciocínio</th><th>Contabilizado</th></tr></thead><tbody>
        ${data.recentCalls.map((call) => `<tr><td>${formatDate(call.at)}</td><td>${escapeHtml(call.provider)}</td><td>${escapeHtml(call.model)}</td><td>${badge(call.status)}</td><td>${escapeHtml(call.errorCode || '—')}</td><td>${formatNumber(call.input)}</td><td>${formatNumber(call.output)}</td><td>${formatNumber(call.reasoning)}</td><td>${formatNumber(call.charged)}</td></tr>`).join('')}
      </tbody></table></div></section>`;
  },

  async system() {
    const {data} = await api('/api/system');
    if (!data.available) {
      root.innerHTML = `<div class="notice danger">Monitoramento local indisponível: ${escapeHtml(data.reason)}</div>`;
      return;
    }
    const health = data.health;
    root.innerHTML = `
      <div class="page-head"><div><p>Dados do ambiente local. Eles não representam a VPS de produção.</p></div><span class="badge warning">LOCAL · NÃO PRODUÇÃO</span></div>
      <section class="cards-grid">${metric('Versão', data.currentVersion, 'Execução local')}${metric('Schema', health.storage.schemaVersion, 'Operacional')}${metric('Banco', formatBytes(health.storage.databaseBytes), 'SQLCipher')}${metric('Snapshots', formatBytes(health.storage.snapshotBytes), 'Armazenamento local')}${metric('Saúde', health.evaluation.status, 'Avaliação conservadora', health.evaluation.status === 'critical' ? 'alert' : health.evaluation.status === 'ok' ? 'good' : '')}</section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Recursos</h2></div><dl class="detail-list"><dt>Host local</dt><dd>${escapeHtml(health.host)}</dd><dt>Disco livre</dt><dd>${formatBytes(health.disk.freeBytes)} (${health.disk.freePercent}%)</dd><dt>Memória disponível</dt><dd>${formatBytes(health.memory.availableBytes)}</dd><dt>Swap</dt><dd>${health.memory.swapTotalBytes ? formatBytes(health.memory.swapTotalBytes) : 'Ausente'}</dd><dt>Serviço</dt><dd>${health.service.active == null ? 'Indisponível neste SO' : health.service.active ? 'Ativo' : 'Inativo'}</dd><dt>Certificado</dt><dd>${health.certificate.configured ? `${health.certificate.daysRemaining} dias` : 'Não reconhecido localmente'}</dd></dl></section>
        <section class="panel"><div class="panel-head"><h2>Alertas</h2></div>${health.evaluation.findings.length ? health.evaluation.findings.map((item) => `<div class="notice ${item.severity === 'critical' ? 'danger' : ''}"><strong>${escapeHtml(item.code)}</strong><br>${escapeHtml(item.message)}</div>`).join('') : '<p class="muted">Nenhum alerta.</p>'}</section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Backup local</h2></div><dl class="detail-list"><dt>Último arquivo</dt><dd>${escapeHtml(health.backup.latestArchive || 'Nenhum')}</dd><dt>Criado em</dt><dd>${formatDate(health.backup.latestCreatedAt)}</dd><dt>Idade</dt><dd>${health.backup.ageHours == null ? 'Indisponível' : `${health.backup.ageHours} h`}</dd><dt>Cópia externa</dt><dd>${health.backup.offsiteConfirmed ? 'Confirmada' : 'Não confirmada'}</dd></dl><div class="notice info">Esta central é consultiva para backups e não executa restauração sobre o banco ativo.</div></section>`;
  },

  async settings() {
    const {data} = await api('/api/settings');
    root.innerHTML = `
      <div class="page-head"><div><p>${escapeHtml(data.readOnlyReason)}</p></div><span class="badge warning">Alterações auditadas</span></div>
      <section class="panel"><div class="panel-head"><h2>Limites editáveis</h2></div><div class="form-grid">
        ${data.editable.map((item) => `<form class="panel" data-form="setting" data-key="${escapeHtml(item.key)}"><h3>${escapeHtml(item.label)}</h3><p class="muted">${escapeHtml(item.key)} · intervalo ${item.min}–${item.max}</p><input type="number" name="value" min="${item.min}" max="${item.max}" value="${item.value}" required><button class="primary compact" type="submit">Salvar com auditoria</button></form>`).join('')}
      </div></section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Radar e pesquisa</h2></div><pre class="code-block">${escapeHtml(JSON.stringify({radar: data.radar, research: data.research}, null, 2))}</pre></section>
        <section class="panel"><div class="panel-head"><h2>Segurança e publicação</h2></div><pre class="code-block">${escapeHtml(JSON.stringify({publication: data.publication, security: data.security}, null, 2))}</pre></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Redação, revisão e IA</h2></div><pre class="code-block">${escapeHtml(JSON.stringify({writing: data.writing, review: data.review, images: data.images, aiLimits: data.aiLimits, schedules: data.schedules}, null, 2))}</pre></section>`;
  },

  async audit() {
    const {data} = await api('/api/audit?limit=100');
    root.innerHTML = `<div class="page-head"><div><p>Registro de operações administrativas. Segredos são removidos antes da gravação.</p></div></div>
      ${data.length ? `<div class="table-wrap"><table><thead><tr><th>Data</th><th>Ação</th><th>Usuário</th><th>Alvo</th><th>Detalhes</th></tr></thead><tbody>
        ${data.map((item) => `<tr><td>${formatDate(item.at)}</td><td>${escapeHtml(item.action)}</td><td>${escapeHtml(item.user_id || 'bootstrap')}</td><td>${escapeHtml(item.target_type || '—')} ${escapeHtml(item.target_id || '')}</td><td><span class="muted">${escapeHtml(JSON.stringify(item.details))}</span></td></tr>`).join('')}
      </tbody></table></div>` : empty('Nenhuma operação administrativa registrada.')}`;
  },
};

async function openRadarDetail(id) {
  const {data} = await api(`/api/radar/${id}`);
  openDrawer(`
    <div class="drawer-head"><div><p class="eyebrow">Radar</p><h2>${escapeHtml(data.title)}</h2>${badge(data.status)}</div><button class="icon-button" data-action="close-drawer" aria-label="Fechar">×</button></div>
    <div class="drawer-body">
      <section class="detail-section"><h3>Avaliação</h3><dl class="detail-list"><dt>Score</dt><dd>${escapeHtml(data.score)}</dd><dt>Prioridade</dt><dd>${escapeHtml(data.assessment.priority || '—')}</dd><dt>Editorial</dt><dd>${escapeHtml(data.assessment.editorial?.score ?? '—')}</dd><dt>Tendências</dt><dd>${escapeHtml(data.assessment.trends?.score ?? '—')}</dd><dt>Motivo</dt><dd>${escapeHtml(data.reason || data.assessment.classificationReason || '—')}</dd></dl></section>
      <section class="detail-section"><h3>Fontes e sinais</h3><div class="event-list">${data.signals.map((signal) => `<div class="event-item"><strong>${escapeHtml(signal.provider || signal.organization)}</strong><p>${escapeHtml(signal.url || signal.feedUrl || 'URL indisponível')}<br>${formatDate(signal.observedAt)} · ${escapeHtml(signal.region || '—')}</p></div>`).join('')}</div></section>
      <section class="detail-section"><h3>Histórico</h3><pre class="code-block">${escapeHtml(JSON.stringify(data.history, null, 2))}</pre></section>
      <div class="form-actions"><button class="secondary" data-action="radar-select" data-id="${data.id}">Selecionar</button><button class="ghost" data-action="radar-dismiss" data-id="${data.id}">Descartar</button><button class="ghost" data-action="radar-reassess" data-id="${data.id}">Reavaliar ranking</button></div>
    </div>`);
}

async function openArticleDetail(id) {
  if (!id?.startsWith('pauta-')) {
    showToast('Este registro não possui vínculo editável com o newsroom.', 'error');
    return;
  }
  const {data} = await api(`/api/articles/${id}`);
  const draft = data.draft;
  openDrawer(`
    <div class="drawer-head"><div><p class="eyebrow">Redação</p><h2>${escapeHtml(data.title)}</h2><div>${badge(data.status)} ${data.editorial ? badge(data.editorial.state) : ''}</div></div><button class="icon-button" data-action="close-drawer" aria-label="Fechar">×</button></div>
    <div class="drawer-body">
      <section class="detail-section"><h3>Metadados</h3><dl class="detail-list"><dt>Editoria</dt><dd>${escapeHtml(data.category)}</dd><dt>Registro editorial</dt><dd>${escapeHtml(data.editorialId || '—')}</dd><dt>Qualidade</dt><dd>${data.quality ? `${data.quality.score} (${data.quality.coverage}% cobertura)` : 'Indisponível'}</dd><dt>Revisão</dt><dd>${escapeHtml(data.review?.latest?.status || 'Sem revisão')}</dd><dt>Verificação</dt><dd>${data.verification ? data.verification.valid ? 'Aprovada' : 'Bloqueada' : 'Pendente'}</dd><dt>Aprovação</dt><dd>${data.editorial?.approval ? 'Humana registrada' : data.editorial?.policyAuthorization ? 'Política isolada' : 'Não realizada'}</dd></dl></section>
      ${draft ? `<section class="detail-section"><h3>Edição segura</h3><form data-form="article-edit" data-id="${data.topicId}"><label>Título</label><input name="title" maxlength="180" value="${escapeHtml(draft.title)}" required><label>Resumo</label><textarea name="summary" maxlength="500" required>${escapeHtml(draft.summary)}</textarea><label>Motivo da revisão</label><input name="reason" minlength="5" required><p class="muted">Alterações reutilizam a revisão controlada do newsroom e invalidam validação/aprovação anteriores quando aplicável.</p><div class="form-actions"><button class="primary" type="submit">Salvar revisão</button></div></form></section>` : '<div class="notice warning">Rascunho não editável nesta central.</div>'}
      <section class="detail-section"><h3>Validação determinística</h3><p class="muted">Reutiliza os validadores existentes. Não aprova nem publica.</p><button class="secondary" data-action="article-verify" data-id="${data.topicId}">Executar validação</button></section>
      ${['validated','approved'].includes(data.editorial?.state) ? `<section class="detail-section"><h3>Prévia privada</h3><p class="muted">O build será gravado em reports/evidence/latest/admin-preview, sem integrar public/.</p><button class="secondary" data-action="article-preview" data-id="${data.topicId}">Gerar prévia isolada</button></section>` : ''}
      <section class="detail-section"><h3>Conteúdo</h3><pre class="code-block">${escapeHtml((draft?.sections || []).map((section) => `${section.title}\n${section.paragraphs.join('\n')}`).join('\n\n') || 'Conteúdo indisponível')}</pre></section>
      <section class="detail-section"><h3>Claims e evidências</h3><pre class="code-block">${escapeHtml(JSON.stringify({claims: data.claims, evidence: data.evidence}, null, 2))}</pre></section>
      <section class="detail-section"><h3>Fontes</h3><div class="event-list">${data.sources.map((source) => `<div class="event-item"><strong>${escapeHtml(source.organization)}</strong><p>${escapeHtml(source.title || source.finalUrl)}<br>${formatDate(source.checkedAt)}</p></div>`).join('') || '<p class="muted">Nenhuma fonte associada.</p>'}</div></section>
    </div>`);
}

function openDrawer(content) {
  closeDrawer();
  const backdrop = document.createElement('div');
  backdrop.className = 'drawer-backdrop';
  backdrop.dataset.action = 'close-drawer';
  const drawer = document.createElement('aside');
  drawer.className = 'drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.innerHTML = content;
  document.body.append(backdrop, drawer);
  drawer.querySelector('[data-action="close-drawer"]')?.focus();
}

function closeDrawer() {
  document.querySelectorAll('.drawer, .drawer-backdrop').forEach((element) => element.remove());
}

async function action(name, element) {
  const id = element.dataset.id;
  if (name === 'refresh') return navigate(state.view);
  if (name === 'radar-detail') return openRadarDetail(id);
  if (name === 'article-detail') return openArticleDetail(id);
  if (name === 'article-preview') {
    if (!confirm('Gerar prévia privada isolada desta matéria?')) return;
    const {data} = await api(`/api/articles/${id}/preview`, {method: 'POST', body: {}});
    showToast('Prévia privada gerada sem publicação.');
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Prévia isolada</p><h2>Matéria renderizada</h2></div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><div class="notice info">Diretório privado; nenhuma publicação foi realizada.</div><pre class="code-block">${escapeHtml(JSON.stringify(data, null, 2))}</pre></div>`);
    return;
  }
  if (name === 'article-verify') {
    if (!confirm('Executar os validadores existentes sem aprovar ou publicar?')) return;
    const {data} = await api(`/api/articles/${id}/verify`, {method: 'POST', body: {}});
    showToast('Validação determinística executada.');
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Validação</p><h2>Resultado determinístico</h2></div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><div class="notice info">Nenhuma aprovação ou publicação foi realizada.</div><pre class="code-block">${escapeHtml(JSON.stringify(data, null, 2))}</pre></div>`);
    return;
  }
  if (name === 'radar-select' || name === 'radar-dismiss') {
    const dismissing = name === 'radar-dismiss';
    let reason = 'Seleção editorial pelo painel administrativo.';
    if (dismissing) {
      reason = prompt('Motivo do descarte (mínimo 5 caracteres):') || '';
      if (!reason.trim()) return;
    }
    if (!confirm(dismissing ? 'Confirmar o descarte desta pauta?' : 'Selecionar esta pauta para a fila editorial?')) return;
    await api(`/api/radar/${id}/${dismissing ? 'dismiss' : 'select'}`, {method: 'POST', body: {reason}});
    showToast(dismissing ? 'Pauta descartada com histórico.' : 'Pauta selecionada.');
    closeDrawer();
    return navigate('radar');
  }
  if (name === 'radar-reassess') {
    if (!confirm('Reavaliar o ranking com as regras existentes? A operação será auditada.')) return;
    await api(`/api/radar/${id}/reassess`, {method: 'POST', body: {reason: 'Reavaliação pelo painel administrativo.'}});
    showToast('Ranking reavaliado pelas regras existentes.');
    closeDrawer();
    return navigate('radar');
  }
  if (name === 'automation-plan') {
    const {data} = await api('/api/automation/actions', {method: 'POST', body: {action: 'simulate'}});
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Simulação</p><h2>Planejamento</h2></div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><div class="notice info">Simulação sem chamadas externas e sem alterações persistentes.</div><pre class="code-block">${escapeHtml(JSON.stringify(data, null, 2))}</pre></div>`);
    return;
  }
  if (name === 'automation-job') {
    const {data} = await api('/api/automation');
    const job = data.jobs.find((item) => item.id === id);
    if (!job) {
      showToast('Job não encontrado.', 'error');
      return;
    }
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Automação</p><h2>${escapeHtml(job.id)}</h2>${badge(job.status)}</div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><dl class="detail-list"><dt>Pauta</dt><dd>${escapeHtml(job.topicId || '—')}</dd><dt>Etapa</dt><dd>${escapeHtml(job.stage || '—')}</dd><dt>Tentativas</dt><dd>${escapeHtml(job.attempts)}</dd><dt>Erro</dt><dd>${escapeHtml(job.error?.message || '—')}</dd><dt>Retomada real</dt><dd>Bloqueada; somente inspeção e simulação</dd></dl><h3>Etapas</h3><pre class="code-block">${escapeHtml(JSON.stringify(job.steps, null, 2))}</pre></div>`);
    return;
  }
  if (name === 'automation-pause') {
    const reason = prompt('Motivo da pausa (mínimo 5 caracteres):');
    if (!reason) return;
    if (!confirm('Confirmar pausa emergencial da automação?')) return;
    await api('/api/automation/actions', {method: 'POST', body: {action: 'pause', reason}});
    showToast('Automação pausada e operação auditada.');
    return navigate('automation');
  }
  if (name === 'close-drawer') closeDrawer();
  if (name === 'radar-page') {
    state.queries.radar = {...state.queries.radar, page: element.dataset.page};
    return navigate('radar');
  }
  if (name === 'articles-page') {
    state.queries.articles = {...state.queries.articles, page: element.dataset.page};
    return navigate('articles');
  }
  if (name === 'publications-page') {
    state.queries.publications = {...state.queries.publications, page: element.dataset.page};
    return navigate('publications');
  }
}

async function submitForm(form) {
  const type = form.dataset.form;
  const values = Object.fromEntries(new FormData(form));
  if (type === 'radar-filter') {
    state.queries.radar = {...values, page: 1};
    return navigate('radar');
  }
  if (type === 'article-filter') {
    state.queries.articles = {...values, page: 1};
    return navigate('articles');
  }
  if (type === 'publication-filter') {
    state.queries.publications = {...values, page: 1};
    return navigate('publications');
  }
  if (type === 'article-edit') {
    if (!confirm('Salvar a revisão? A aprovação anterior será invalidada quando aplicável.')) return;
    await api(`/api/articles/${form.dataset.id}`, {method: 'PUT', body: values});
    showToast('Revisão salva com histórico editorial.');
    closeDrawer();
    return navigate('articles');
  }
  if (type === 'setting') {
    if (!confirm('Confirmar a alteração desta configuração? A operação será auditada.')) return;
    await api('/api/settings', {method: 'PUT', body: {key: form.dataset.key, value: Number(values.value)}});
    showToast('Configuração atualizada e auditada.');
    return navigate('settings');
  }
}

document.querySelector('#login-form').addEventListener('submit', login);
document.querySelector('#logout').addEventListener('click', logout);
document.querySelector('#theme-toggle').addEventListener('click', () => setTheme(state.theme === 'dark' ? 'light' : 'dark'));
document.querySelector('#open-nav').addEventListener('click', () => {
  document.querySelector('#sidebar').classList.add('open');
  document.querySelector('#nav-backdrop').classList.add('show');
});
document.querySelector('#close-nav').addEventListener('click', closeMobileNav);
document.querySelector('#nav-backdrop').addEventListener('click', closeMobileNav);
document.querySelector('#main-nav').addEventListener('click', (event) => {
  const button = event.target.closest('[data-view]');
  if (button) navigate(button.dataset.view);
});
root.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  try {
    await action(target.dataset.action, target);
  } catch (error) {
    showToast(error.message, 'error');
  }
});
root.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await submitForm(event.currentTarget);
  } catch (error) {
    showToast(error.message, 'error');
  }
});
document.body.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  if (target.dataset.action === 'close-drawer') return closeDrawer();
  if (!root.contains(target)) {
    try {
      await action(target.dataset.action, target);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }
});
document.body.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form="article-edit"]');
  if (!form) return;
  event.preventDefault();
  try {
    await submitForm(form);
  } catch (error) {
    showToast(error.message, 'error');
  }
});

setTheme(state.theme);
verifySession();
