import fs from 'node:fs';
import path from 'node:path';
import {atomicWrite, check, jsonBytes, readJson, sha256} from '../storage/common.mjs';
import {closeQuietly, openEncryptedDatabase} from '../storage/database.mjs';
import {loadStorageKey} from '../storage/env.mjs';
import {
  loadOperationalConfig,
  operationalPaths,
  readOperationalAssets,
  readOperationalEvents,
} from '../storage/operational.mjs';
import {scanOperationalBackups} from '../ops/backup.mjs';
import {collectHealth} from '../ops/health.mjs';
import {RadarRepository} from '../radar/repository.mjs';
import {RadarEngine} from '../radar/engine.mjs';
import {NewsroomRepository} from '../newsroom/repository.mjs';
import {NewsroomEngine} from '../newsroom/engine.mjs';
import {ReviewEngine} from '../newsroom/review/engine.mjs';
import {Repository as EditorialRepository} from '../editorial/repository.mjs';
import {EditorialEngine} from '../editorial/engine.mjs';
import {createPrivatePreview} from '../editorial/preview.mjs';
import {AutomationOrchestrator} from '../automation/orchestrator.mjs';

function pageOf(items, {page = 1, pageSize = 25} = {}) {
  const safePage = Math.min(Math.max(Number(page) || 1, 1), 100000);
  const safeSize = Math.min(Math.max(Number(pageSize) || 25, 1), 100);
  const start = (safePage - 1) * safeSize;
  return {
    items: items.slice(start, start + safeSize),
    pagination: {page: safePage, pageSize: safeSize, total: items.length, pages: Math.ceil(items.length / safeSize)},
  };
}

function text(value) {
  return String(value || '').toLocaleLowerCase('pt-BR');
}

function assetId(relative) {
  return sha256(relative).slice(0, 24);
}

function publicSettingSources(root) {
  const radar = readJson(path.join(root, 'radar/config.json'), 1048576);
  const newsroom = readJson(path.join(root, 'newsroom/config.json'), 1048576);
  const editorial = readJson(path.join(root, 'editorial/config.json'), 1048576);
  const automation = readJson(path.join(root, 'automation/config.json'), 1048576);
  return {
    radar: {
      retentionDays: radar.retentionDays,
      classificationVersion: radar.classification?.version || null,
      sourceCount: readJson(path.join(root, 'radar/sources.json'), 1048576).sources?.length ?? null,
    },
    research: {
      maxSourcesPerTopic: newsroom.research?.maxSourcesPerTopic,
      allowedHostCount: newsroom.research?.allowedHosts?.length ?? 0,
      cacheTtlMs: newsroom.research?.cacheTtlMs,
      minEvidenceChars: newsroom.research?.minEvidenceChars,
    },
    writing: {
      provider: newsroom.provider,
      model: newsroom.models?.groq,
      maxTopicsPerRun: newsroom.maxTopicsPerRun,
      maxDailyTokens: newsroom.maxDailyTokens,
      maxMonthlySpendUsd: newsroom.maxMonthlySpendUsd,
    },
    review: {
      provider: newsroom.review?.provider,
      model: newsroom.review?.model,
      maxCallsPerTopic: newsroom.review?.maxCallsPerTopic,
      thinkingLevel: newsroom.review?.thinkingLevel,
    },
    images: {
      pythonConfigured: Boolean(process.env.PULSO_PYTHON_BIN),
      outputSizes: ['1600x900', '640x360'],
    },
    schedules: automation.schedules,
    aiLimits: {
      enabled: automation.ai?.enabled,
      maxDailyTokens: automation.maxDailyTokens,
      maxMonthlySpendUsd: automation.maxMonthlySpendUsd,
      maxConcurrentAiRequests: automation.maxConcurrentAiRequests,
      freeTierConfirmed: automation.ai?.freeTierConfirmed,
    },
    publication: editorial.publicationPolicy,
    security: {
      automaticApproval: false,
      automaticPublication: false,
      emergencyPause: editorial.publicationPolicy?.emergencyPause,
      adminLoopbackOnly: true,
    },
  };
}

