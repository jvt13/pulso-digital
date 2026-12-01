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

const labels = {
  new: 'Nova',
  queued: 'Na fila',
  deferred: 'Adiada',
  dismissed: 'Descartada',
  imported: 'Importada',
  validated: 'Validada',
  approved: 'Aprovada',
  published: 'Publicada',
  rejected: 'Rejeitada',
  failed: 'Falhou',
  blocked: 'Bloqueada',
  completed: 'Concluída',
  running: 'Em execução',
  pending: 'Pendente',
  active: 'Ativa',
  expired: 'Expirada',
  revoked: 'Revogada',
  stopped: 'Interrompida',
  'not-configured': 'Não configurada',
  unverified: 'Não comprovada',
  'draft-generated': 'Rascunho gerado',
  'review-required': 'Revisão necessária',
  'image-pending': 'Imagem pendente',
  'ready-to-import': 'Pronta para importar',
  'awaiting-human-approval': 'Aguardando aprovação humana',
  'queued-for-human-approval': 'Aguardando aprovação humana',
  'ready-for-manual-publish': 'Pronta para publicação manual',
  'simulation-eligible': 'Elegível em simulação',
  'simulation-human-approval-required': 'Simulação exige aprovação humana',
  research: 'Pesquisa',
  write: 'Redação',
  verify: 'Validação determinística',
  review: 'Revisão semântica',
  image: 'Imagem',
  import: 'Importação editorial',
  eligibility: 'Elegibilidade',
  publication: 'Publicação',
  'publication-policy': 'Política de publicação',
  'automatic-approval': 'Aprovação automatizada',
  'editorial-validation': 'Validação editorial',
  'retry-queued': 'Reenfileirada para sandbox',
  'published-sandbox': 'Publicada em sandbox',
  tecnologia: 'Tecnologia',
  ia: 'Inteligência artificial',
  games: 'Games',
  espaco: 'Espaço',
  tendencias: 'Tendências',
  health: 'Saúde do sistema',
  radar: 'Radar',
  selection: 'Seleção editorial',
  backup: 'Backup',
};

const actionLabels = {
  login: 'Login realizado',
  logout: 'Sessão encerrada',
  'admin-user-created': 'Credencial administrativa criada',
  'radar-select': 'Pauta selecionada',
  'radar-dismiss': 'Pauta descartada',
  'radar-reassess': 'Radar reavaliado',
  'article-revise': 'Redação revisada',
  'article-private-preview': 'Prévia privada gerada',
  'article-verify': 'Validação executada',
  'automation-pause': 'Automação pausada',
  'automation-simulate': 'Planejamento simulado',
  'automation-retry': 'Job reenfileirado em sandbox',
  'setting-update': 'Configuração atualizada',
  'password-changed': 'Senha administrativa alterada',
  'sessions-revoked-all': 'Sessões revogadas',
  'supervision-authorize': 'Autorização supervisionada criada',
  'supervision-stop': 'Execução supervisionada interrompida',
  'supervision-revoke': 'Autorização supervisionada revogada',
  health: 'Monitoramento executado',
};

function label(value) {
  if (String(value || '').startsWith('legacy-')) return `Legado: ${String(value).slice(7)}`;
  return labels[value] || value || 'Indisponível';
}

