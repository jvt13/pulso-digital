import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {AdminStore} from '../../src/admin/store.mjs';
import {createAdminServer} from '../../src/admin/server.mjs';
import {AdminDataService} from '../../src/admin/data-service.mjs';
import {loadStorageKey} from '../../src/storage/env.mjs';
import {
  clearSessionCookie,
  hashPassword,
  parseCookies,
  sessionCookie,
  verifyPassword,
} from '../../src/admin/security.mjs';

const passwordParameters = {
  algorithm: 'scrypt',
  cost: 16384,
  blockSize: 8,
  parallelization: 1,
  keyLength: 64,
  maxMemory: 67108864,
};

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-admin-'));
  let clock = Date.parse('2026-11-30T12:00:00.000Z');
  const store = new AdminStore({
    dbPath: path.join(dir, 'admin.sqlcipher'),
    key: crypto.randomBytes(32),
    passwordParameters,
    loginWindowMs: 900000,
    loginMaxAttempts: 5,
    sessionTtlMs: 28800000,
    sessionIdleMs: 1800000,
    now: () => clock,
    ...overrides,
  });
  t.after(() => {
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  return {dir, store, advance: (ms) => { clock += ms; }};
}

function fakeData() {
  return {
    dashboard: () => ({source: 'fixture', cards: {capturedTopics: 3, availableTopics: 2, dismissedTopics: 1, drafts: 1, validatedArticles: 1, publications: 1, pendingImages: 1, blockedJobs: 1, operationalErrors: 0, chargedTokens: 120}, automation: {paused: true, nextRunAt: null, lastRunAt: null}, ai: {enabled: false, provider: 'groq', model: 'fixture', reviewProvider: 'gemini', incompleteCalls: 0}, editorialStates: {}, lastBackup: null, recentActivity: [], generatedAt: '2026-11-30T12:00:00.000Z'}),
    radarList: () => ({items: [], pagination: {page: 1, pageSize: 25, total: 0, pages: 0}, filters: {categories: [], statuses: []}}),
    radarDetail: () => { throw new Error('not used'); },
    radarAction: () => ({status: 'queued'}),
    articlesList: () => ({items: [], pagination: {page: 1, pageSize: 25, total: 0, pages: 0}, filters: {states: []}}),
    reviseArticle: () => ({status: 'imported'}),
    previewArticle: () => ({target: 'fixture-preview'}),
    verifyArticle: () => ({editorial: {valid: true}}),
    images: () => [],
    publications: () => ({items: [], pagination: {page: 1, pageSize: 25, total: 0, pages: 0}}),
    automation: () => ({status: {paused: true, jobs: {}, schedules: [], limits: {}}, plan: {}, jobs: [], runs: [], events: [], controls: {reason: 'blocked'}}),
    supervisionStatus: () => ({enabled: false, policy: {maxTopics: 1, maxWriteCalls: 2, maxReviewCalls: 2, maxTokens: 20000, authorizationTtlMs: 1800000}, authorization: null, controls: {authorizeEnabled: false, stopEnabled: false, revokeEnabled: false, executionEnabled: false}, providers: {groq: {provider: 'groq', model: 'fixture', credentialConfigured: false, validity: 'unverified', quota: 'unknown'}, gemini: {provider: 'gemini', model: 'fixture-review', credentialConfigured: false, validity: 'unverified', quota: 'unknown'}}, externalCalls: false}),
    authorizeSupervision: () => ({id: 'supervision-fixture', status: 'active'}),
    stopSupervision: () => ({id: 'supervision-fixture', status: 'stopped'}),
    revokeSupervision: () => ({id: 'supervision-fixture', status: 'revoked'}),
    retryAutomationJob: (id) => ({jobId: id, status: 'queued', sandboxOnly: true}),
    confirmProviderAvailability: (provider) => ({provider, status: 'healthy', externalCallMade: false}),
    aiUsage: () => ({available: false, reason: 'fixture'}),
    system: () => ({available: false, environment: 'fixture', currentVersion: '1.9.0-rc.1', reason: 'fixture'}),
    settings: () => ({source: 'fixture', editable: [], radar: {}, research: {}, publication: {}, security: {}}),
    updateSetting: (_key, value) => ({key: 'fixture', value}),
    automationAction: () => ({dryRun: true}),
  };
}

test('admin: senha scrypt e cookies usam parâmetros seguros', async () => {
  const hash = await hashPassword('uma-senha-administrativa-forte', passwordParameters);
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('uma-senha-administrativa-forte', hash, passwordParameters), true);
  assert.equal(await verifyPassword('senha-incorreta', hash, passwordParameters), false);
  const cookie = sessionCookie('pulso_admin_session', 'token', {maxAgeSeconds: 60, secure: true});
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Secure/);
  assert.equal(parseCookies('a=1; pulso_admin_session=x').pulso_admin_session, 'x');
  assert.match(clearSessionCookie('pulso_admin_session', {secure: false}), /Max-Age=0/);
});

