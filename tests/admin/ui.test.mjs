import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {chromium} from 'playwright-core';
import {AdminStore} from '../../src/admin/store.mjs';
import {createAdminServer} from '../../src/admin/server.mjs';

const chrome = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean).find((candidate) => fs.existsSync(candidate));

const passwordParameters = {
  algorithm: 'scrypt',
  cost: 16384,
  blockSize: 8,
  parallelization: 1,
  keyLength: 64,
  maxMemory: 67108864,
};

function fixtureData() {
  const topic = {
    id: 'pauta-aaaaaaaaaaaaaaaaaaaaaaaa',
    title: 'Atualização técnica sintética para homologação',
    category: 'tecnologia',
    status: 'queued',
    priority: 'media',
    score: 82,
    editorialScore: 84,
    trendsScore: 61,
    lastSeenAt: '2026-11-30T12:00:00.000Z',
    sources: ['fixture'],
    signalCount: 2,
    statusReason: null,
  };
  const detail = {
    ...topic,
    assessment: {priority: 'media', editorial: {score: 84}, trends: {score: 61}, classificationReason: 'Fixture sintética'},
    signals: [{provider: 'fixture', organization: 'Fixture News', observedAt: topic.lastSeenAt, region: 'BR', url: 'https://fixture.example/item'}],
    sources: [{name: 'fixture', url: 'https://fixture.example/item'}],
    history: [{at: topic.lastSeenAt, action: 'signal'}],
    duplicateReferences: [],
    researchQueries: [],
  };
  const article = {
    topicId: topic.id,
    editorialId: 'newsroom-pauta-aaaaaaaaaaaaaaaaaaaaaaaa',
    status: 'imported',
    title: 'Teste sintético de interface administrativa',
    category: 'tecnologia',
    draft: {
      title: 'Teste sintético de interface administrativa',
      summary: 'Conteúdo sintético utilizado exclusivamente na homologação visual da central administrativa.',
      sections: [{title: 'Contexto', paragraphs: ['Este conteúdo é uma fixture e não representa uma publicação real.']}],
    },
    verification: {valid: true},
    quality: {score: 88, coverage: 100},
    sources: [{organization: 'Fixture', title: 'Fonte sintética', finalUrl: 'https://fixture.example/item', checkedAt: topic.lastSeenAt}],
    evidence: [{id: 'evid-fixture', excerpt: 'Evidência sintética.'}],
    claims: [{id: 'claim-fixture', text: 'Claim sintético.'}],
    review: {latest: {status: 'completed'}},
    reviews: [],
    image: {status: 'ready-to-import', manifest: {caption: 'Ilustração sintética'}},
    editorial: {state: 'validated', validation: {valid: true}, approval: null, policyAuthorization: null, history: []},
    editable: true,
    approvalPerformed: false,
    publicationPerformed: false,
  };
  return {
    dashboard: () => ({source: 'fixture', generatedAt: '2026-11-30T12:00:00.000Z', cards: {capturedTopics: 24, availableTopics: 7, dismissedTopics: 5, drafts: 3, validatedArticles: 2, publications: 1, pendingImages: 1, blockedJobs: 1, operationalErrors: 0, chargedTokens: 1200}, automation: {paused: true, nextRunAt: null, waitingForResume: true, lastRunAt: '2026-11-30T11:00:00.000Z', automaticApproval: false, automaticPublication: false}, ai: {enabled: false, provider: 'groq', model: 'fixture', reviewProvider: 'gemini', incompleteCalls: 1}, recentActivity: [{at: '2026-11-30T11:30:00.000Z', action: 'health', actionLabel: 'Monitoramento executado', namespace: 'automation', entityId: null}], lastBackup: {archive: 'fixture.pulsobackup', createdAt: '2026-11-30T10:00:00.000Z'}}),
    radarList: (query = {}) => ({items: [topic], pagination: {page: Number(query.page) || 1, pageSize: 25, total: 1, pages: 1}, filters: {categories: ['tecnologia'], statuses: ['queued']}}),
    radarDetail: () => detail,
    radarAction: () => topic,
    articlesList: () => ({items: [{editorialId: article.editorialId, topicId: article.topicId, title: article.title, category: article.category, categoryLabel: 'Tecnologia', state: 'validated', stateLabel: 'Validada', validation: true, approval: false, policyAuthorization: false, reviewStatus: 'completed', reviewStatusLabel: 'Concluída', reviewResult: 'pass', reviewStale: false, qualityScore: 88, evidenceCoverage: 100, riskLevel: 'low', eligibilityStatus: 'awaiting-human-approval', eligibilityLabel: 'Aguardando aprovação humana', blockers: [], updatedAt: topic.lastSeenAt}], pagination: {page: 1, pageSize: 25, total: 1, pages: 1}, filters: {states: ['validated']}, publicationMode: 'assisted'}),
    articleDetail: () => article,
    reviseArticle: () => ({status: 'imported'}),
    images: () => [{id: 'abcdefabcdefabcdefabcdef', topicId: topic.id, articleTitle: article.title, name: 'main.webp', mediaType: 'image/svg+xml', bytes: 120, sha256: 'a'.repeat(64), status: 'ready-to-import', rights: {caption: 'Ilustração sintética'}, url: '/api/images/abcdefabcdefabcdefabcdef/content'}],
    imageContent: () => ({media_type: 'image/svg+xml', content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1473e6"/><text x="40" y="190" fill="white" font-size="32">Fixture sintética</text></svg>')}),
    publications: () => ({items: [{id: 'fixture-published', title: 'Publicação sintética', slug: 'publicacao-sintetica', category: 'tecnologia', publishedAt: topic.lastSeenAt, state: 'published', seo: {canonical: 'https://pulsobit.tech/noticias/publicacao-sintetica.html'}}], pagination: {page: 1, pageSize: 25, total: 1, pages: 1}}),
    automation: () => ({status: {paused: true, nextRunAt: null, lastRunAt: topic.lastSeenAt, schedules: [{activity: 'health', nextRunAt: null, lastRunAt: topic.lastSeenAt, lastStatus: 'completed'}], jobs: {open: 0, failed: 0, blocked: 1}, limits: {maxArticlesPerDay: 3, maxDailyTokens: 50000, maxMonthlySpendUsd: 0, maxConcurrentAiRequests: 1}}, plan: {}, jobs: [{id: 'job-fixture', topicId: topic.id, stage: 'review', status: 'blocked', error: {message: 'Fixture bloqueada'}}], runs: [], events: [{at: topic.lastSeenAt, type: 'health', severity: 'info', message: 'Fixture de evento'}], controls: {reason: 'Retomada real bloqueada'}}),
    supervisionStatus: () => ({enabled: false, policy: {maxTopics: 1, maxWriteCalls: 2, maxReviewCalls: 2, maxTokens: 20000, authorizationTtlMs: 1800000}, authorization: null, controls: {authorizeEnabled: false, stopEnabled: false, revokeEnabled: false, executionEnabled: false}, providers: {groq: {provider: 'groq', model: 'openai/gpt-oss-120b', credentialConfigured: false, validity: 'unverified', quota: 'unknown'}, gemini: {provider: 'gemini', model: 'gemini-3.5-flash-lite', credentialConfigured: false, validity: 'unverified', quota: 'unknown'}}, externalCalls: false}),
    automationAction: () => ({dryRun: true}),
    aiUsage: () => ({available: true, providers: [{provider: 'groq', model: 'fixture', role: 'redação', enabled: false, credentialConfigured: false}], totals: {calls: 1, incomplete: 0, reserved: 100, actual: 90, charged: 100, input: 50, output: 40, reasoning: 0, byStage: {write: 100}}, recentCalls: [{at: topic.lastSeenAt, provider: 'groq', model: 'fixture', status: 'complete', input: 50, output: 40, reasoning: 0, charged: 100}], freeTierClaim: 'não confirmada'}),
    system: () => ({available: true, environment: 'fixture', currentVersion: '1.9.0-rc.1', health: {host: 'fixture-local', storage: {schemaVersion: 5, databaseBytes: 1024, snapshotBytes: 2048}, evaluation: {status: 'warning', findings: [{severity: 'warning', code: 'FIXTURE', message: 'Dados sintéticos'}]}, disk: {freeBytes: 10 ** 9, freePercent: 50}, memory: {availableBytes: 10 ** 9, swapTotalBytes: 0}, backup: {latestArchive: 'fixture.pulsobackup', latestCreatedAt: topic.lastSeenAt, ageHours: 1, offsiteConfirmed: false}, certificate: {configured: false}, service: {active: false}}}),
    settings: () => ({source: 'fixture', editable: [{key: 'radar.retentionDays', type: 'number', unit: 'dias', label: 'Retenção do radar', min: 1, max: 365, value: 30}, {key: 'editorial.publicationMode', type: 'select', label: 'Modo operacional', value: 'manual', options: [{value: 'manual', label: 'Manual'}, {value: 'assisted', label: 'Assistido'}, {value: 'autonomous-controlled', label: 'Autônomo controlado (sandbox)'}]}], radar: {retentionDays: 30, sourceCount: 4, classificationVersion: '1.0'}, research: {maxSourcesPerTopic: 4, allowedHostCount: 3}, publication: {mode: 'manual', autonomousSimulationOnly: true, emergencyPause: false}, security: {automaticApproval: false, automaticPublication: false, adminLoopbackOnly: true}, writing: {provider: 'groq', model: 'fixture'}, review: {provider: 'gemini', model: 'fixture'}, aiLimits: {maxDailyTokens: 50000, maxMonthlySpendUsd: 0, maxConcurrentAiRequests: 1}, schedules: [{activity: 'radar', intervalMs: 1800000, enabled: true}], resilience: {maxStageAttempts: 3, maxBackoffMs: 60000, providerFailureThreshold: 3}, providerPolicy: {automaticPaidFallback: false}, readOnlyReason: 'Fixture sintética'}),
    updateSetting: (_key, value) => ({key: 'radar.retentionDays', value}),
  };
}

test('admin UI: login, navegação desktop/mobile, tema e evidências visuais', {skip: !chrome}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-admin-ui-'));
  const store = new AdminStore({
    dbPath: path.join(dir, 'admin.sqlcipher'),
    key: crypto.randomBytes(32),
    passwordParameters,
    loginWindowMs: 900000,
    loginMaxAttempts: 5,
    sessionTtlMs: 28800000,
    sessionIdleMs: 1800000,
  });
  await store.createUser('operador', 'senha-administrativa-ui-123');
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
  const server = createAdminServer({root: path.resolve('.'), config, store, dataService: fixtureData(), logger: () => {}});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({headless: true, executablePath: chrome, args: ['--no-sandbox']});
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
    store.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const context = await browser.newContext({viewport: {width: 1440, height: 960}});
  const page = await context.newPage();
  await page.goto(base);
  await page.locator('#login-screen').waitFor();
  const evidence = path.resolve('reports/evidence/latest/admin-center');
  if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1') {
    fs.mkdirSync(evidence, {recursive: true});
    await page.screenshot({path: path.join(evidence, 'login-desktop.png'), fullPage: true});
  }
  await page.locator('#login-user').fill('operador');
  await page.locator('#login-password').fill('senha-administrativa-ui-123');
  await page.getByRole('button', {name: 'Entrar'}).click();
  await page.locator('.cards-grid').waitFor();
  assert.match(await page.locator('#view-root').innerText(), /Aguarda retomada manual/);
  assert((await page.locator('.badge').filter({hasText: 'DADOS SINTÉTICOS'}).count()) >= 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1') {
    await page.screenshot({path: path.join(evidence, 'dashboard-desktop.png'), fullPage: true});
  }
  await page.getByRole('button', {name: /Radar/}).click();
  await page.locator('table').waitFor();
  if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1') {
    await page.screenshot({path: path.join(evidence, 'radar-desktop.png'), fullPage: true});
  }
  await page.getByRole('button', {name: /Redação/}).click();
  await page.locator('table').waitFor();
  const articleListText = await page.locator('#view-root').innerText();
  assert.match(articleListText, /Concluída · pass/);
  assert.match(articleListText, /88/);
  assert.match(articleListText, /Aguardando aprovação humana/);
  await page.locator('[data-action="article-detail"]').first().click();
  await page.locator('.drawer').waitFor();
  if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1') {
    await page.screenshot({path: path.join(evidence, 'article-detail-desktop.png'), fullPage: true});
  }
  await page.locator('[data-action="close-drawer"]').first().click();
  await page.locator('#theme-toggle').click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.getByRole('button', {name: /Imagens/}).click();
  const image = page.locator('.image-card img').first();
  await image.waitFor();
  await image.evaluate((element) => element.decode());
  assert.equal(await image.evaluate((element) => element.naturalWidth > 0), true);
  for (const label of ['Publicações', 'Automação', 'Consumo de IA', 'Sistema e backup', 'Configurações', 'Histórico']) {
    await page.getByRole('button', {name: new RegExp(label)}).click();
    await page.locator('.page-head').waitFor();
    assert.equal((await page.locator('#view-root').innerText()).includes('Não foi possível carregar'), false);
    if (label === 'Configurações') {
      assert.equal(await page.locator('form[data-form="setting"] select[name="value"]').count(), 1);
      assert.equal(await page.locator('form[data-form="password-change"]').count(), 1);
    }
    if (label === 'Automação') {
      assert.equal(await page.getByRole('button', {name: 'Preparar autorização'}).isDisabled(), true);
      assert.match(await page.locator('#view-root').innerText(), /execução real está bloqueada nesta raiz/i);
    }
    if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1' && ['Automação', 'Configurações', 'Histórico'].includes(label)) {
      const slug = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '-').toLowerCase();
      await page.screenshot({path: path.join(evidence, `${slug}-desktop.png`), fullPage: true});
    }
  }
  await page.getByRole('button', {name: /Redação/}).click();
  await page.locator('table').waitFor();
  await page.setViewportSize({width: 390, height: 844});
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
  await page.locator('#open-nav').click();
  assert.equal(await page.locator('#sidebar').evaluate((element) => element.classList.contains('open')), true);
  await page.locator('#close-nav').click();
  await page.waitForTimeout(300);
  if (process.env.PULSO_CAPTURE_ADMIN_SCREENSHOTS === '1') {
    await page.screenshot({path: path.join(evidence, 'articles-mobile-dark.png'), fullPage: true});
    fs.writeFileSync(path.join(evidence, 'README.md'), '# Evidências visuais — Central Administrativa\n\nCapturas geradas com dados sintéticos claramente identificados. Produção não conectada.\n', {mode: 0o600});
  }
});