export class AdminDataService {
  constructor(root, {storageKey = null, now = () => new Date().toISOString()} = {}) {
    this.root = fs.realpathSync(path.resolve(root));
    this.storageKey = storageKey || loadStorageKey(this.root).key;
    this.now = now;
  }

  metrics() {
    return new AutomationOrchestrator(this.root, {now: this.now}).metrics();
  }

  dashboard() {
    const metrics = this.metrics();
    const newsroom = new NewsroomRepository(this.root).read();
    const automation = new AutomationOrchestrator(this.root, {now: this.now}).status();
    const editorial = new EditorialRepository(this.root).list();
    const states = Object.fromEntries(editorial.map((record) => [record.state, (editorial.filter((item) => item.state === record.state).length)]));
    const imagePending = Object.values(newsroom.topics).filter((item) => item.image?.status === 'image-pending' || item.status === 'image-pending').length;
    const events = readOperationalEvents(this.root, {key: this.storageKey, limit: 8});
    const dataRoot = path.dirname(path.dirname(operationalPaths(this.root, loadOperationalConfig(this.root)).data));
    const backups = scanOperationalBackups(path.join(dataRoot, 'backups'));
    return {
      source: 'local-operational',
      generatedAt: this.now(),
      cards: {
        capturedTopics: metrics.counts.radarTopics,
        availableTopics: (metrics.statuses.radarTopics?.new || 0) + (metrics.statuses.radarTopics?.queued || 0),
        dismissedTopics: metrics.statuses.radarTopics?.dismissed || 0,
        drafts: metrics.counts.drafts,
        validatedArticles: (states.validated || 0) + (states.approved || 0),
        publications: metrics.counts.publications,
        pendingImages: imagePending,
        blockedJobs: automation.jobs?.blocked || 0,
        operationalErrors: metrics.counts.operationalErrors,
        chargedTokens: metrics.ai.chargedTokens,
      },
      automation: {
        paused: automation.paused,
        nextRunAt: automation.nextRunAt,
        lastRunAt: automation.lastRunAt,
        automaticApproval: false,
        automaticPublication: false,
      },
      ai: {
        enabled: automation.ai.enabled,
        provider: automation.ai.provider,
        model: automation.ai.model,
        reviewProvider: automation.ai.reviewProvider,
        incompleteCalls: metrics.ai.incomplete,
      },
      editorialStates: states,
      lastBackup: backups.find((item) => !item.error) || null,
      recentActivity: events,
    };
  }

