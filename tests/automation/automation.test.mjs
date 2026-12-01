import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {applyAssessment} from '../../src/radar/assessment.mjs';
import {hash, normalize} from '../../src/radar/common.mjs';
import {NewsroomRepository} from '../../src/newsroom/repository.mjs';
import {NewsroomEngine} from '../../src/newsroom/engine.mjs';
import {ReviewEngine} from '../../src/newsroom/review/engine.mjs';
import {evaluatePublicationEligibility} from '../../src/newsroom/publication-eligibility.mjs';
import {correctAttributedQuoteFromFinding, correctUnqualifiedRumorClaims} from '../../src/newsroom/claims.mjs';
import {Repository as EditorialRepository} from '../../src/editorial/repository.mjs';
import {transition} from '../../src/editorial/lifecycle.mjs';
import {migrateOperational, activateOperational} from '../../src/storage/operational-migration.mjs';
import {withOperationalLease} from '../../src/storage/operational.mjs';
import {createCheckpoint, selectSnapshot} from '../../src/storage/snapshots.mjs';
import {verifySnapshot} from '../../src/storage/integrity.mjs';
import {restoreSnapshot} from '../../src/storage/exporter.mjs';
import {AutomationRepository} from '../../src/automation/repository.mjs';
import {AutomationOrchestrator} from '../../src/automation/orchestrator.mjs';
import {dueSchedules} from '../../src/automation/scheduler.mjs';
import {runMigrations} from '../../src/storage/migrations.mjs';
import {openEncryptedDatabase, closeQuietly} from '../../src/storage/database.mjs';
import {classifyFailure, backoffDelay, recordProviderFailure, providerUnavailable} from '../../src/automation/resilience.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const key = Buffer.alloc(32, 11);
const at = '2026-11-26T02:00:00.000Z';

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function copyUniqueWebp(source, destination, marker) {
  const original = fs.readFileSync(source);
  const payload = Buffer.from(`fixture:${marker}`);
  const padding = Buffer.alloc((4 - payload.length % 4) % 4);
  const chunk = Buffer.alloc(8);
  chunk.write('JUNK', 0, 4, 'ascii');
  chunk.writeUInt32LE(payload.length + padding.length, 4);
  const output = Buffer.concat([original, chunk, payload, padding]);
  output.writeUInt32LE(output.length - 8, 4);
  fs.writeFileSync(destination, output);
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd0065-automation-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const previousGroq = process.env.GROQ_API_KEY;
  const previousGemini = process.env.GEMINI_API_KEY;
  process.env.GROQ_API_KEY = 'synthetic-test-only';
  process.env.GEMINI_API_KEY = 'synthetic-test-only';
  t.after(() => {
    if (previousGroq === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = previousGroq;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = previousGemini;
  });
  for (const name of ['package.json', 'config.json', 'content', 'public', 'src', 'site', 'brand', 'storage/config.json', 'storage/migrations', 'automation/config.json', 'radar/config.json', 'radar/sources.json', 'newsroom/config.json', 'newsroom/prompts', 'newsroom/schemas', 'editorial/config.json']) {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.cpSync(path.join(root, name), dest, {recursive: true});
  }
  fs.writeFileSync(path.join(dir, '.env'), `PULSO_STORAGE_KEY=${key.toString('base64url')}\n`);
  const automation = JSON.parse(fs.readFileSync(path.join(dir, 'automation/config.json'), 'utf8'));
  automation.schedules = [{id: 'selection', activity: 'selection', intervalMs: 7200000, enabled: true}];
  automation.ai.enabled = true;
  automation.ai.freeTierConfirmed = true;
  writeJson(path.join(dir, 'automation/config.json'), automation);
  const title = 'Synthetic automation benchmark launches update';
  const signal = {
    id: 'sig-' + hash(title).slice(0, 24),
    topic: title,
    normalizedTopic: normalize(title),
    provider: 'fixture-feed',
    providerType: 'rss',
    organization: 'fixture-org',
    region: 'US',
    language: 'en-US',
    weight: 1,
    suggestedCategory: 'ia',
    originalId: null,
    feedUrl: 'https://fixture.example/rss',
    url: 'https://fixture.example/story',
    feedPublishedAt: at,
    approximateTraffic: null,
    relatedTerms: [],
    relatedNews: [],
    collectedAt: at,
    observedAt: at,
    cached: false,
    cacheMode: 'live',
    metadata: {synthetic: true},
  };
  const topic = {
    schemaVersion: '1.0',
    id: 'pauta-' + hash(title + '|automation').slice(0, 24),
    topic: title,
    normalizedTopic: normalize(title),
    suggestedCategory: 'ia',
    relatedTerms: [],
    signals: [signal],
    sourceReferences: [{name: 'fixture-feed', url: signal.url, region: 'US'}],
    firstSeenAt: at,
    lastSeenAt: at,
    collectedAt: at,
    score: 50,
    scoreBreakdown: {coverage: 75},
    priority: 'baixa',
    status: 'new',
    classificationReason: 'fixture',
    duplicateReferences: [],
    researchQueries: [title],
    history: [{at, action: 'score', score: 50}],
  };
  const radarConfig = JSON.parse(fs.readFileSync(path.join(dir, 'radar/config.json'), 'utf8'));
  const articles = JSON.parse(fs.readFileSync(path.join(dir, 'content/articles.json'), 'utf8'));
  applyAssessment(topic, radarConfig, articles, Date.parse(at));
  topic.status = 'new';
  topic.statusDecision = {origin: 'none'};
  writeJson(path.join(dir, 'radar/data/state.json'), {schemaVersion: '1.0', topics: [topic], providers: {}, runs: []});
  const dossier = {
    schemaVersion: '1.0',
    topicId: topic.id,
    topic: topic.topic,
    category: 'ia',
    createdAt: at,
    centralEvent: topic.topic,
    insufficient: false,
    sources: [{id: 'fonte-fixture', organization: 'fixture-org', finalUrl: 'https://fixture.example/story', checkedAt: at, type: 'unclassified-manual', publishedAt: null, limitations: []}],
    evidence: [{
      id: 'evid-fixture',
      sourceId: 'fonte-fixture',
      excerpt: 'A synthetic organization announced a benchmark update in a controlled fixture.',
      hash: 'synthetic',
      classification: 'attributed',
      completeness: 'complete',
      roles: ['central-event'],
      checkedAt: at,
    }],
    conflicts: [],
    missing: [],
    errors: [],
  };
  writeJson(path.join(dir, 'newsroom/data/state.json'), {
    schemaVersion: '1.0',
    topics: {
      [topic.id]: {
        id: topic.id,
        topic: topic.topic,
        category: 'ia',
        status: 'ready-to-write',
        radarAssessmentHash: topic.assessmentHash,
        dossier,
        draft: null,
        verification: null,
        image: null,
        history: [],
      },
    },
    usage: [],
    researchCache: {},
  });
  const imageDirectory = path.join(dir, 'newsroom/data/images', topic.id);
  fs.mkdirSync(imageDirectory, {recursive: true});
  copyUniqueWebp(path.join(root, 'public/assets/agentes-ia-microsoft-ibm-empresas.webp'), path.join(imageDirectory, 'main.webp'), topic.id);
  fs.copyFileSync(path.join(root, 'public/assets/agentes-ia-microsoft-ibm-empresas-640.webp'), path.join(imageDirectory, 'small.webp'));
  fs.copyFileSync(path.join(root, 'public/assets/agentes-ia-microsoft-ibm-empresas-share.jpg'), path.join(imageDirectory, 'share.jpg'));
  writeJson(path.join(imageDirectory, 'manifest.json'), {
    schemaVersion: '1.0',
    kind: 'illustration',
    rightsType: 'self-created',
    thirdPartyElements: [],
    credit: 'Pulso Digital',
    sourceUrl: 'https://jvt13.github.io/pulso-digital/editorial.html',
    license: 'Ilustração editorial própria do Pulso Digital; fixture sintética sem terceiros.',
    licenseUrl: 'https://jvt13.github.io/pulso-digital/editorial.html',
    authorizationBasis: 'Ilustração editorial própria produzida localmente para a fixture automatizada.',
    checkedAt: at.slice(0, 10),
    alt: 'Ilustração editorial sintética para homologação',
    caption: 'Ilustração editorial sintética do Pulso Digital.',
    previewAllowed: true,
  });
  const storageConfig = JSON.parse(fs.readFileSync(path.join(dir, 'storage/config.json'), 'utf8'));
  const packageJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  migrateOperational(dir, storageConfig, packageJson, key);
  activateOperational(dir, storageConfig, packageJson, key);
  return {dir, topic, dossier, storageConfig, packageJson};
}

const draft = () => ({
  insufficient: false,
  reason: '',
  title: 'Ferramenta sintética da automação para teste local',
  slug: 'ferramenta-sintetica-da-automacao-para-teste-local',
  summary: 'Uma organização sintética anunciou uma atualização de benchmark em ambiente controlado.',
  category: 'ia',
  tags: ['automação', 'fixture'],
  claimTaxonomyVersion: '1.1',
  titleEvidenceIds: ['evid-fixture'],
  summaryEvidenceIds: ['evid-fixture'],
  sections: [
    {title: 'Anúncio simulado', paragraphs: ['Uma organização sintética anunciou uma atualização de benchmark em ambiente controlado.']},
    {title: 'Limites', paragraphs: ['O conteúdo é uma fixture e não descreve um produto real.']},
  ],
  claims: [
    {section: 0, paragraph: 0, text: 'Uma organização sintética anunciou uma atualização de benchmark em ambiente controlado.', classification: 'confirmed', nature: 'documented-fact', attribution: '', evidenceIds: ['evid-fixture']},
    {section: 1, paragraph: 0, text: 'O conteúdo é uma fixture e não descreve um produto real.', classification: 'confirmed', nature: 'documented-fact', attribution: '', evidenceIds: ['evid-fixture']},
  ],
  imageSuggestion: null,
});

const compactDraft = () => ({
  insufficient: false,
  reason: '',
  title: draft().title,
  summary: draft().summary,
  tags: draft().tags,
  titleEvidence: ['e1'],
  summaryEvidence: ['e1'],
  sections: draft().sections,
  claims: draft().claims.map((claim) => ({s: claim.section, p: claim.paragraph, nature: claim.nature, attribution: claim.attribution, ev: ['e1']})),
  imageSuggestion: '',
});

const reviewFixture = () => ({
  schemaVersion: '1.0',
  result: 'pass',
  summary: 'Fixture revisada.',
  findings: [],
  claimAssessments: draft().claims.map((claim, index) => ({claimIndex: index, status: 'supported', reason: 'Sustentado pela fixture.', evidenceIds: claim.evidenceIds})),
  limitations: ['Amostra sintética; não certifica factualidade.'],
  humanReviewRequired: true,
});

function writeTransport() {
  return async () => new Response(JSON.stringify({
    choices: [{finish_reason: 'stop', message: {content: JSON.stringify(compactDraft())}}],
    usage: {prompt_tokens: 100, completion_tokens: 80, total_tokens: 180, completion_tokens_details: {reasoning_tokens: 10}},
  }), {status: 200, headers: {'x-request-id': 'automation-fixture'}});
}

function reviewTransport(value = reviewFixture()) {
  return async () => new Response(JSON.stringify({
    candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify(value)}]}}],
    usageMetadata: {promptTokenCount: 50, candidatesTokenCount: 40, totalTokenCount: 90, thoughtsTokenCount: 5},
  }), {status: 200});
}