function compactIdentifier(value) {
  const text = String(value || '');
  return text.length > 36 ? `${text.slice(0, 15)}…${text.slice(-8)}` : text;
}

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function blockedReasons(item) {
  const values = item.blockers || item.error?.details?.map?.((entry) => entry.code) || [];
  return values.length ? values.map((value) => label(value)).join(' · ') : 'Nenhum bloqueio registrado';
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
            <dt>Próxima execução</dt><dd>${data.automation.waitingForResume ? 'Aguarda retomada manual' : formatDate(data.automation.nextRunAt)}</dd>
            <dt>Última execução</dt><dd>${formatDate(data.automation.lastRunAt)}</dd>
            <dt>IA</dt><dd>${data.ai.enabled ? 'Habilitada' : 'Desativada'} · ${escapeHtml(data.ai.provider)} / ${escapeHtml(data.ai.model)}</dd>
            <dt>Revisão</dt><dd>${escapeHtml(data.ai.reviewProvider)}</dd>
            <dt>Aprovação automática</dt><dd>Bloqueada</dd>
            <dt>Publicação automática</dt><dd>Bloqueada</dd>
            <dt>Último backup</dt><dd>${data.lastBackup ? `${escapeHtml(compactIdentifier(data.lastBackup.archive))} · ${formatDate(data.lastBackup.createdAt)}` : 'Nenhum backup local encontrado'}</dd>
          </dl>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Últimas atividades</h2><span class="muted">${formatDate(data.generatedAt)}</span></div>
          <div class="activity-list">${data.recentActivity.length ? data.recentActivity.map((item) => `
            <div class="activity-item"><strong>${escapeHtml(item.actionLabel || actionLabels[item.action] || item.action)}</strong><p>${escapeHtml(item.namespace || compactIdentifier(item.entityId) || 'Sistema')} · ${formatDate(item.at)}</p></div>
          `).join('') : '<p class="muted">Nenhuma atividade operacional recente.</p>'}</div>
        </section>
      </div>`;
  },

  async radar() {
    const query = state.queries.radar || {};
    const {data} = await api(`/api/radar?${new URLSearchParams(query)}`);
    const actions = (item) => (item.allowedActions || []).map((name) => {
      if (name === 'select') return `<button class="secondary compact" data-action="radar-select" data-id="${item.id}">Selecionar</button>`;
      if (name === 'dismiss') return `<button class="ghost compact" data-action="radar-dismiss" data-id="${item.id}">Descartar</button>`;
      return `<button class="ghost compact" data-action="radar-reassess" data-id="${item.id}">Reavaliar</button>`;
    }).join('');
    root.innerHTML = `
      <div class="page-head"><div><p>Pautas lidas do radar existente. Consultas externas continuam bloqueadas.</p></div><span class="badge warning">Coleta externa bloqueada</span></div>
      <form class="toolbar" data-form="radar-filter">
        <input type="search" name="q" placeholder="Pesquisar título ou ID" value="${escapeHtml(query.q || '')}">
        <select name="category"><option value="">Todas as editorias</option>${data.filters.categories.map((item) => `<option value="${escapeHtml(item)}" ${query.category === item ? 'selected' : ''}>${escapeHtml(label(item))}</option>`).join('')}</select>
        <select name="status"><option value="">Todos os estados</option>${data.filters.statuses.map((item) => `<option value="${escapeHtml(item)}" ${query.status === item ? 'selected' : ''}>${escapeHtml(label(item))}</option>`).join('')}</select>
        <select name="source"><option value="">Todas as origens</option>${(data.filters.origins || []).map((item) => `<option value="${escapeHtml(item)}" ${query.source === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <input type="date" name="from" value="${escapeHtml(query.from || '')}" aria-label="Data inicial">
        <input type="date" name="to" value="${escapeHtml(query.to || '')}" aria-label="Data final">
        <button class="primary compact" type="submit">Filtrar</button>
      </form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Pauta</th><th>Editoria</th><th>Score</th><th>Status</th><th>Última observação</th><th>Ações</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr class="clickable-row" data-action="radar-detail" data-id="${item.id}">
          <td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(item.sources.join(' · ') || item.id)}</span></td>
          <td>${escapeHtml(item.categoryLabel || label(item.category))}</td>
          <td>${escapeHtml(item.editorialScore ?? item.score ?? '—')}</td>
          <td>${badge(item.status, item.statusLabel || label(item.status))}</td>
          <td>${formatDate(item.lastSeenAt)}</td>
          <td><div class="table-actions">${actions(item)}</div></td>
        </tr>`).join('')}</tbody></table></div>${pager(data, 'radar-page')}` : empty('Nenhuma pauta atende aos filtros.')}`;
  },

  async articles() {
    const query = state.queries.articles || {};
    const {data} = await api(`/api/articles?${new URLSearchParams(query)}`);
    root.innerHTML = `
      <div class="page-head"><div><p>Matérias em preparação e registros do motor editorial existente.</p></div><span class="badge warning">${escapeHtml(label(data.publicationMode || 'manual'))} · aprovação rastreada</span></div>
      <form class="toolbar" data-form="article-filter">
        <input type="search" name="q" placeholder="Pesquisar título ou ID" value="${escapeHtml(query.q || '')}">
        <select name="state"><option value="">Todos os estados</option>${data.filters.states.map((item) => `<option ${query.state === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <select name="category"><option value="">Todas as editorias</option>${['tecnologia','ia','games','espaco','tendencias'].map((item) => `<option ${query.category === item ? 'selected' : ''}>${item}</option>`).join('')}</select>
        <button class="primary compact" type="submit">Filtrar</button>
      </form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Título</th><th>Editoria</th><th>Estado</th><th>Qualidade</th><th>Revisão</th><th>Risco</th><th>Elegibilidade</th><th>Atualização</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr class="clickable-row" data-action="article-detail" data-id="${item.topicId || item.editorialId}">
          <td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(compactIdentifier(item.editorialId))}</span>${(item.blockers || []).length ? `<br><span class="muted">${escapeHtml(item.blockers.slice(0, 3).join(' · '))}</span>` : ''}</td>
          <td>${escapeHtml(item.categoryLabel || label(item.category))}</td>
          <td>${badge(item.state, item.stateLabel || label(item.state))}</td>
          <td>${item.qualityScore == null ? '—' : `${escapeHtml(item.qualityScore)}<br><span class="muted">${escapeHtml(item.evidenceCoverage ?? '—')}% cobertura</span>`}</td>
          <td>${badge(item.reviewResult || item.reviewStatus || 'pending', item.reviewStatusLabel ? `${item.reviewStatusLabel}${item.reviewResult ? ` · ${item.reviewResult}` : ''}` : label(item.reviewStatus || 'pending'))}<br><span class="muted">${item.reviewStale ? 'Revisão desatualizada' : 'Vinculada ao conteúdo atual'}</span></td>
          <td>${badge(item.riskLevel || 'unknown', label(item.riskLevel || 'unknown'))}</td>
          <td>${escapeHtml(item.eligibilityLabel || label(item.eligibilityStatus))}<br><span class="muted">${item.approval ? 'Aprovação humana' : item.policyAuthorization ? 'Política isolada' : 'Sem aprovação final'}</span></td>
          <td>${formatDate(item.updatedAt)}</td>
        </tr>`).join('')}</tbody></table></div>${pager(data, 'articles-page')}` : empty('Nenhuma matéria em preparação.')}`;
  },

  async images() {
    const {data} = await api('/api/images');
    const groups = Object.values(data.reduce((result, image) => {
      const key = image.topicId || image.articleTitle;
      result[key] ||= {topicId: image.topicId, title: image.articleTitle, status: image.status, rights: image.rights, variants: []};
      result[key].variants.push(image);
      return result;
    }, {}));
    root.innerHTML = `<div class="page-head"><div><p>Assets privados associados ao acervo editorial. Caminhos internos não são expostos.</p></div><span class="badge">${data.length} assets</span></div>
      ${groups.length ? `<div class="image-grid">${groups.map((group) => { const image = group.variants[0]; const rightsApproved = Boolean(group.rights?.license && group.rights?.authorizationBasis && group.rights?.credit); return `<article class="image-card ${group.status === 'image-pending' ? 'pending' : ''}">
        <img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.rights?.alt || image.articleTitle)}" loading="lazy">
        <div class="image-card-body"><h3>${escapeHtml(group.title)}</h3><p>${group.variants.length} variante(s) · ${formatBytes(group.variants.reduce((total, item) => total + Number(item.bytes || 0), 0))}</p>
        ${badge(group.status, label(group.status))} ${rightsApproved ? '<span class="badge ok">Direitos documentados</span>' : '<span class="badge warning">Direitos requerem revisão</span>'}
        <p>${escapeHtml(group.rights?.caption || group.rights?.alt || 'Manifesto não associado')}</p>
        <details><summary>Variantes e créditos</summary><dl class="detail-list"><dt>Origem</dt><dd>${escapeHtml(group.rights?.rightsType || group.rights?.sourceUrl || 'Não informada')}</dd><dt>Licença</dt><dd>${escapeHtml(group.rights?.license || 'Não registrada')}</dd><dt>Crédito</dt><dd>${escapeHtml(group.rights?.credit || 'Não registrado')}</dd>${group.variants.map((variant) => `<dt>${escapeHtml(variant.name)}</dt><dd>${escapeHtml(variant.mediaType)} · ${formatBytes(variant.bytes)}</dd>`).join('')}</dl></details></div>
      </article>`; }).join('')}</div>` : empty('Nenhuma imagem operacional encontrada.')}`;
  },

  async publications() {
    const query = state.queries.publications || {};
    const {data} = await api(`/api/publications?${new URLSearchParams(query)}`);
    root.innerHTML = `<div class="page-head"><div><p>Catálogo publicado existente. Nenhuma alteração real será feita por esta interface.</p></div><span class="badge warning">Somente leitura</span></div>
      <form class="toolbar" data-form="publication-filter"><input type="search" name="q" value="${escapeHtml(query.q || '')}" placeholder="Pesquisar título"><select name="category"><option value="">Todas as editorias</option>${['tecnologia','ia','games','espaco','tendencias'].map((item) => `<option value="${item}" ${query.category === item ? 'selected' : ''}>${label(item)}</option>`).join('')}</select><input type="date" name="from" value="${escapeHtml(query.from || '')}" aria-label="Data inicial"><input type="date" name="to" value="${escapeHtml(query.to || '')}" aria-label="Data final"><button class="primary compact" type="submit">Filtrar</button></form>
      ${data.items.length ? `<div class="table-wrap"><table><thead><tr><th>Título</th><th>Editoria</th><th>Publicação</th><th>Origem</th><th>Disponibilidade</th><th>Link</th><th>Estado</th></tr></thead><tbody>
        ${data.items.map((item) => `<tr><td><strong>${escapeHtml(item.title)}</strong><br><span class="muted">${escapeHtml(item.slug)}</span></td><td>${escapeHtml(label(item.category))}</td><td>${formatDate(item.publishedAt)}</td><td>${escapeHtml(item.authorizationType === 'policy-automated' ? 'Automatizada em sandbox' : item.authorizationType === 'human' ? 'Manual' : 'Não comprovada')}</td><td>Local registrada<br><span class="muted">Remoto não verificado</span></td><td><a href="${escapeHtml(item.seo.canonical)}" target="_blank" rel="noopener noreferrer">Abrir matéria</a></td><td>${badge(item.state, label(item.state))}</td></tr>`).join('')}
      </tbody></table></div>${pager(data, 'publications-page')}` : empty('Nenhuma publicação encontrada.')}`;
  },

  async automation() {
    const [{data}, {data: supervision}] = await Promise.all([api('/api/automation'), api('/api/supervision')]);
    state.supervision = supervision;
    const status = data.status;
    root.innerHTML = `
      <div class="page-head"><div><p>Controle integrado ao orquestrador. Ações reais e com custo permanecem bloqueadas.</p></div>
        <div class="table-actions"><button class="secondary compact" data-action="automation-plan">Simular planejamento</button><button class="danger compact" data-action="automation-pause" ${status.paused ? 'disabled' : ''}>Pausar automação</button></div>
      </div>
      <section class="cards-grid">${metric('Estado', status.paused ? 'Pausada' : 'Não pausada', 'Controle explícito')}${metric('Próxima execução', status.paused ? 'Aguarda retomada' : formatDate(status.nextRunAt), 'Horário local do operador')}${metric('Jobs abertos', status.jobs.open, 'Fila atual')}${metric('Falhas', status.jobs.failed, 'Histórico', status.jobs.failed ? 'alert' : 'good')}${metric('Bloqueios', status.jobs.blocked, 'Intervenção necessária', status.jobs.blocked ? 'alert' : 'good')}</section>
      <section class="panel"><div class="panel-head"><div><h2>Homologação real supervisionada</h2><p class="muted">Preparação da fase A; chamadas e publicação pública permanecem bloqueadas.</p></div>${badge(supervision.enabled ? 'warning' : 'ok', supervision.enabled ? 'HABILITÁVEL' : 'BLOQUEADA')}</div>
        <div class="split-grid">
          <div><h3>Provedores</h3><dl class="detail-list"><dt>Groq</dt><dd>${escapeHtml(supervision.providers.groq.model)} · credencial ${supervision.providers.groq.credentialConfigured ? 'configurada' : 'ausente'} · validação ${escapeHtml(supervision.providers.groq.validity)} · cota ${escapeHtml(supervision.providers.groq.quota)}</dd><dt>Gemini</dt><dd>${escapeHtml(supervision.providers.gemini.model)} · credencial ${supervision.providers.gemini.credentialConfigured ? 'configurada' : 'ausente'} · validação ${escapeHtml(supervision.providers.gemini.validity)} · cota ${escapeHtml(supervision.providers.gemini.quota)}</dd></dl></div>
          <div><h3>Autorização</h3><dl class="detail-list"><dt>Status</dt><dd>${escapeHtml(label(supervision.authorization?.status || 'not-configured'))}</dd><dt>Expira</dt><dd>${formatDate(supervision.authorization?.expiresAt)}</dd><dt>Pauta</dt><dd>${escapeHtml(compactIdentifier(supervision.authorization?.topicId) || 'A definir')}</dd><dt>Limites</dt><dd>${supervision.policy.maxTopics} pauta · ${supervision.policy.maxWriteCalls} redações · ${supervision.policy.maxReviewCalls} revisões · ${formatNumber(supervision.policy.maxTokens)} tokens</dd></dl></div>
        </div>
        <div class="notice ${supervision.enabled ? '' : 'info'}">${supervision.enabled ? 'Controles disponíveis somente para raiz explicitamente habilitada.' : 'A execução real está bloqueada nesta raiz. A fase B exige autorização posterior do operador e nova validação.'}</div>
        <div class="form-actions"><button class="primary" data-action="supervision-execute" ${supervision.controls.startEnabled ? '' : 'disabled'}>Iniciar execução supervisionada</button><button class="secondary" data-action="supervision-authorize" ${supervision.controls.authorizeEnabled ? '' : 'disabled'}>Preparar autorização</button><button class="danger" data-action="supervision-stop" ${supervision.controls.stopEnabled ? '' : 'disabled'}>Interromper novas chamadas</button><button class="ghost" data-action="supervision-revoke" ${supervision.controls.revokeEnabled ? '' : 'disabled'}>Revogar autorização</button></div>
      </section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Agendamentos</h2></div><div class="table-wrap"><table><thead><tr><th>Atividade</th><th>Próxima</th><th>Última</th><th>Resultado</th></tr></thead><tbody>
          ${status.schedules.map((schedule) => `<tr><td>${escapeHtml(label(schedule.activity))}</td><td>${status.paused ? 'Aguarda retomada' : formatDate(schedule.nextRunAt)}</td><td>${formatDate(schedule.lastRunAt)}</td><td>${badge(schedule.lastStatus || 'pending', label(schedule.lastStatus || 'pending'))}</td></tr>`).join('')}
        </tbody></table></div></section>
        <section class="panel"><div class="panel-head"><h2>Limites</h2></div><dl class="detail-list"><dt>Matérias/dia</dt><dd>${status.limits.maxArticlesPerDay}</dd><dt>Tokens/dia</dt><dd>${formatNumber(status.limits.maxDailyTokens)}</dd><dt>Gasto mensal</dt><dd>US$ ${status.limits.maxMonthlySpendUsd}</dd><dt>Chamadas simultâneas</dt><dd>${status.limits.maxConcurrentAiRequests}</dd><dt>Retomada real</dt><dd>Bloqueada nesta versão</dd></dl><div class="notice">${escapeHtml(data.controls.reason)}</div></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Jobs recentes</h2><span class="muted">Títulos, tentativas e recuperação em sandbox</span></div>${data.jobs.length ? `<div class="table-wrap"><table><thead><tr><th>Pauta</th><th>Etapa</th><th>Status</th><th>Tentativas</th><th>Próxima tentativa</th><th>Motivo</th><th>Ações</th></tr></thead><tbody>
        ${data.jobs.slice(0, 50).map((job) => `<tr class="clickable-row" data-action="automation-job" data-id="${escapeHtml(job.id)}"><td><strong>${escapeHtml(job.topicTitle || compactIdentifier(job.topicId))}</strong><br><span class="muted">${escapeHtml(compactIdentifier(job.id))}</span></td><td>${escapeHtml(job.stageLabel || label(job.stage))}</td><td>${badge(job.status, job.statusLabel || label(job.status))}</td><td>${escapeHtml(job.attempts ?? 0)} / ${escapeHtml(job.maxAttempts ?? '—')} <span class="muted">(${escapeHtml(job.attemptsRemaining ?? '—')} restantes)</span></td><td>${formatDate(job.nextAttemptAt)}</td><td>${escapeHtml(job.failureReason || '—')}</td><td>${job.retryable ? `<button class="secondary compact" data-action="automation-retry" data-id="${escapeHtml(job.id)}">Reprocessar em sandbox</button>` : `<span class="muted">${escapeHtml(job.retryBlockedReason || 'Reprocessamento indisponível')}</span>`}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Nenhum job registrado.</p>'}</section>
      <section class="panel"><div class="panel-head"><h2>Eventos recentes</h2></div><div class="event-list">${data.events.slice(0, 30).map((event) => `<div class="event-item"><span class="event-meta">${formatDate(event.at)} · ${escapeHtml(event.type)} · ${escapeHtml(event.severity)}</span><p>${escapeHtml(event.message)}</p></div>`).join('') || '<p class="muted">Sem eventos.</p>'}</div></section>`;
  },

  async ai() {
    const query = state.queries.ai || {};
    const {data} = await api(`/api/ai?${new URLSearchParams(query)}`);
    if (!data.available) {
      root.innerHTML = `<div class="notice danger">Consumo de IA indisponível: ${escapeHtml(data.reason)}</div>`;
      return;
    }
    root.innerHTML = `
      <div class="page-head"><div><p>Consumo existente no banco operacional. Nenhuma chamada real é executada por esta interface.</p></div><span class="badge warning">Cota gratuita: ${escapeHtml(data.freeTierClaim)}</span></div>
      <form class="toolbar" data-form="ai-filter">
        <input type="date" name="from" value="${escapeHtml(query.from || '')}" aria-label="Data inicial">
        <input type="date" name="to" value="${escapeHtml(query.to || '')}" aria-label="Data final">
        <select name="provider"><option value="">Todos os provedores</option>${(data.filters?.providers || []).map((item) => `<option value="${escapeHtml(item)}" ${query.provider === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <select name="model"><option value="">Todos os modelos</option>${(data.filters?.models || []).map((item) => `<option value="${escapeHtml(item)}" ${query.model === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select>
        <select name="status"><option value="">Todos os estados</option>${(data.filters?.statuses || []).map((item) => `<option value="${escapeHtml(item)}" ${query.status === item ? 'selected' : ''}>${escapeHtml(label(item))}</option>`).join('')}</select>
        <button class="primary compact" type="submit">Filtrar</button>
      </form>
      <section class="cards-grid">${metric('Chamadas', data.totals.calls, 'Histórico')}${metric('Incompletas', data.totals.incomplete, 'Requerem análise', data.totals.incomplete ? 'alert' : 'good')}${metric('Reservados', data.totals.reserved, 'Estimativa')}${metric('Reais', data.totals.actual, 'Tokens medidos')}${metric('Contabilizados', data.totals.charged, 'Cobrança lógica')}</section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Provedores</h2></div><div class="table-wrap"><table><thead><tr><th>Provedor</th><th>Modelo</th><th>Função</th><th>Habilitado</th><th>Credencial</th><th>Cota</th><th>Proteção</th><th>Ação</th></tr></thead><tbody>
          ${data.providers.map((item) => `<tr><td>${escapeHtml(item.provider)}</td><td>${escapeHtml(item.model)}</td><td>${escapeHtml(item.role)}</td><td>${badge(item.enabled ? 'ok' : 'warning', item.enabled ? 'Sim' : 'Não')}</td><td>${item.credentialConfigured ? 'Configurada' : 'Ausente'}</td><td>${escapeHtml(item.quota || 'Desconhecida')}</td><td>${escapeHtml(item.health?.status || 'Não acionada')}</td><td>${item.health ? `<button class="secondary compact" data-action="provider-confirm" data-id="${escapeHtml(item.provider)}">Confirmar disponibilidade</button>` : '—'}</td></tr>`).join('')}
        </tbody></table></div><div class="notice info">${escapeHtml(data.quotaStatement)} Tokens não são convertidos em dinheiro sem tabela de preços validada.</div></section>
        <section class="panel"><div class="panel-head"><h2>Distribuição</h2></div><h3>Por etapa</h3><dl class="detail-list">${Object.entries(data.totals.byStage).map(([stage, tokens]) => `<dt>${escapeHtml(stage)}</dt><dd>${formatNumber(tokens)} tokens contabilizados</dd>`).join('') || '<dt>Etapas</dt><dd>Não informadas nos registros existentes</dd>'}</dl><h3>Por período</h3><dl class="detail-list">${Object.entries(data.totals.byPeriod || {}).map(([period, tokens]) => `<dt>${escapeHtml(period)}</dt><dd>${formatNumber(tokens)} tokens contabilizados</dd>`).join('') || '<dt>Período</dt><dd>Indisponível</dd>'}</dl></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Consumo diário</h2></div><div class="table-wrap"><table><thead><tr><th>Data</th><th>Tokens contabilizados</th></tr></thead><tbody>${(data.daily || []).map((item) => `<tr><td>${escapeHtml(item.date)}</td><td>${formatNumber(item.charged)}</td></tr>`).join('') || '<tr><td colspan="2">Sem consumo no filtro.</td></tr>'}</tbody></table></div></section>
      <section class="panel"><div class="panel-head"><h2>Chamadas recentes</h2></div><div class="table-wrap"><table><thead><tr><th>Data</th><th>Provedor</th><th>Modelo</th><th>Etapa</th><th>Job</th><th>Status</th><th>Erro</th><th>Reservado</th><th>Medido</th><th>Contabilizado</th></tr></thead><tbody>
        ${data.recentCalls.map((call) => `<tr><td>${formatDate(call.at)}</td><td>${escapeHtml(call.provider)}</td><td>${escapeHtml(call.model)}</td><td>${escapeHtml(label(call.stage))}</td><td>${escapeHtml(compactIdentifier(call.jobId) || '—')}</td><td>${badge(call.status, label(call.status))}</td><td>${escapeHtml(label(call.errorCode || '—'))}</td><td>${formatNumber(call.reserved)}</td><td>${formatNumber(call.actual)}</td><td>${formatNumber(call.charged)}</td></tr>`).join('')}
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
        <section class="panel"><div class="panel-head"><h2>Recursos</h2></div><dl class="detail-list"><dt>Host local</dt><dd>${escapeHtml(health.host)}</dd><dt>Disco livre</dt><dd>${formatBytes(health.disk.freeBytes)} (${health.disk.freePercent}%)</dd><dt>Memória disponível</dt><dd>${health.memory.totalBytes > 0 ? formatBytes(health.memory.availableBytes) : 'Informação indisponível'}</dd><dt>Swap / paginação</dt><dd>${health.memory.swapState === 'not-applicable' ? 'Não aplicável neste SO' : health.memory.swapState === 'unavailable' ? 'Coleta indisponível' : health.memory.swapTotalBytes ? formatBytes(health.memory.swapTotalBytes) : 'Ausente'}</dd><dt>Serviço</dt><dd>${health.service.active == null ? 'Não aplicável ou indisponível neste SO' : health.service.active ? 'Ativo' : 'Inativo'}</dd><dt>Certificado</dt><dd>${health.certificate.configured ? `${health.certificate.daysRemaining} dias` : 'Não configurado no ambiente local'}</dd></dl></section>
        <section class="panel"><div class="panel-head"><h2>Alertas</h2></div>${health.evaluation.findings.length ? health.evaluation.findings.map((item) => `<div class="notice ${item.severity === 'critical' ? 'danger' : ''}"><strong>${escapeHtml(item.code)}</strong><br>${escapeHtml(item.message)}</div>`).join('') : '<p class="muted">Nenhum alerta.</p>'}</section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Backup local</h2></div><dl class="detail-list"><dt>Último arquivo</dt><dd>${escapeHtml(health.backup.latestArchive || 'Nenhum')}</dd><dt>Criado em</dt><dd>${formatDate(health.backup.latestCreatedAt)}</dd><dt>Idade</dt><dd>${health.backup.ageHours == null ? 'Indisponível' : `${health.backup.ageHours} h`}</dd><dt>Cópia externa</dt><dd>${health.backup.offsiteConfirmed ? 'Confirmada' : 'Não confirmada'}</dd><dt>Simulação de retenção</dt><dd>${data.retentionSimulation?.removalCandidates?.length || 0} candidato(s); nenhuma exclusão automática</dd></dl>${(data.backups || []).length ? `<div class="table-wrap"><table><thead><tr><th>Arquivo</th><th>Versão</th><th>Commit</th><th>Criado</th><th>Tamanho</th><th>Estado</th></tr></thead><tbody>${data.backups.map((backup) => `<tr><td>${escapeHtml(compactIdentifier(backup.archive))}</td><td>${escapeHtml(backup.version || '—')}</td><td>${escapeHtml(compactIdentifier(backup.gitCommit) || '—')}</td><td>${formatDate(backup.createdAt)}</td><td>${formatBytes(backup.bytes)}</td><td>${backup.error ? badge('danger', 'Inválido') : badge('ok', 'Verificável')}</td></tr>`).join('')}</tbody></table></div>` : ''}<div class="notice info">Esta central é consultiva para backups e não executa criação, exclusão ou restauração sobre o banco ativo nesta fase.</div></section>`;
  },

  async settings() {
    const {data} = await api('/api/settings');
    root.innerHTML = `
      <div class="page-head"><div><p>${escapeHtml(data.readOnlyReason)}</p></div><span class="badge warning">Alterações auditadas</span></div>
      <section class="panel"><div class="panel-head"><h2>Configurações autorizadas</h2></div><div class="form-grid">
        ${data.editable.map((item) => `<form class="panel" data-form="setting" data-key="${escapeHtml(item.key)}"><h3>${escapeHtml(item.label)}</h3><p class="muted">${escapeHtml(item.key)}${item.type === 'number' ? ` · ${escapeHtml(item.unit || '')} · intervalo ${item.min}–${item.max}` : ' · mudança autenticada e auditada'}</p>${item.type === 'select' ? `<select name="value">${item.options.map((option) => `<option value="${escapeHtml(option.value)}" ${option.value === item.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>` : `<input type="number" name="value" min="${item.min}" max="${item.max}" value="${item.value}" required>`}<button class="primary compact" type="submit">Salvar com auditoria</button></form>`).join('')}
      </div></section>
      <section class="panel"><div class="panel-head"><div><h2>Credencial administrativa</h2><p class="muted">A troca ou revogação encerra todas as sessões atuais.</p></div></div><div class="split-grid"><form class="panel" data-form="password-change"><h3>Trocar senha</h3><label>Senha atual</label><input type="password" name="currentPassword" autocomplete="current-password" required><label>Nova senha</label><input type="password" name="newPassword" minlength="12" maxlength="200" autocomplete="new-password" required><label>Confirmar nova senha</label><input type="password" name="confirmation" minlength="12" maxlength="200" autocomplete="new-password" required><div class="form-actions"><button class="danger" type="submit">Trocar senha</button></div></form><div class="panel"><h3>Revogação global</h3><p class="muted">Encerra todas as sessões, inclusive esta, sem alterar a senha.</p><button class="secondary" data-action="revoke-all-sessions">Revogar todas as sessões</button></div></div></section>
      <div class="split-grid">
        <section class="panel"><div class="panel-head"><h2>Radar e pesquisa</h2></div><dl class="detail-list"><dt>Retenção do radar</dt><dd>${escapeHtml(data.radar.retentionDays)} dias</dd><dt>Versão de classificação</dt><dd>${escapeHtml(data.radar.classificationVersion || '—')}</dd><dt>Fontes cadastradas</dt><dd>${escapeHtml(data.radar.sourceCount ?? '—')}</dd><dt>Fontes por pauta</dt><dd>${escapeHtml(data.research.maxSourcesPerTopic)}</dd><dt>Hosts permitidos</dt><dd>${escapeHtml(data.research.allowedHostCount)}</dd><dt>Cache de pesquisa</dt><dd>${formatDate(data.research.cacheTtlMs ? new Date(Date.now() + data.research.cacheTtlMs).toISOString() : null)}</dd></dl></section>
        <section class="panel"><div class="panel-head"><h2>Segurança e publicação</h2></div><dl class="detail-list"><dt>Modo</dt><dd>${escapeHtml(label(data.publication?.mode))}</dd><dt>Simulação isolada</dt><dd>${data.publication?.autonomousSimulationOnly ? 'Obrigatória' : 'Não configurada'}</dd><dt>Publicação sandbox</dt><dd>${data.security?.sandboxPublicationEnabled ? 'Habilitada somente na cópia isolada' : 'Bloqueada'}</dd><dt>Pausa emergencial</dt><dd>${data.publication?.emergencyPause ? 'Ativa' : 'Inativa'}</dd><dt>Aprovação automática real</dt><dd>${data.security?.automaticApproval ? 'Habilitada' : 'Bloqueada'}</dd><dt>Publicação automática real</dt><dd>${data.security?.automaticPublication ? 'Habilitada' : 'Bloqueada'}</dd><dt>Painel</dt><dd>${data.security?.adminLoopbackOnly ? 'Somente loopback' : 'Revisar exposição'}</dd></dl></section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Redação, revisão e IA</h2></div><dl class="detail-list"><dt>Redator</dt><dd>${escapeHtml(data.writing?.provider || '—')} / ${escapeHtml(data.writing?.model || '—')}</dd><dt>Revisor</dt><dd>${escapeHtml(data.review?.provider || '—')} / ${escapeHtml(data.review?.model || '—')}</dd><dt>Tokens/dia</dt><dd>${formatNumber(data.aiLimits?.maxDailyTokens)}</dd><dt>Gasto mensal</dt><dd>US$ ${escapeHtml(data.aiLimits?.maxMonthlySpendUsd ?? '—')}</dd><dt>Chamadas simultâneas</dt><dd>${escapeHtml(data.aiLimits?.maxConcurrentAiRequests ?? '—')}</dd><dt>Fallback pago</dt><dd>${data.providerPolicy?.automaticPaidFallback ? 'Habilitado' : 'Bloqueado'}</dd></dl></section>
      <section class="panel"><div class="panel-head"><h2>Agendamentos e resiliência</h2></div><dl class="detail-list">${(data.schedules || []).map((schedule) => `<dt>${escapeHtml(label(schedule.activity))}</dt><dd>A cada ${formatNumber(Math.round(schedule.intervalMs / 60000))} minutos · ${schedule.enabled ? 'Ativo' : 'Desativado'}</dd>`).join('')}<dt>Tentativas por etapa</dt><dd>${escapeHtml(data.resilience?.maxStageAttempts || '—')}</dd><dt>Backoff máximo</dt><dd>${formatNumber(Math.round((data.resilience?.maxBackoffMs || 0) / 1000))} segundos</dd><dt>Circuito de provedor</dt><dd>${escapeHtml(data.resilience?.providerFailureThreshold || '—')} falhas</dd></dl></section>
      <details class="panel"><summary>Dados técnicos completos</summary><pre class="code-block">${escapeHtml(JSON.stringify({radar: data.radar, research: data.research, writing: data.writing, review: data.review, images: data.images, publication: data.publication, security: data.security, aiLimits: data.aiLimits, schedules: data.schedules, resilience: data.resilience, providerPolicy: data.providerPolicy}, null, 2))}</pre></details>`;
  },

  async audit() {
    const {data} = await api('/api/audit?limit=100');
    const query = state.queries.audit || {};
    const actions = [...new Set(data.map((item) => item.action))].sort();
    const filtered = data.filter((item) => (!query.from || String(item.at).slice(0, 10) >= query.from)
      && (!query.to || String(item.at).slice(0, 10) <= query.to)
      && (!query.action || item.action === query.action));
    root.innerHTML = `<div class="page-head"><div><p>Registro de operações administrativas. Hashes e identificadores técnicos ficam recolhidos.</p></div></div>
      <form class="toolbar" data-form="audit-filter"><input type="date" name="from" value="${escapeHtml(query.from || '')}" aria-label="Data inicial"><input type="date" name="to" value="${escapeHtml(query.to || '')}" aria-label="Data final"><select name="action"><option value="">Todas as ações</option>${actions.map((item) => `<option value="${escapeHtml(item)}" ${query.action === item ? 'selected' : ''}>${escapeHtml(actionLabels[item] || item)}</option>`).join('')}</select><button class="primary compact" type="submit">Filtrar</button></form>
      ${filtered.length ? `<div class="table-wrap"><table><thead><tr><th>Data</th><th>Ação</th><th>Operador</th><th>Alvo</th><th>Detalhes</th></tr></thead><tbody>
        ${filtered.map((item) => `<tr><td>${formatDate(item.at)}</td><td>${escapeHtml(actionLabels[item.action] || item.action)}</td><td>Administrador local</td><td>${escapeHtml(label(item.target_type) || 'Sistema')} ${escapeHtml(compactIdentifier(item.target_id))}</td><td><span class="muted">${escapeHtml(item.details?.reason || (Object.hasOwn(item.details || {}, 'newValue') ? `Alterado de ${item.details.previousValue} para ${item.details.newValue}` : item.details?.value || 'Operação registrada'))}</span><details><summary>Técnico</summary><code>${escapeHtml(JSON.stringify(item.details))}</code></details></td></tr>`).join('')}
      </tbody></table></div>` : empty('Nenhuma operação administrativa registrada para o filtro.')}`;
  },
};

async function openRadarDetail(id) {
  const {data} = await api(`/api/radar/${id}`);
  openDrawer(`
    <div class="drawer-head"><div><p class="eyebrow">Radar</p><h2>${escapeHtml(data.title)}</h2>${badge(data.status, data.statusLabel || label(data.status))}</div><button class="icon-button" data-action="close-drawer" aria-label="Fechar">×</button></div>
    <div class="drawer-body">
      <section class="detail-section"><h3>Avaliação</h3><dl class="detail-list"><dt>Score</dt><dd>${escapeHtml(data.score)}</dd><dt>Prioridade</dt><dd>${escapeHtml(data.assessment.priority || '—')}</dd><dt>Editorial</dt><dd>${escapeHtml(data.assessment.editorial?.score ?? '—')}</dd><dt>Tendências</dt><dd>${escapeHtml(data.assessment.trends?.score ?? '—')}</dd><dt>Motivo</dt><dd>${escapeHtml(data.reason || data.assessment.classificationReason || '—')}</dd></dl></section>
      <section class="detail-section"><h3>Fontes e sinais</h3><div class="event-list">${data.signals.map((signal) => `<div class="event-item"><strong>${escapeHtml(signal.provider || signal.organization)}</strong><p>${escapeHtml(signal.url || signal.feedUrl || 'URL indisponível')}<br>${formatDate(signal.observedAt)} · ${escapeHtml(signal.region || '—')}</p></div>`).join('')}</div></section>
      <section class="detail-section"><h3>Histórico</h3><pre class="code-block">${escapeHtml(JSON.stringify(data.history, null, 2))}</pre></section>
      <div class="form-actions">${(data.allowedActions || []).map((name) => name === 'select' ? `<button class="secondary" data-action="radar-select" data-id="${data.id}">Selecionar</button>` : name === 'dismiss' ? `<button class="ghost" data-action="radar-dismiss" data-id="${data.id}">Descartar</button>` : `<button class="ghost" data-action="radar-reassess" data-id="${data.id}">Reavaliar ranking</button>`).join('')}</div>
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
      <section class="detail-section"><h3>Metadados</h3><dl class="detail-list"><dt>Editoria</dt><dd>${escapeHtml(label(data.category))}</dd><dt>Registro editorial</dt><dd>${escapeHtml(compactIdentifier(data.editorialId))}</dd><dt>Qualidade</dt><dd>${data.quality ? `${escapeHtml(data.quality.score)} (${escapeHtml(data.quality.coverage)}% cobertura)` : 'Indisponível'}</dd><dt>Revisão</dt><dd>${escapeHtml(label(data.reviewStatus?.state || data.review?.latest?.status || 'pending'))}${(data.reviewStatus?.result || data.review?.latest?.result) ? ` · ${escapeHtml(data.reviewStatus?.result || data.review.latest.result)}` : ''}<br><span class="muted">${(data.reviewStatus?.stale ?? true) ? 'Revisão desatualizada' : 'Revisão vinculada ao conteúdo atual'}</span></dd><dt>Risco</dt><dd>${badge(data.risk?.level || 'unknown', label(data.risk?.level || 'unknown'))}</dd><dt>Verificação</dt><dd>${data.verification ? data.verification.valid ? 'Aprovada' : 'Bloqueada' : 'Pendente'}</dd><dt>Elegibilidade</dt><dd>${escapeHtml(label(data.eligibility?.status))}</dd><dt>Aprovação</dt><dd>${data.editorial?.approval ? 'Humana registrada' : data.editorial?.policyAuthorization ? 'Automatizada por política em sandbox' : 'Não realizada'}</dd></dl>${(data.blockers || []).length ? `<div class="notice warning"><strong>Bloqueios:</strong><br>${escapeHtml(data.blockers.join(' · '))}</div>` : ''}</section>
      ${draft ? `<section class="detail-section"><h3>Edição segura</h3><form data-form="article-edit" data-id="${data.topicId}"><label>Título</label><input name="title" maxlength="180" value="${escapeHtml(draft.title)}" required><label>Resumo</label><textarea name="summary" maxlength="500" required>${escapeHtml(draft.summary)}</textarea><label>Motivo da revisão</label><input name="reason" minlength="5" required><p class="muted">Alterações reutilizam a revisão controlada do newsroom e invalidam validação/aprovação anteriores quando aplicável.</p><div class="form-actions"><button class="primary" type="submit">Salvar revisão</button></div></form></section>` : '<div class="notice warning">Rascunho não editável nesta central.</div>'}
      <section class="detail-section"><h3>Validação determinística</h3><p class="muted">Reutiliza os validadores existentes. Não aprova nem publica.</p><button class="secondary" data-action="article-verify" data-id="${data.topicId}">Executar validação</button></section>
      ${['validated','approved'].includes(data.editorial?.state) ? `<section class="detail-section"><h3>Prévia privada</h3><p class="muted">O build será gravado em reports/evidence/latest/admin-preview, sem integrar public/.</p><button class="secondary" data-action="article-preview" data-id="${data.topicId}">Gerar prévia isolada</button></section>` : ''}
      <section class="detail-section"><h3>Conteúdo</h3><div class="article-content">${(draft?.sections || []).map((section) => `<section><h4>${escapeHtml(section.title)}</h4>${section.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</section>`).join('') || '<p class="muted">Conteúdo indisponível.</p>'}</div></section>
      <section class="detail-section"><h3>Afirmações e evidências</h3><div class="claim-list">${data.claims.map((claim, index) => `<article class="claim-card"><strong>Afirmação ${index + 1}</strong><p>${escapeHtml(claim.text)}</p><span class="muted">${escapeHtml(claim.classification || claim.nature || 'classificação indisponível')} · ${(claim.evidenceIds || []).map((evidenceId) => compactIdentifier(evidenceId)).map(escapeHtml).join(' · ') || 'sem evidência associada'}</span></article>`).join('') || '<p class="muted">Nenhuma afirmação registrada.</p>'}</div><details><summary>JSON técnico</summary><pre class="code-block">${escapeHtml(JSON.stringify({claims: data.claims, evidence: data.evidence}, null, 2))}</pre></details></section>
      <section class="detail-section"><h3>Fontes</h3><div class="event-list">${data.sources.map((source) => { const url = safeUrl(source.finalUrl); return `<div class="event-item"><strong>${escapeHtml(source.organization)}</strong><p>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title || url)}</a>` : escapeHtml(source.title || 'URL indisponível')}<br>${formatDate(source.checkedAt)}</p></div>`; }).join('') || '<p class="muted">Nenhuma fonte associada.</p>'}</div></section>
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
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Prévia isolada</p><h2>Matéria renderizada</h2></div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><div class="notice info">Prévia autenticada em diretório privado; nenhuma publicação foi realizada.</div><div class="form-actions"><a class="primary" href="${escapeHtml(data.url)}" target="_blank" rel="noopener noreferrer">Abrir prévia autenticada</a></div><pre class="code-block">${escapeHtml(JSON.stringify(data, null, 2))}</pre></div>`);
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
  if (name === 'supervision-authorize') {
    const supervision = state.supervision;
    const expires = new Date(Date.now() + supervision.policy.authorizationTtlMs).toISOString().slice(0, 16);
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Autorização temporária</p><h2>Homologação real supervisionada</h2></div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><div class="notice danger">Isto não executa chamadas. Apenas cria uma autorização temporária após todas as confirmações abaixo.</div><form data-form="supervision-authorize"><label>Pauta específica (opcional)</label><input name="topicId" maxlength="100" placeholder="pauta-..."><label>Expira em</label><input type="datetime-local" name="expiresAt" value="${escapeHtml(expires)}" required><div class="form-grid"><label><input type="checkbox" name="researchExternal"> Autorizo pesquisa externa</label><label><input type="checkbox" name="aiWrite"> Autorizo redação real</label><label><input type="checkbox" name="aiReview"> Autorizo revisão real</label><label><input type="checkbox" name="isolatedPublication"> Autorizo publicação isolada</label><label><input type="checkbox" name="freeTierConfirmed"> Gratuidade confirmada</label><label><input type="checkbox" name="billingCompatibleZeroCost"> Faturamento compatível com custo zero</label><label><input type="checkbox" name="quotasVerified"> Cotas efetivas verificadas</label><label><input type="checkbox" name="paidFallbackDisabled"> Fallback pago desabilitado</label></div><label>Confirmação literal</label><input name="confirmation" placeholder="AUTORIZAR-HOMOLOGACAO-REAL" required><label>Chave idempotente</label><input name="idempotencyKey" minlength="8" required><div class="form-actions"><button class="danger" type="submit">Criar autorização temporária</button></div></form></div>`);
    return;
  }
  if (name === 'supervision-execute') {
    if (!confirm('Iniciar a execução supervisionada? Esta ação deve permanecer bloqueada na fase A.')) return;
    await api('/api/supervision/execute', {method: 'POST', body: {}});
    showToast('Execução supervisionada iniciada.');
    return navigate('automation');
  }
  if (name === 'supervision-stop') {
    const reason = prompt('Motivo para interromper novas chamadas:');
    if (!reason?.trim()) return;
    await api('/api/supervision/stop', {method: 'POST', body: {reason}});
    showToast('Novas chamadas supervisionadas interrompidas.');
    return navigate('automation');
  }
  if (name === 'supervision-revoke') {
    const reason = prompt('Motivo da revogação da autorização:');
    if (!reason?.trim()) return;
    if (!confirm('Revogar permanentemente esta autorização?')) return;
    await api('/api/supervision/revoke', {method: 'POST', body: {reason}});
    showToast('Autorização supervisionada revogada.');
    return navigate('automation');
  }
  if (name === 'automation-job') {
    const {data} = await api('/api/automation');
    const job = data.jobs.find((item) => item.id === id);
    if (!job) {
      showToast('Job não encontrado.', 'error');
      return;
    }
    openDrawer(`<div class="drawer-head"><div><p class="eyebrow">Automação</p><h2>${escapeHtml(job.topicTitle || compactIdentifier(job.topicId))}</h2>${badge(job.status, job.statusLabel || label(job.status))}</div><button class="icon-button" data-action="close-drawer">×</button></div><div class="drawer-body"><dl class="detail-list"><dt>Job</dt><dd>${escapeHtml(compactIdentifier(job.id))}</dd><dt>Pauta</dt><dd>${escapeHtml(job.topicTitle || compactIdentifier(job.topicId))}</dd><dt>Etapa</dt><dd>${escapeHtml(job.stageLabel || label(job.stage))}</dd><dt>Tentativas</dt><dd>${escapeHtml(job.attempts)} de ${escapeHtml(job.maxAttempts)} (${escapeHtml(job.attemptsRemaining)} restantes)</dd><dt>Próxima tentativa</dt><dd>${formatDate(job.nextAttemptAt)}</dd><dt>Classificação da falha</dt><dd>${escapeHtml(job.failureClass || '—')}</dd><dt>Motivo</dt><dd>${escapeHtml(job.failureReason || '—')}</dd><dt>Exige humano</dt><dd>${job.requiresHuman ? 'Sim' : 'Não'}</dd><dt>Retomada real</dt><dd>Bloqueada; reprocessamento apenas em sandbox</dd></dl>${job.retryable ? `<div class="form-actions"><button class="secondary" data-action="automation-retry" data-id="${escapeHtml(job.id)}">Reenfileirar em sandbox</button></div>` : ''}<h3>Etapas</h3><pre class="code-block">${escapeHtml(JSON.stringify(job.steps, null, 2))}</pre><h3>Histórico de retry</h3><pre class="code-block">${escapeHtml(JSON.stringify(job.retryHistory, null, 2))}</pre></div>`);
    return;
  }
  if (name === 'automation-retry') {
    const reason = prompt('Motivo do reprocessamento em sandbox (mínimo 5 caracteres):');
    if (!reason?.trim()) return;
    if (!confirm('Reenfileirar este job apenas para sandbox? Nenhuma chamada real será iniciada.')) return;
    await api(`/api/automation/jobs/${id}/retry`, {method: 'POST', body: {reason}});
    showToast('Job reenfileirado para reprocessamento isolado.');
    closeDrawer();
    return navigate('automation');
  }
  if (name === 'provider-confirm') {
    const reason = prompt('Como a disponibilidade e a cota foram confirmadas externamente?');
    if (!reason?.trim()) return;
    if (!confirm('Rearmar este provedor localmente? Nenhuma chamada será feita agora.')) return;
    await api(`/api/ai/providers/${id}/confirm`, {method: 'POST', body: {reason}});
    showToast('Disponibilidade confirmada sem chamada externa.');
    return navigate('ai');
  }
  if (name === 'revoke-all-sessions') {
    if (!confirm('Revogar todas as sessões administrativas, inclusive esta?')) return;
    await api('/api/auth/sessions/revoke-all', {method: 'POST', body: {}});
    state.csrf = null;
    state.user = null;
    appShell.hidden = true;
    loginScreen.hidden = false;
    showToast('Todas as sessões administrativas foram revogadas.');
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
  if (type === 'ai-filter') {
    state.queries.ai = values;
    return navigate('ai');
  }
  if (type === 'audit-filter') {
    state.queries.audit = values;
    return navigate('audit');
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
    const input = form.elements.value;
    await api('/api/settings', {method: 'PUT', body: {key: form.dataset.key, value: input.type === 'number' ? Number(values.value) : values.value}});
    showToast('Configuração atualizada e auditada.');
    return navigate('settings');
  }
  if (type === 'password-change') {
    if (values.newPassword !== values.confirmation) throw new Error('A confirmação da nova senha não coincide.');
    if (!confirm('Trocar a senha e encerrar todas as sessões administrativas?')) return;
    await api('/api/auth/password-change', {method: 'POST', body: {currentPassword: values.currentPassword, newPassword: values.newPassword}});
    state.csrf = null;
    state.user = null;
    appShell.hidden = true;
    loginScreen.hidden = false;
    showToast('Senha alterada; todas as sessões foram encerradas.');
    return;
  }
  if (type === 'supervision-authorize') {
    const supervision = state.supervision;
    if (!confirm('Criar a autorização temporária? Nenhuma chamada será iniciada automaticamente.')) return;
    await api('/api/supervision/authorize', {
      method: 'POST',
      body: {
        topicId: values.topicId || null,
        expiresAt: new Date(values.expiresAt).toISOString(),
        provider: supervision.providers.groq.provider || 'groq',
        model: supervision.providers.groq.model,
        reviewProvider: supervision.providers.gemini.provider || 'gemini',
        reviewModel: supervision.providers.gemini.model,
        researchExternal: values.researchExternal === 'on',
        aiWrite: values.aiWrite === 'on',
        aiReview: values.aiReview === 'on',
        isolatedPublication: values.isolatedPublication === 'on',
        freeTierConfirmed: values.freeTierConfirmed === 'on',
        billingCompatibleZeroCost: values.billingCompatibleZeroCost === 'on',
        quotasVerified: values.quotasVerified === 'on',
        paidFallbackDisabled: values.paidFallbackDisabled === 'on',
        confirmation: values.confirmation,
        idempotencyKey: values.idempotencyKey,
        maxTopics: supervision.policy.maxTopics,
        maxWriteCalls: supervision.policy.maxWriteCalls,
        maxReviewCalls: supervision.policy.maxReviewCalls,
        maxTokens: supervision.policy.maxTokens,
      },
    });
    showToast('Autorização temporária criada sem iniciar chamadas.');
    closeDrawer();
    return navigate('automation');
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