  radarList(query = {}) {
    const repo = new RadarRepository(this.root);
    const search = text(query.q);
    const items = repo.read().topics
      .filter((topic) => !query.category || topic.suggestedCategory === query.category)
      .filter((topic) => !query.status || topic.status === query.status)
      .filter((topic) => !query.source || topic.signals.some((signal) => text(signal.provider).includes(text(query.source)) || text(signal.organization).includes(text(query.source))))
      .filter((topic) => !query.from || topic.lastSeenAt >= query.from)
      .filter((topic) => !query.to || topic.lastSeenAt <= `${query.to}T23:59:59.999Z`)
      .filter((topic) => !search || text(topic.topic).includes(search) || text(topic.id).includes(search))
      .map((topic) => ({
        id: topic.id,
        title: topic.topic,
        category: topic.suggestedCategory,
        status: topic.status,
        priority: topic.priority,
        score: topic.score,
        editorialScore: topic.pulsoEditorial?.score ?? null,
        trendsScore: topic.pulsoTrends?.score ?? null,
        lastSeenAt: topic.lastSeenAt,
        sources: [...new Set(topic.signals.flatMap((signal) => [signal.provider, signal.organization]).filter(Boolean))].slice(0, 4),
        signalCount: topic.signals.length,
        statusReason: topic.statusReason || null,
      }))
      .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt));
    return {
      ...pageOf(items, query),
      filters: {
        categories: ['tecnologia', 'ia', 'games', 'espaco', 'tendencias'],
        statuses: [...new Set(repo.read().topics.map((topic) => topic.status))].sort(),
      },
      externalFetchBlocked: true,
    };
  }

  radarDetail(id) {
    const topic = new RadarEngine(new RadarRepository(this.root)).show(id);
    return {
      id: topic.id,
      title: topic.topic,
      category: topic.suggestedCategory,
      status: topic.status,
      reason: topic.statusReason || null,
      score: topic.score,
      assessment: {
        priority: topic.priority,
        breakdown: topic.scoreBreakdown,
        editorial: topic.pulsoEditorial || null,
        trends: topic.pulsoTrends || null,
        classificationReason: topic.classificationReason,
      },
      signals: topic.signals,
      sources: topic.sourceReferences,
      history: topic.history,
      duplicateReferences: topic.duplicateReferences || [],
      researchQueries: topic.researchQueries || [],
    };
  }

  async radarAction(id, action, {reason}) {
    check(['select', 'dismiss', 'reassess'].includes(action), 'ACTION', 'Ação de radar inválida.');
    const engine = new RadarEngine(new RadarRepository(this.root));
    if (action === 'select') return engine.setStatus(id, 'queued', reason || 'Seleção editorial pelo painel administrativo.');
    if (action === 'dismiss') {
      check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON', 'Informe o motivo do descarte.');
      return engine.setStatus(id, 'dismissed', reason);
    }
    return engine.reclassify({dryRun: false});
  }

  articlesList(query = {}) {
    const newsroom = Object.values(new NewsroomRepository(this.root).read().topics);
    const editorial = new EditorialRepository(this.root).list();
    const byEditorial = new Map(newsroom.map((item) => [item.editorialId, item]));
    const search = text(query.q);
    const items = editorial
      .filter((record) => !query.category || record.input.article.category === query.category)
      .filter((record) => !query.state || record.state === query.state)
      .filter((record) => !search || text(record.input.article.title).includes(search) || text(record.input.id).includes(search))
      .map((record) => ({
        editorialId: record.input.id,
        topicId: byEditorial.get(record.input.id)?.id || null,
        title: record.input.article.title,
        category: record.input.article.category,
        state: record.state,
        validation: record.validation?.valid ?? null,
        approval: Boolean(record.approval),
        policyAuthorization: Boolean(record.policyAuthorization),
        updatedAt: record.history?.at(-1)?.at || record.createdAt,
      }))
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    return {
      ...pageOf(items, query),
      filters: {states: [...new Set(editorial.map((record) => record.state))].sort()},
    };
  }

  articleDetail(topicId) {
    const newsroom = new NewsroomRepository(this.root);
    const engine = new NewsroomEngine(newsroom);
    const item = engine.show(topicId);
    const editorial = item.editorialId ? new EditorialRepository(this.root).get(item.editorialId) : null;
    let quality = null;
    try {
      if (item.draft && item.verification) quality = engine.quality(topicId);
    } catch {}
    const review = new ReviewEngine(newsroom).status(topicId);
    return {
      topicId,
      editorialId: item.editorialId || null,
      status: item.status,
      title: item.draft?.title || item.topic,
      category: item.category,
      draft: item.draft || null,
      verification: item.verification || null,
      quality,
      sources: item.dossier?.sources || [],
      evidence: item.dossier?.evidence || [],
      claims: item.draft?.claims || [],
      review,
      reviews: item.reviews || [],
      image: item.image || null,
      editorial: editorial ? {
        state: editorial.state,
        validation: editorial.validation || null,
        approval: editorial.approval || null,
        policyAuthorization: editorial.policyAuthorization || null,
        history: editorial.history || [],
      } : null,
      editable: Boolean(item.draft && item.editorialId && !item.synthetic),
      approvalPerformed: false,
      publicationPerformed: false,
    };
  }

  async reviseArticle(topicId, {title, summary, reason, userId}) {
    check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON', 'Informe o motivo da revisão.');
    check(typeof title === 'string' && title.trim().length >= 5 && title.length <= 180, 'INPUT', 'Título inválido.');
    check(typeof summary === 'string' && summary.trim().length >= 20 && summary.length <= 500, 'INPUT', 'Resumo inválido.');
    const repo = new NewsroomRepository(this.root);
    const current = repo.get(topicId);
    check(current?.draft, 'STATE', 'Rascunho indisponível.');
    const draft = {...current.draft, title: title.trim(), summary: summary.trim()};
    return new NewsroomEngine(repo).reviseDraft(topicId, draft, {reason: `${reason.trim()} [admin:${userId}]`});
  }

  async verifyArticle(topicId) {
    const newsroom = new NewsroomRepository(this.root);
    const item = newsroom.get(topicId);
    check(item, 'NOT_FOUND', 'Pauta não encontrada no newsroom.');
    const results = {};
    if (['draft-generated', 'review-required', 'image-pending', 'ready-to-import'].includes(item.status)) {
      results.newsroom = await new NewsroomEngine(newsroom).verify(topicId);
    }
    if (item.editorialId) {
      const editorial = new EditorialRepository(this.root);
      if (editorial.exists(item.editorialId)) {
        const record = editorial.get(item.editorialId);
        if (record.state === 'draft') results.editorial = new EditorialEngine(editorial).validate(item.editorialId).result;
        else results.editorial = {alreadyValidated: record.state !== 'draft', state: record.state, valid: Boolean(record.validation?.valid)};
      }
    }
    check(Object.keys(results).length, 'STATE', 'Nenhuma validação aplicável ao estado atual.');
    return results;
  }

  previewArticle(topicId) {
    const newsroom = new NewsroomRepository(this.root);
    const record = newsroom.get(topicId);
    check(record?.editorialId, 'STATE', 'Registro editorial indisponível para prévia.');
    const target = path.join(this.root, 'reports/evidence/latest/admin-preview');
    return createPrivatePreview(new EditorialRepository(this.root), record.editorialId, {target});
  }

  images() {
    const assets = readOperationalAssets(this.root, {key: this.storageKey});
    const newsroom = new NewsroomRepository(this.root).read();
    const byEditorial = new Map(Object.values(newsroom.topics).flatMap((item) => [
      [item.id, item],
      ...(item.editorialId ? [[item.editorialId, item]] : []),
    ]));
    return assets
      .filter((asset) => /^image\//.test(asset.media_type))
      .map((asset) => {
        const topicId = asset.path.match(/(?:newsroom|editorial)\/data\/incoming\/(newsroom-[a-z0-9-]+)/)?.[1] || asset.topic_id || null;
        const record = byEditorial.get(topicId) || null;
        return {
          id: assetId(asset.path),
          topicId,
          articleTitle: record?.draft?.title || record?.topic || 'Associação indisponível',
          name: path.posix.basename(asset.path),
          mediaType: asset.media_type,
          bytes: asset.content.length,
          sha256: asset.sha256,
          status: record?.image?.status || 'associated',
          rights: record?.image?.manifest || null,
          url: `/api/images/${assetId(asset.path)}/content`,
        };
      })
      .sort((left, right) => String(right.topicId).localeCompare(String(left.topicId)));
  }

  imageContent(id) {
    const asset = readOperationalAssets(this.root, {key: this.storageKey}).find((item) => assetId(item.path) === id);
    check(asset && /^image\//.test(asset.media_type), 'NOT_FOUND', 'Imagem não encontrada.');
    return asset;
  }

  publications(query = {}) {
    const articles = readJson(path.join(this.root, 'content/articles.json'), 8388608);
    const records = new EditorialRepository(this.root).list();
    const editorialBySlug = new Map(records.map((record) => [record.input.article.slug, record]));
    const search = text(query.q);
    const items = articles
      .filter((article) => !query.category || article.category === query.category)
      .filter((article) => !search || text(article.title).includes(search))
      .map((article) => {
        const record = editorialBySlug.get(article.slug) || null;
        return {
        id: record?.input?.id || article.slug,
        title: article.title,
        slug: article.slug,
        category: article.category,
        publishedAt: article.updatedAt || article.date || record?.receipt?.publishedAt || null,
        state: 'published',
        seo: {
          canonical: `https://pulsobit.tech/noticias/${article.slug}.html`,
          description: article.summary,
          image: article.image || null,
        },
        history: record?.history || [],
      };})
      .sort((left, right) => String(right.publishedAt).localeCompare(String(left.publishedAt)));
    return pageOf(items, query);
  }

  automation() {
    const orchestrator = new AutomationOrchestrator(this.root, {now: this.now});
    const state = orchestrator.repository.readOrNull();
    return {
      status: orchestrator.status(),
      plan: orchestrator.plan(),
      jobs: orchestrator.jobs({limit: 100}).map((job) => ({
        id: job.id,
        runId: job.runId,
        topicId: job.topicId,
        status: job.status,
        stage: job.stage,
        attempts: job.attempts,
        error: job.error || null,
        steps: state?.steps?.filter((step) => step.jobId === job.id).slice(-20) || [],
        retryHistory: (job.retryHistory || []).slice(-3),
      })),
      runs: orchestrator.history({limit: 30}).map((run) => ({
        id: run.id,
        scheduleId: run.scheduleId,
        activity: run.activity,
        mode: run.mode,
        status: run.status,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        summary: run.summary ? {
          selected: run.summary.selected,
          remaining: run.summary.remaining,
          results: run.summary.results?.length,
        } : null,
        error: run.error || null,
      })),
      events: state?.events?.slice(-60).reverse() || [],
      controls: {
        pauseAllowed: state?.control?.paused !== true,
        resumeBlocked: true,
        realRunBlocked: true,
        simulationAllowed: true,
        reason: 'Retomada real e ações com custo permanecem bloqueadas nesta versão.',
      },
    };
  }

  async automationAction(action, {reason, userId}) {
    const orchestrator = new AutomationOrchestrator(this.root, {now: this.now});
    if (action === 'pause') {
      check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON', 'Informe o motivo da pausa.');
      return orchestrator.pause(`${reason.trim()} [admin:${userId}]`);
    }
    if (action === 'simulate') return {dryRun: true, ...orchestrator.plan(), externalCalls: false, persistentChanges: false};
    check(action === 'job', 'ACTION', 'Ação de automação inválida.');
    return {restartAuthorized: false, reason: 'Retomada real bloqueada; apenas inspeção e simulação estão disponíveis.'};
  }

  aiUsage() {
    const config = loadOperationalConfig(this.root);
    const paths = operationalPaths(this.root, config);
    let db;
    try {
      db = openEncryptedDatabase(paths.database, this.storageKey, {readonly: true});
      const rows = db.prepare(`SELECT attempt_id, topic_id, provider, model, at, status, error_code,
        reserved_tokens, charged_tokens, actual_tokens, input_tokens, output_tokens, reasoning_tokens,
        duration_ms, canonical_json FROM ai_calls ORDER BY at DESC`).all();
      const calls = rows.map((row) => {
        let metadata = {};
        try { metadata = JSON.parse(row.canonical_json); } catch {}
        return {
          id: row.attempt_id,
          topicId: row.topic_id,
          provider: row.provider,
          model: row.model,
          at: row.at,
          status: row.status,
          errorCode: row.error_code,
          reserved: row.reserved_tokens,
          charged: row.charged_tokens,
          actual: row.actual_tokens,
          input: row.input_tokens,
          output: row.output_tokens,
          reasoning: row.reasoning_tokens,
          durationMs: row.duration_ms,
          stage: metadata.stage || metadata.task || metadata.purpose || 'não informado',
        };
      });
      const totals = calls.reduce((total, call) => {
        total.calls++;
        total.reserved += call.reserved || 0;
        total.charged += call.charged || 0;
        total.actual += call.actual || 0;
        total.input += call.input || 0;
        total.output += call.output || 0;
        total.reasoning += call.reasoning || 0;
        if (call.status !== 'complete') total.incomplete++;
        total.byStage[call.stage] = (total.byStage[call.stage] || 0) + (call.charged || 0);
        const period = String(call.at || '').slice(0, 10) || 'indisponível';
        total.byPeriod[period] = (total.byPeriod[period] || 0) + (call.charged || 0);
        return total;
      }, {calls: 0, incomplete: 0, reserved: 0, actual: 0, charged: 0, input: 0, output: 0, reasoning: 0, byStage: {}, byPeriod: {}});
      return {
        available: true,
        providers: [
          {provider: 'groq', model: 'openai/gpt-oss-120b', role: 'redação', enabled: false, credentialConfigured: Boolean(process.env.GROQ_API_KEY)},
          {provider: 'gemini', model: 'gemini-3.5-flash-lite', role: 'revisão', enabled: false, credentialConfigured: Boolean(process.env.GEMINI_API_KEY)},
        ],
        totals,
        recentCalls: calls.slice(0, 50),
        freeTierClaim: 'não confirmada',
        financialConversion: null,
      };
    } catch (error) {
      return {available: false, reason: error.message || 'Dados de consumo indisponíveis.'};
    } finally {
      closeQuietly(db);
    }
  }

  system() {
    try {
      const health = collectHealth(this.root, {key: this.storageKey});
      return {available: true, environment: 'local', currentVersion: readJson(path.join(this.root, 'package.json')).version, health};
    } catch (error) {
      return {available: false, environment: 'local', currentVersion: readJson(path.join(this.root, 'package.json')).version, reason: error.message};
    }
  }

  settings() {
    return {
      source: 'local',
      ...publicSettingSources(this.root),
      editable: [
        {key: 'radar.retentionDays', label: 'Retenção do radar', min: 1, max: 365, value: readJson(path.join(this.root, 'radar/config.json')).retentionDays},
        {key: 'automation.maxArticlesPerDay', label: 'Máximo diário da automação', min: 1, max: 3, value: readJson(path.join(this.root, 'automation/config.json')).maxArticlesPerDay},
        {key: 'editorial.maxContentAgeHours', label: 'Idade máxima de conteúdo', min: 24, max: 720, value: readJson(path.join(this.root, 'editorial/config.json')).publicationPolicy.limits.maxContentAgeHours},
      ],
      readOnlyReason: 'Apenas os três limites operacionais acima são editáveis. Chaves, credenciais, publicação e bloqueios globais são somente leitura.',
    };
  }

  updateSetting(key, value, userId) {
    const allowed = {
      'radar.retentionDays': {file: 'radar/config.json', min: 1, max: 365, apply: (config, number) => { config.retentionDays = number; }},
      'automation.maxArticlesPerDay': {file: 'automation/config.json', min: 1, max: 3, apply: (config, number) => { config.maxArticlesPerDay = number; }},
      'editorial.maxContentAgeHours': {file: 'editorial/config.json', min: 24, max: 720, apply: (config, number) => { config.publicationPolicy.limits.maxContentAgeHours = number; }},
    };
    const rule = allowed[key];
    check(rule, 'SETTING', 'Configuração não editável.');
    const number = Number(value);
    check(Number.isInteger(number) && number >= rule.min && number <= rule.max, 'SETTING', `Valor deve ser inteiro entre ${rule.min} e ${rule.max}.`);
    const file = path.join(this.root, rule.file);
    const before = fs.readFileSync(file);
    const config = JSON.parse(before.toString('utf8'));
    rule.apply(config, number);
    const bytes = jsonBytes(config);
    const lock = path.join(this.root, '.admin-config.lock');
    try {
      fs.mkdirSync(lock);
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw Object.assign(new Error('Outra alteração administrativa está em andamento.'), {code: 'ADMIN_CONFIG_BUSY'});
      }
      throw error;
    }
    try {
      atomicWrite(file, bytes);
      if (key.startsWith('radar.')) new RadarRepository(this.root);
      if (key.startsWith('automation.')) new AutomationOrchestrator(this.root, {now: this.now});
      if (key.startsWith('editorial.')) new EditorialRepository(this.root);
    } catch (error) {
      atomicWrite(file, before);
      throw error;
    } finally {
      fs.rmdirSync(lock);
    }
    return {key, value: number, updatedBy: userId};
  }

}