function makeOrchestrator(fx, overrides = {}) {
  let tick = 0;
  const now = overrides.now || (() => new Date(Date.parse('2026-11-26T02:00:00.000Z') + (++tick * 61000)).toISOString());
  const newsroomRepo = overrides.newsroomRepo || new NewsroomRepository(fx.dir, {now});
  const realNewsroom = overrides.newsroomEngine || new NewsroomEngine(newsroomRepo, overrides.newsroomDependencies || {});
  const newsroom = overrides.newsroom || {
    plan: () => ({selected: [{id: fx.topic.id}]}),
    show: realNewsroom.show.bind(realNewsroom),
    research: realNewsroom.research.bind(realNewsroom),
    write: realNewsroom.write.bind(realNewsroom),
    verify: realNewsroom.verify.bind(realNewsroom),
    prepareImage: realNewsroom.prepareImage.bind(realNewsroom),
    importDraft: realNewsroom.importDraft.bind(realNewsroom),
    publicationPolicy: realNewsroom.publicationPolicy.bind(realNewsroom),
  };
  const reviewEngine = overrides.reviewEngine || new ReviewEngine(newsroomRepo, {dependencies: {geminiTransport: overrides.reviewTransport || reviewTransport()}});
  return new AutomationOrchestrator(fx.dir, {
    now,
    dependencies: {
      newsroomRepo,
      newsroom,
      reviewEngine,
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      writeTransport: overrides.writeTransport || writeTransport(),
      radarEngine: overrides.radarEngine || {fetch: async () => ({signals: 0, newTopics: 0, observedTopics: 0, uniqueTopics: 0})},
      backup: overrides.backup,
    },
  });
}