test('admin: credencial inicial exige terminal interativo e não aceita senha por pipe', t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-admin-pipe-'));
  t.after(() => fs.rmSync(dataRoot, {recursive: true, force: true}));
  const result = spawnSync(process.execPath, ['tools/admin-create-user.mjs', 'operador'], {
    cwd: path.resolve('.'),
    input: 'senha-administrativa-via-pipe\nsenha-administrativa-via-pipe\n',
    encoding: 'utf8',
    env: {
      ...process.env,
      PULSO_DATA_ROOT: dataRoot,
      PULSO_STORAGE_KEY: crypto.randomBytes(32).toString('hex'),
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /terminal interativo/);
  assert.equal(result.stdout.includes('senha-administrativa-via-pipe'), false);
});

test('admin: usuário inicial, sessão, CSRF, logout e auditoria', async t => {
  const {store} = fixture(t);
  assert.equal(store.userCount(), 0);
  const user = await store.createUser('operador', 'senha-administrativa-123');
  await assert.rejects(() => store.createUser('outro', 'outra-senha-segura-123'), {code: 'ADMIN_BOOTSTRAP_CLOSED'});
  await assert.rejects(() => store.authenticate('operador', 'senha-errada-123', 'ip1', 'agent1'), {code: 'AUTH_INVALID'});
  const login = await store.authenticate('operador', 'senha-administrativa-123', 'ip1', 'agent1');
  const session = store.session(login.token);
  assert.equal(session.user_id, user.id);
  assert.equal(store.validateCsrf(session, login.csrf), true);
  assert.equal(store.validateCsrf(session, 'errado'), false);
  assert.equal(store.revoke(login.token, 'ip1'), true);
  assert.equal(store.session(login.token), null);
  const audit = store.auditList();
  assert(audit.some((item) => item.action === 'login'));
  assert(audit.some((item) => item.action === 'logout'));
  assert.equal(JSON.stringify(audit).includes('senha-administrativa'), false);
});

test('admin: rate limiting bloqueia tentativas repetidas e sessão expira', async t => {
  let clock = Date.parse('2026-11-30T12:00:00.000Z');
  const {store} = fixture(t, {loginMaxAttempts: 3, now: () => clock});
  await store.createUser('operador', 'senha-administrativa-123');
  for (let index = 0; index < 3; index++) {
    await assert.rejects(() => store.authenticate('operador', `senha-errada-${index}0`, 'ip2', 'agent2'), {code: 'AUTH_INVALID'});
  }
  await assert.rejects(() => store.authenticate('operador', 'senha-administrativa-123', 'ip2', 'agent2'), {code: 'AUTH_RATE_LIMIT'});
  clock += 16 * 60000;
  const login = await store.authenticate('operador', 'senha-administrativa-123', 'ip2', 'agent2');
  assert(store.session(login.token));
  clock += 31 * 60000;
  assert.equal(store.session(login.token), null);
});

test('admin: troca de senha invalida sessões e revogação global é auditada', async t => {
  const {store} = fixture(t);
  await store.createUser('operador', 'senha-administrativa-123');
  const first = await store.authenticate('operador', 'senha-administrativa-123', 'ip-change', 'agent');
  const second = await store.authenticate('operador', 'senha-administrativa-123', 'ip-change', 'agent');
  await assert.rejects(() => store.changePassword(first.user.id, 'senha-atual-errada', 'nova-senha-administrativa-456'), {code: 'AUTH_INVALID'});
  const changed = await store.changePassword(first.user.id, 'senha-administrativa-123', 'nova-senha-administrativa-456');
  assert.equal(changed.changed, true);
  assert.equal(changed.sessionsRevoked, 2);
  assert.equal(store.session(first.token), null);
  assert.equal(store.session(second.token), null);
  await assert.rejects(() => store.authenticate('operador', 'senha-administrativa-123', 'ip-new', 'agent'), {code: 'AUTH_INVALID'});
  const login = await store.authenticate('operador', 'nova-senha-administrativa-456', 'ip-new', 'agent');
  assert(store.session(login.token));
  const revoked = store.revokeAllSessions(login.user.id, 'ip-new');
  assert.equal(revoked.revoked, 1);
  assert.equal(store.session(login.token), null);
  const audit = store.auditList({limit: 200});
  assert(audit.some((item) => item.action === 'password-changed'));
  assert(audit.some((item) => item.action === 'sessions-revoked-all'));
  assert.equal(JSON.stringify(audit).includes('nova-senha-administrativa-456'), false);
});

test('admin: servidor exige autenticação, CSRF, host/origem e não expõe cookie no JSON', async t => {
  const {store} = fixture(t);
  await store.createUser('operador', 'senha-administrativa-123');
  const config = {
    schemaVersion: '1.0',
    host: '127.0.0.1',
    port: 0,
    sessionTtlMs: 28800000,
    sessionIdleMs: 1800000,
    loginWindowMs: 900000,
    loginMaxAttempts: 5,
    bodyLimitBytes: 65536,
    cookieName: 'pulso_admin_session',
    secureCookies: false,
    trustedHosts: ['127.0.0.1:4100'],
    trustedOrigins: ['http://127.0.0.1:4100'],
    password: passwordParameters,
  };
  const server = createAdminServer({root: path.resolve('.'), config, store, dataService: fakeData(), logger: () => {}});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const unauthorized = await fetch(`${base}/api/dashboard`);
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: 'operador', password: 'senha-administrativa-123'}),
  });
  assert.equal(login.status, 200);
  const loginText = await login.text();
  assert.equal(loginText.includes('senha-administrativa'), false);
  const loginPayload = JSON.parse(loginText);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(';')[0];
  const session = await fetch(`${base}/api/auth/session`, {headers: {Cookie: cookie}});
  assert.equal(session.status, 200);
  const sessionPayload = await session.json();
  assert.equal(sessionPayload.authenticated, true);
  assert.equal(sessionPayload.csrfToken, loginPayload.csrfToken);
  const blocked = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: {Cookie: cookie, 'Content-Type': 'application/json'},
    body: JSON.stringify({key: 'fixture', value: 1}),
  });
  assert.equal(blocked.status, 403);
  const allowed = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: {Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': sessionPayload.csrfToken},
    body: JSON.stringify({key: 'fixture', value: 1}),
  });
  assert.equal(allowed.status, 200);
  const mutations = [
    ['/api/radar/pauta-aaaaaaaaaaaaaaaaaaaaaaaa/select', 'POST', {}],
    ['/api/articles/pauta-aaaaaaaaaaaaaaaaaaaaaaaa', 'PUT', {title: 'Título de teste', summary: 'Resumo suficientemente longo para o teste.', reason: 'Teste administrativo.'}],
    ['/api/articles/pauta-aaaaaaaaaaaaaaaaaaaaaaaa/preview', 'POST', {}],
    ['/api/articles/pauta-aaaaaaaaaaaaaaaaaaaaaaaa/verify', 'POST', {}],
    ['/api/automation/actions', 'POST', {action: 'simulate'}],
    ['/api/automation/jobs/job-00000000-0000-0000-0000-000000000000/retry', 'POST', {reason: 'Teste administrativo.'}],
    ['/api/ai/providers/groq/confirm', 'POST', {reason: 'Disponibilidade confirmada no painel do provedor.'}],
    ['/api/supervision/authorize', 'POST', {confirmation: 'AUTORIZAR-HOMOLOGACAO-REAL'}],
    ['/api/supervision/stop', 'POST', {reason: 'Interrupção de teste.'}],
    ['/api/supervision/revoke', 'POST', {reason: 'Revogação de teste.'}],
  ];
  for (const [path, method, body] of mutations) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': sessionPayload.csrfToken},
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, path);
  }
  const badOrigin = await fetch(`${base}/api/dashboard`, {headers: {Cookie: cookie, Origin: 'https://evil.example'}});
  assert.equal(badOrigin.status, 403);
  const passwordChange = await fetch(`${base}/api/auth/password-change`, {
    method: 'POST',
    headers: {Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': sessionPayload.csrfToken},
    body: JSON.stringify({currentPassword: 'senha-administrativa-123', newPassword: 'senha-administrativa-nova-456'}),
  });
  assert.equal(passwordChange.status, 200);
  const invalidated = await fetch(`${base}/api/auth/session`, {headers: {Cookie: cookie}});
  assert.equal((await invalidated.json()).authenticated, false);
});