test('automation: scheduler persistente, pausa, resume e plano', async t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx);
  assert.equal(orchestrator.status().initialized, false);
  assert.equal(orchestrator.init().initialized, true);
  const before = orchestrator.repository.read();
  assert.equal(before.control.paused, true);
  await assert.rejects(() => orchestrator.runOnce({sandboxPublication: true, freeTierConfirmed: true}), {code: 'SANDBOX_PUBLICATION_REQUIRED'});
  assert.equal(orchestrator.plan().due.length, 0);
  orchestrator.resume();
  const plan = orchestrator.plan();
  assert.equal(plan.paused, false);
  assert.equal(plan.due.length, 1);
  assert.equal(plan.due[0].activity, 'selection');
  const restarted = makeOrchestrator(fx);
  assert.equal(restarted.status().schedules[0].activity, 'selection');
  restarted.pause('Pausa de teste');
  assert.equal(restarted.status().paused, true);
  await assert.rejects(() => restarted.runOnce({freeTierConfirmed: true}), {code: 'PAUSED'});
});

test('automation: pipeline completo com motores reais e IA mockada', async t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx);
  orchestrator.init();
  orchestrator.resume();
  const result = await orchestrator.runOnce({freeTierConfirmed: true});
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].status, 'completed', JSON.stringify(result.runs[0].error));
  const state = orchestrator.repository.read();
  assert.equal(state.jobs.length, 1);
  assert(['completed', 'blocked'].includes(state.jobs[0].status), JSON.stringify(state.jobs[0].error));
  assert(['completed', 'eligibility'].includes(state.jobs[0].stage));
  assert(state.jobs[0].result.editorialId);
  assert(['ready-to-import', 'image-pending'].includes(state.jobs[0].result.imageStatus));
  const editorial = new EditorialRepository(fx.dir).get(state.jobs[0].result.editorialId);
  assert.equal(editorial.state, 'draft');
  assert.equal(editorial.input.article.title, draft().title);
  assert.equal(fs.existsSync(path.join(fx.dir, 'public/noticias', draft().slug + '.html')), false);
  const eligibility = evaluatePublicationEligibility(orchestrator.newsroomRepo, fx.topic.id);
  assert.equal(eligibility.eligible, false);
  assert(['awaiting-human-approval', 'blocked'].includes(eligibility.status));
  assert.equal(eligibility.checks.deterministicValidation, true);
  assert.equal(eligibility.checks.semanticReview, true);
  assert.equal(eligibility.checks.editorialImport, true);
  assert.equal(eligibility.checks.approval, false);
  assert.equal(eligibility.automaticApproval, false);
  assert.equal(eligibility.automaticPublication, false);
  if (state.jobs[0].result.imageStatus === 'ready-to-import') {
    assert.equal(eligibility.checks.imageRights, true);
    assert(!eligibility.errors.some((item) => item.code === 'IMAGE_RIGHTS_REQUIRED'));
  } else {
    assert.equal(eligibility.checks.imageRights, false);
    assert(eligibility.errors.some((item) => item.code === 'IMAGE_RIGHTS_REQUIRED'));
  }
  assert(eligibility.errors.some((item) => item.code === 'HUMAN_APPROVAL_REQUIRED'));
});

test('automation: autonomous-controlled publica ponta a ponta somente no sandbox', async t => {
  const fx = fixture(t);
  const automationConfig = JSON.parse(fs.readFileSync(path.join(fx.dir, 'automation/config.json'), 'utf8'));
  automationConfig.sandboxPublicationEnabled = true;
  writeJson(path.join(fx.dir, 'automation/config.json'), automationConfig);
  const editorialConfig = JSON.parse(fs.readFileSync(path.join(fx.dir, 'editorial/config.json'), 'utf8'));
  editorialConfig.allowSyntheticPublication = true;
  editorialConfig.publicationPolicy.mode = 'autonomous-controlled';
  writeJson(path.join(fx.dir, 'editorial/config.json'), editorialConfig);
  const richDraft = compactDraft();
  richDraft.sections.push({
    title: 'Impacto e limites',
    paragraphs: [
      'A atualização pode ajudar leitores a acompanhar melhor o benchmark sintético e suas limitações.',
      'O resultado ainda não comprova adoção real e depende de validação independente futura.',
      'A documentação técnica oficial permite verificar o escopo e os limites declarados nesta simulação.',
      'A equipe editorial manterá a aprovação humana obrigatória para qualquer conteúdo fora deste cenário isolado.',
    ],
  });
  richDraft.claims.push(
    {s: 2, p: 0, nature: 'documented-fact', attribution: '', ev: ['e1']},
    {s: 2, p: 1, nature: 'documented-fact', attribution: '', ev: ['e2']},
    {s: 2, p: 2, nature: 'documented-fact', attribution: '', ev: ['e2']},
    {s: 2, p: 3, nature: 'documented-fact', attribution: '', ev: ['e2']},
  );
  const richReview = reviewFixture();
  richReview.claimAssessments = richDraft.claims.map((claim, index) => ({
    claimIndex: index,
    status: 'supported',
    reason: 'Sustentado pela fixture.',
    evidenceIds: index >= 3 ? ['evid-fixture-2'] : ['evid-fixture'],
  }));
  const newsroomRepo = new NewsroomRepository(fx.dir);
  await newsroomRepo.withLock(async () => {
    const state = newsroomRepo.read();
    const record = state.topics[fx.topic.id];
    record.dossier.sources.push({
      id: 'fonte-fixture-2',
      organization: 'fixture-org-independent',
      finalUrl: 'https://fixture.example/official',
      checkedAt: at,
      type: 'primary-organization',
      publishedAt: at,
      limitations: [],
    });
    record.dossier.evidence.push({
      id: 'evid-fixture-2',
      sourceId: 'fonte-fixture-2',
      excerpt: 'The official fixture page documents the same synthetic benchmark update.',
      hash: 'synthetic-official',
      classification: 'confirmed',
      completeness: 'complete',
      roles: ['technical-context', 'impact', 'limitation'],
      checkedAt: at,
    });
    newsroomRepo.save(state);
  });
  const orchestrator = makeOrchestrator(fx, {
    writeTransport: async () => new Response(JSON.stringify({
      choices: [{finish_reason: 'stop', message: {content: JSON.stringify(richDraft)}}],
      usage: {prompt_tokens: 100, completion_tokens: 80, total_tokens: 180},
    }), {status: 200}),
    reviewTransport: async () => new Response(JSON.stringify({
      candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify(richReview)}]}}],
      usageMetadata: {promptTokenCount: 50, candidatesTokenCount: 40, totalTokenCount: 90},
    }), {status: 200}),
  });
  orchestrator.init();
  orchestrator.resume();
  const result = await orchestrator.runOnce({freeTierConfirmed: true, sandboxPublication: true});
  assert.equal(result.runs[0].status, 'completed', JSON.stringify(result.runs[0].error));
  const state = orchestrator.repository.read();
  assert.equal(state.jobs[0].status, 'completed', JSON.stringify(state.jobs[0].error));
  assert.equal(state.jobs[0].stage, 'published-sandbox');
  assert.equal(result.automaticApproval, true);
  assert.equal(result.automaticPublication, false);
  assert.equal(state.jobs[0].result.automaticApproval, true);
  assert.equal(state.jobs[0].result.publication.state, 'published');
  assert.equal(state.jobs[0].result.publication.receipt.authorizationType, 'policy-automated');
  assert.equal(result.runs[0].summary.publications.length, 1);
  const editorial = new EditorialRepository(fx.dir).get(state.jobs[0].result.editorialId);
  assert.equal(editorial.state, 'published');
  assert.equal(editorial.approval, null);
  assert.equal(editorial.policyAuthorization.origin, 'policy-automated');
  assert.equal(editorial.policyAuthorization.isolated, true);
  assert.ok(editorial.receipt.publicArticleHash);
  assert.equal(orchestrator.editorialRepo.list().filter((record) => record.state === 'published').length, 1);
  if (process.env.PULSO_CAPTURE_PD0075_EVIDENCE === '1') {
    const evidenceDirectory = path.resolve('reports/evidence/latest/pd0075-autonomous');
    fs.mkdirSync(evidenceDirectory, {recursive: true});
    const current = orchestrator.newsroom.show(fx.topic.id);
    fs.writeFileSync(path.join(evidenceDirectory, 'sandbox-timeline.json'), `${JSON.stringify({
      task: 'PD-007.5',
      synthetic: true,
      productionConnected: false,
      externalCalls: false,
      aiResponses: 'simulated',
      topic: {id: fx.topic.id, title: current.topic, category: current.category},
      run: state.runs[0],
      job: state.jobs[0],
      steps: state.steps.filter((step) => step.jobId === state.jobs[0].id),
      editorialReceipt: editorial.receipt,
      approval: editorial.policyAuthorization,
      image: current.image,
      publication: state.jobs[0].result.publication,
      criteria: {
        review: state.jobs[0].result.review,
        eligibility: state.jobs[0].result.eligibility,
        automaticApproval: state.jobs[0].result.automaticApproval,
        publicationMode: state.jobs[0].result.publicationMode,
      },
      simulatedConsumption: state.steps
        .filter((step) => ['write', 'review'].includes(step.step))
        .map((step) => ({stage: step.step, status: step.status, result: step.result || null})),
    }, null, 2)}\n`, {mode: 0o600});
  }
});