test('admin: interface nativa não usa localStorage e permanece fora do build público', () => {
  const app = fs.readFileSync('admin/web/app.js', 'utf8');
  const html = fs.readFileSync('admin/web/index.html', 'utf8');
  const build = fs.readFileSync('src/build.mjs', 'utf8');
  assert.doesNotMatch(app, /localStorage|sessionStorage/);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /src="https?:\/\//i);
  assert.match(html, /Consumo de IA/);
  assert.doesNotMatch(build, /admin\/web|admin-control/);
  assert.equal(fs.existsSync('admin/web/app.js'), true);
  assert.equal(fs.existsSync('src/admin/server.mjs'), true);
});

test('admin: configuração segura valida intervalo, evita concorrência e não expõe chaves', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-admin-settings-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  for (const file of ['package.json', 'radar/config.json', 'radar/sources.json', 'newsroom/config.json', 'editorial/config.json', 'automation/config.json', 'storage/config.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
    fs.copyFileSync(path.join(process.cwd(), file), path.join(dir, file));
  }
  const service = new AdminDataService(dir, {storageKey: crypto.randomBytes(32)});
  assert.equal(service.updateSetting('radar.retentionDays', 45, 'admin-test').value, 45);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'radar/config.json'))).retentionDays, 45);
  assert.throws(() => service.updateSetting('radar.retentionDays', 999, 'admin-test'), {code: 'SETTING'});
  fs.mkdirSync(path.join(dir, '.admin-config.lock'));
  assert.throws(() => service.updateSetting('radar.retentionDays', 46, 'admin-test'), {code: 'ADMIN_CONFIG_BUSY'});
  fs.rmdirSync(path.join(dir, '.admin-config.lock'));
  assert.equal(service.updateSetting('editorial.publicationMode', 'assisted', 'admin-test').value, 'assisted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'editorial/config.json'))).publicationPolicy.mode, 'assisted');
  assert.throws(() => service.updateSetting('editorial.publicationMode', 'unrestricted', 'admin-test'), {code: 'SETTING'});
  const settings = JSON.stringify(service.settings());
  assert.equal(settings.includes('PULSO_STORAGE_KEY'), false);
  assert.equal(settings.includes('GROQ_API_KEY'), false);
});