test('automation: resiliência classifica sem repetir requisições inválidas', () => {
  const policy = {maxStageAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 60000, jitterRatio: 0};
  const atIso = '2026-11-26T02:00:00.000Z';
  assert.equal(classifyFailure({code: 'HTTP_400'}, {policy, now: atIso}).retryable, false);
  const rate = classifyFailure({code: 'HTTP_429', retryAfterSeconds: 120}, {policy, now: atIso});
  assert.equal(rate.status, 'deferred');
  assert.equal(Date.parse(rate.nextAttemptAt) - Date.parse(atIso), 120000);
  const transient = classifyFailure({code: 'HTTP_503'}, {attempt: 2, policy, now: atIso});
  assert.equal(transient.retryable, true);
  assert.equal(Date.parse(transient.nextAttemptAt) - Date.parse(atIso), 2000);
  assert.equal(classifyFailure({code: 'TIMEOUT'}, {policy, now: atIso}).kind, 'temporary');
  assert.equal(classifyFailure({code: 'TRUNCATED'}, {stage: 'write', policy}).retryStage, 'write');
  assert.equal(classifyFailure({code: 'RESEARCH_INSUFFICIENT'}, {policy}).retryStage, 'research');
  assert.equal(classifyFailure({code: 'AUTH_FAILED', provider: 'groq'}, {policy}).providerStatus, 'credentials-invalid');
  assert.equal(classifyFailure({code: 'QUOTA_EXHAUSTED', provider: 'groq'}, {policy}).providerStatus, 'quota-exhausted');
  assert.equal(backoffDelay(3, policy), 4000);
});

test('automation: pesquisa insuficiente retorna à coleta e recupera a pauta', async t => {
  const fx = fixture(t);
  const repository = new NewsroomRepository(fx.dir);
  await repository.withLock(async () => {
    const state = repository.read();
    const record = state.topics[fx.topic.id];
    record.status = 'research-insufficient';
    record.dossier = {...record.dossier, insufficient: true, evidence: []};
    repository.save(state);
  });
  const orchestrator = makeOrchestrator(fx);
  let researchCalls = 0;
  orchestrator.newsroom.research = async (id, {force = false} = {}) => {
    researchCalls++;
    const repo = new NewsroomRepository(fx.dir);
    return repo.withLock(async () => {
      const state = repo.read();
      const record = state.topics[id];
      record.status = 'ready-to-write';
      record.dossier = fx.dossier;
      record.history = [...(record.history || []), {at: '2026-11-26T02:03:04.000Z', action: 'research-retry', forced: force}];
      repo.save(state);
      return {id, status: record.status, alreadyResearched: false, dossier: record.dossier};
    });
  };
  orchestrator.init();
  orchestrator.resume();
  await orchestrator.runOnce({freeTierConfirmed: true});
  const state = orchestrator.repository.read();
  assert.equal(researchCalls, 1);
  assert.equal(state.jobs[0].attempts >= 2, true);
  assert(state.jobs[0].retryHistory.some((entry) => entry.retryStage === 'research'));
  assert(['completed', 'blocked'].includes(state.jobs[0].status), JSON.stringify(state.jobs[0].error));
});

test('automation: lease impede duas instâncias concorrentes', async t => {
  const fx = fixture(t);
  const repository = new AutomationRepository(fx.dir);
  repository.init();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withOperationalLease(fx.dir, {id: 'automation-orchestrator', ttlMs: 60000}, async () => {
    await gate;
    return 'first';
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(() => withOperationalLease(fx.dir, {id: 'automation-orchestrator', ttlMs: 60000}, async () => 'second'), {code: 'LEASE_BUSY'});
  release();
  assert.equal(await first, 'first');
});

test('automation: lease renova fencing e bloqueia proprietário expirado', async t => {
  const fx = fixture(t);
  const repository = new AutomationRepository(fx.dir);
  repository.init();
  let expiredLease;
  await withOperationalLease(fx.dir, {
    id: 'automation-orchestrator',
    ttlMs: 80,
    autoRenew: false,
  }, async (lease) => {
    expiredLease = lease;
    await new Promise((resolve) => setTimeout(resolve, 120));
    await withOperationalLease(fx.dir, {
      id: 'automation-orchestrator',
      ttlMs: 5000,
      autoRenew: false,
    }, async (replacement) => {
      assert.notEqual(replacement.fencingToken, lease.fencingToken);
      await replacement.renew();
    });
    assert.throws(() => expiredLease.renew(), {code: 'LEASE_FENCED'});
    assert.throws(() => repository.save(repository.read(), {lease: expiredLease}), {code: 'LEASE_FENCED'});
  });
});

test('automation: agenda atrasada por mais de 24 horas é recuperada uma vez', async t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx);
  orchestrator.init();
  const state = orchestrator.repository.read();
  const schedule = state.schedules[0];
  schedule.nextRunAt = new Date(Date.parse(orchestrator.now()) - 24 * 60 * 60 * 1000).toISOString();
  orchestrator.repository.save(state);
  orchestrator.resume();
  const plan = dueSchedules(orchestrator.repository.read(), Date.parse(orchestrator.now()), orchestrator.config);
  assert.equal(plan.due.length, 1);
  assert.equal(plan.due[0].coalesced, true);
  assert(plan.due[0].missedIntervals >= 12);
  await orchestrator.runOnce({freeTierConfirmed: true});
  const recovered = orchestrator.repository.read();
  assert.equal(recovered.runs.length, 1);
  assert.equal(recovered.runs[0].status, 'completed');
  assert(recovered.events.some((event) => event.type === 'scheduler' && event.details?.missedIntervals >= 12));
  assert(Date.parse(recovered.schedules[0].nextRunAt) > Date.parse(orchestrator.now()));
});

test('automation: execução de radar não tenta projetar etapa sem job', async t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx, {
    radarEngine: {
      fetch: async () => ({id: 'radar-run-fixture', signals: 2, newTopics: 1, observedTopics: 2, uniqueTopics: 3}),
    },
  });
  orchestrator.init();
  const configured = orchestrator.repository.read();
  configured.schedules[0].activity = 'radar';
  configured.schedules[0].id = 'radar';
  orchestrator.repository.save(configured);
  orchestrator.resume();
  const result = await orchestrator.runOnce({freeTierConfirmed: true});
  assert.equal(result.runs[0].status, 'completed', JSON.stringify(result.runs[0].error));
  const persisted = orchestrator.repository.read();
  assert.equal(persisted.runs[0].radarRunId, 'radar-run-fixture');
  assert.equal(persisted.steps.length, 0);
  assert.equal(orchestrator.repository.metrics().automation.steps, 0);
});