test('admin: integração HTTP somente leitura com o banco operacional local', {
  skip: !fs.existsSync('storage/data/operational.sqlcipher') || !fs.existsSync('.env'),
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-admin-real-'));
  const storageKey = loadStorageKey(path.resolve('.')).key;
  const store = new AdminStore({
    dbPath: path.join(dir, 'admin.sqlcipher'),
    key: crypto.randomBytes(32),
    passwordParameters,
    loginWindowMs: 900000,
    loginMaxAttempts: 5,
    sessionTtlMs: 28800000,
    sessionIdleMs: 1800000,
  });
  await store.createUser('operador', 'senha-administrativa-real-123');
  const config = {
    schemaVersion: '1.0', host: '127.0.0.1', port: 0, sessionTtlMs: 28800000,
    sessionIdleMs: 1800000, loginWindowMs: 900000, loginMaxAttempts: 5,
    bodyLimitBytes: 65536, cookieName: 'pulso_admin_session', secureCookies: false,
    trustedHosts: ['127.0.0.1:4100'], trustedOrigins: ['http://127.0.0.1:4100'],
    password: passwordParameters,
  };
  const dataService = new AdminDataService(path.resolve('.'), {storageKey});
  const server = createAdminServer({root: path.resolve('.'), config, store, dataService, logger: () => {}});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({username: 'operador', password: 'senha-administrativa-real-123'}),
  });
  const loginPayload = await login.json();
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const endpoint of ['/api/dashboard', '/api/radar?page=1&pageSize=2', '/api/articles?page=1&pageSize=2', '/api/images', '/api/publications?page=1&pageSize=2', '/api/automation', '/api/supervision', '/api/ai', '/api/system', '/api/settings', '/api/audit']) {
    const response = await fetch(`${base}${endpoint}`, {headers: {Cookie: cookie}});
    assert.equal(response.status, 200, endpoint);
    const payload = await response.json();
    assert.equal(payload.ok, true, endpoint);
  }
  const dashboard = await (await fetch(`${base}/api/dashboard`, {headers: {Cookie: cookie}})).json();
  assert.equal(dashboard.data.source, 'local-operational');
  assert.equal(dashboard.data.cards.capturedTopics, 247);
  assert.equal(dashboard.data.cards.publications, 8);
  assert.equal(dashboard.data.automation.paused, true);
  assert.equal(dashboard.data.automation.automaticPublication, false);
  const articles = await (await fetch(`${base}/api/articles?page=1&pageSize=20`, {headers: {Cookie: cookie}})).json();
  const kilonova = articles.data.items.find((item) => item.title.includes('Kilonova Catcher'));
  assert(kilonova);
  assert.equal(kilonova.reviewStatus, 'completed');
  assert.equal(kilonova.reviewResult, 'pass');
  assert.equal(kilonova.reviewStale, false);
  assert.equal(kilonova.qualityScore, 82);
  const system = await (await fetch(`${base}/api/system`, {headers: {Cookie: cookie}})).json();
  assert(system.data.health.memory.totalBytes > 0);
  const supervision = await (await fetch(`${base}/api/supervision`, {headers: {Cookie: cookie}})).json();
  assert.equal(supervision.data.enabled, false);
  assert.equal(supervision.data.controls.executionEnabled, false);
  assert.equal(supervision.data.controls.startEnabled, false);
  assert.equal(supervision.data.controls.publicPublicationEnabled, false);
  assert.equal(supervision.data.authorization, null);
  const executeBlocked = await fetch(`${base}/api/supervision/execute`, {
    method: 'POST',
    headers: {Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': loginPayload.csrfToken},
    body: '{}',
  });
  assert.equal(executeBlocked.status, 409);
  if (kilonova.topicId && ['validated', 'approved'].includes(kilonova.state)) {
    const preview = await fetch(`${base}/api/articles/${kilonova.topicId}/preview`, {
      method: 'POST',
      headers: {Cookie: cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': loginPayload.csrfToken},
      body: '{}',
    });
    assert.equal(preview.status, 200);
    const previewPayload = await preview.json();
    assert.match(previewPayload.data.url, /^\/api\/preview\/current\//);
    const previewPage = await fetch(`${base}${previewPayload.data.url}`, {headers: {Cookie: cookie}});
    assert.equal(previewPage.status, 200);
    assert.match(previewPage.headers.get('content-type'), /^text\/html/);
  }
  const images = await (await fetch(`${base}/api/images`, {headers: {Cookie: cookie}})).json();
  assert(images.data.length > 0);
  assert.match(images.data[0].url, /^\/api\/images\/[a-f0-9]{24}\/content$/);
  const image = await fetch(`${base}${images.data[0].url}`, {headers: {Cookie: cookie}});
  assert.equal(image.status, 200);
  assert.match(image.headers.get('content-type'), /^image\//);
  assert((await image.arrayBuffer()).byteLength > 0);
});