test('automation: correção mecânica limitada não promove rumor sem atribuição explícita', () => {
  const value = draft();
  value.claims[0].classification = 'rumor';
  value.claims[0].nature = 'rumor';
  value.claims[0].text = 'A rede registra 150 membros e 64 relatórios oficiais.';
  value.sections[0].paragraphs[0] = value.claims[0].text;
  const dossier = {
    sources: [{id: 'source-primary', type: 'primary-organization'}],
    evidence: [{
      id: 'evid-fixture',
      sourceId: 'source-primary',
      excerpt: 'The network has 150 registered members and contributed to 64 official reports.',
    }],
  };
  const changes = correctUnqualifiedRumorClaims(value, dossier);
  assert.equal(changes.length, 0);
  assert.equal(value.claims[0].classification, 'rumor');
  assert.equal(value.claims[0].nature, 'rumor');

  const qualified = structuredClone(value);
  qualified.claims[0].classification = 'rumor';
  qualified.claims[0].nature = 'rumor';
  qualified.claims[0].text = 'Rumor não confirmado: a rede registra 150 membros.';
  assert.equal(correctUnqualifiedRumorClaims(qualified, dossier).length, 0);
});

test('automation: correção mecânica de atribuição usa citação literal da evidência', () => {
  const value = draft();
  value.claims[1].classification = 'attributed';
  value.claims[1].nature = 'attributed-statement';
  value.claims[1].attribution = 'the researcher';
  value.claims[1].text = 'A pesquisadora destaca a necessidade de mais olhos humanos e envolvimento de diferentes origens.';
  value.sections[1].paragraphs[0] = value.claims[1].text;
  const dossier = {
    evidence: [{
      id: 'evid-fixture',
      excerpt: '"We need more human minds, more people with their eyes on the sky and on the data, both literally and figuratively," said the researcher.',
    }],
  };
  const change = correctAttributedQuoteFromFinding(value, dossier, {
    findingId: 'finding-attribution',
    severity: 'major',
    category: 'attribution',
    field: 'body',
    sectionIndex: 1,
    paragraphIndex: 0,
    claimIndex: 1,
    evidenceIds: ['evid-fixture'],
  });
  assert.equal(change.claimIndex, 1);
  assert.match(value.claims[1].text, /^“We need more human minds/);
  assert.equal(value.sections[1].paragraphs[0], value.claims[1].text);
});

test('automation: journal editorial reconcilia commit SQL após interrupção', async t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx);
  orchestrator.init();
  orchestrator.resume();
  await orchestrator.runOnce({freeTierConfirmed: true});
  const state = orchestrator.repository.read();
  const editorialId = state.jobs[0].result.editorialId;
  const faulty = new EditorialRepository(fx.dir, {fault: (point) => {
    if (point === 'after-record-write') {
      const error = new Error('interrupção simulada após commit SQL');
      error.simulatedInterruption = true;
      throw error;
    }
  }});
  const current = faulty.get(editorialId);
  const validated = transition(current, 'validated', {action: 'validate', reason: 'fixture validation', at, patch: {validation: {valid: true, contentHash: 'fixture'}, approval: null}});
  assert.throws(() => faulty.withLock(() => faulty.transaction([
    {relative: `editorial/data/records/${editorialId}.json`, bytes: Buffer.from(JSON.stringify(validated))},
    {relative: 'public/automation-recovery.txt', bytes: Buffer.from('recovery')},
  ])), {simulatedInterruption: true});
  assert.equal(fs.existsSync(path.join(fx.dir, 'editorial/data/transaction.json')), true);
  const recovery = orchestrator.recover('Recuperação de teste do journal.');
  assert.equal(recovery.journal.action, 'reconciled-forward');
  assert.equal(new EditorialRepository(fx.dir).get(editorialId).state, 'validated');
  assert.equal(fs.readFileSync(path.join(fx.dir, 'public/automation-recovery.txt'), 'utf8'), 'recovery');
});

test('automation: orçamento insuficiente deixa job deferred sem chamada', async t => {
  const fx = fixture(t);
  const repo = new NewsroomRepository(fx.dir);
  await repo.withLock(async () => {
    const state = repo.read();
    state.usage.push({id: 'budget-fixture', topicId: 'pauta-externa', provider: 'groq', model: 'openai/gpt-oss-120b', at, status: 'complete', reservedTokens: 50000, chargedTokens: 50000, actualTokens: 50000});
    repo.save(state);
  });
  const orchestrator = makeOrchestrator(fx);
  orchestrator.init();
  orchestrator.resume();
  const result = await orchestrator.runOnce({freeTierConfirmed: true});
  assert.equal(orchestrator.repository.read().jobs[0].status, 'deferred', JSON.stringify(orchestrator.repository.read().jobs[0].error));
});

test('automation: falha de provedor e revisão bloqueante são preservadas', async t => {
  const fx = fixture(t);
  const failing = makeOrchestrator(fx, {writeTransport: async () => new Response('', {status: 500})});
  failing.init();
  failing.resume();
  const failed = await failing.runOnce({freeTierConfirmed: true});
  assert.equal(failing.repository.read().jobs[0].status, 'failed', JSON.stringify(failing.repository.read().jobs[0].error));

  const fx2 = fixture(t);
  const blocking = makeOrchestrator(fx2, {reviewTransport: reviewTransport({...reviewFixture(), result: 'changes-required', findings: [{findingId: 'f1', severity: 'major', category: 'factual', field: 'body', sectionIndex: 0, paragraphIndex: 0, claimIndex: 0, evidenceIds: ['evid-fixture'], message: 'Ajustar', justification: 'Fixture', suggestion: 'Ajustar'}]})});
  blocking.init();
  blocking.resume();
  const blocked = await blocking.runOnce({freeTierConfirmed: true});
  assert.equal(blocking.repository.read().jobs[0].status, 'blocked', JSON.stringify(blocking.repository.read().jobs[0].error));
  assert.equal(new EditorialRepository(fx2.dir).list().length, 0);
});

test('automation: HTTP 503 é reagendado e credencial inválida suspende o provedor', async t => {
  const transientRoot = fixture(t);
  const transient = makeOrchestrator(transientRoot, {
    writeTransport: async () => new Response('', {status: 503, headers: {'retry-after': '1'}}),
  });
  transient.init();
  transient.resume();
  await transient.runOnce({freeTierConfirmed: true});
  const deferred = transient.repository.read().jobs[0];
  assert.equal(deferred.status, 'deferred', JSON.stringify(deferred.error));
  assert.equal(deferred.error.code, 'HTTP_503');
  assert.ok(Date.parse(deferred.nextAttemptAt) > Date.parse(at));

  const authRoot = fixture(t);
  const auth = makeOrchestrator(authRoot);
  auth.newsroom.write = async () => {
    throw Object.assign(new Error('Credencial inválida.'), {code: 'AUTH_FAILED', provider: 'groq'});
  };
  auth.init();
  auth.resume();
  await auth.runOnce({freeTierConfirmed: true});
  const blocked = auth.repository.read();
  assert.equal(blocked.jobs[0].status, 'blocked');
  assert.equal(blocked.providers.groq.status, 'credentials-invalid');
  assert(providerUnavailable(blocked, 'groq', new Date(Date.parse(at) + 3600000).toISOString()));
});

test('automation: circuit breaker abre após falhas classificadas do provedor', () => {
  const state = {providers: {}};
  const policy = {maxStageAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 60000, jitterRatio: 0, providerFailureThreshold: 2, providerCooldownMs: 5000};
  const failure = {code: 'HTTP_503', providerStatus: 'circuit-open'};
  recordProviderFailure(state, 'groq', failure, {now: at, policy});
  assert.equal(state.providers.groq.status, 'circuit-open');
  assert.equal(state.providers.groq.consecutiveFailures, 1);
  assert(providerUnavailable(state, 'groq', at));
});

test('automation: checkpoint inclui estado da automação e restaura em diretório isolado', t => {
  const fx = fixture(t);
  const orchestrator = makeOrchestrator(fx);
  orchestrator.init();
  const checkpoint = createCheckpoint(fx.dir, fx.storageConfig, fx.packageJson, key);
  const selected = selectSnapshot(fx.dir, fx.storageConfig, checkpoint.snapshotId);
  const verified = verifySnapshot(selected.directory, key, fx.storageConfig);
  assert.equal(verified.authenticated, true);
  assert.equal(verified.metrics.counts.automationSchedules, 1);
  const target = path.join(fx.dir, 'automation-restored');
  const restored = restoreSnapshot({snapshotDir: selected.directory, key, config: fx.storageConfig, target});
  assert(restored.restoredFiles > 0);
  assert.equal(fs.existsSync(path.join(target, 'automation/data/state.json')), true);
  assert.equal(fs.existsSync(path.join(target, 'storage/data/operational.sqlcipher')), false);
});

test('automation: marcador ausente com banco existente bloqueia sem fallback JSON', t => {
  const fx = fixture(t);
  const marker = path.join(fx.dir, 'storage/data/operational.json');
  fs.unlinkSync(marker);
  const repository = new AutomationRepository(fx.dir);
  assert.throws(() => repository.init(), {code: 'BACKEND_UNAVAILABLE'});
  assert.equal(fs.existsSync(path.join(fx.dir, 'storage/data/operational.sqlcipher')), true);
  assert.equal(fs.existsSync(path.join(fx.dir, 'radar/data/state.json')), true);
});

test('automation: CLI status/plan/init retornam JSON e não publicam', t => {
  const fx = fixture(t);
  const cli = path.join(root, 'src/automation/cli.mjs');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--json', '--root', fx.dir], {encoding: 'utf8', timeout: 20000, env: {...process.env, PULSO_STORAGE_KEY: key.toString('base64url')}});
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(run('init').result.initialized, true);
  assert.equal(run('status').result.backend, 'sqlite');
  assert.equal(run('plan').result.paused, true);
  assert.equal(run('metrics').result.automation.initialized, true);
});
