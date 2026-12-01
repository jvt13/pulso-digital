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
import {operationalBackupRetentionPlan, scanOperationalBackups} from '../ops/backup.mjs';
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
import {evaluatePublicationEligibility} from '../newsroom/publication-eligibility.mjs';
import {classifyEditorialRisk} from '../editorial/publication-policy.mjs';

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

const STATUS_LABELS = {
  new: 'Nova',
  queued: 'Na fila',
  deferred: 'Adiada',
  dismissed: 'Descartada',
  'draft-generated': 'Rascunho gerado',
  'review-required': 'Revisão necessária',
  'image-pending': 'Imagem pendente',
  'ready-to-import': 'Pronta para importar',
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
  planned: 'Planejada',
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
  'awaiting-human-approval': 'Aguardando aprovação humana',
  'queued-for-human-approval': 'Na fila para aprovação humana',
  'ready-for-manual-publish': 'Pronta para publicação manual',
  'simulation-eligible': 'Elegível em simulação',
  'simulation-human-approval-required': 'Simulação exige aprovação humana',
};

const CATEGORY_LABELS = {
  tecnologia: 'Tecnologia',
  ia: 'Inteligência artificial',
  games: 'Games',
  espaco: 'Espaço',
  tendencias: 'Tendências',
};

const ACTION_LABELS = {
  login: 'Login realizado',
  logout: 'Sessão encerrada',
  'admin-user-created': 'Credencial administrativa criada',
  'radar-select': 'Pauta selecionada',
  'radar-dismiss': 'Pauta descartada',
  'radar-reassess': 'Radar reavaliado',
  'article-revise': 'Redação revisada',
  'article-private-preview': 'Prévia privada gerada',
  'article-verify': 'Validação editorial executada',
  'automation-pause': 'Automação pausada',
  'automation-simulate': 'Automação simulada',
  'automation-retry': 'Job reenfileirado em sandbox',
  'setting-update': 'Configuração atualizada',
  'password-changed': 'Senha administrativa alterada',
  'sessions-revoked-all': 'Sessões administrativas revogadas',
  'provider-confirm-available': 'Disponibilidade de provedor confirmada',
  'supervision-authorize': 'Autorização supervisionada criada',
  'supervision-stop': 'Execução supervisionada interrompida',
  'supervision-revoke': 'Autorização supervisionada revogada',
  'automation-init': 'Automação inicializada',
  'automation-state': 'Estado da automação atualizado',
  'publication-policy-evaluation': 'Política editorial avaliada',
  health: 'Monitoramento executado',
};

function statusLabel(value) {
  return STATUS_LABELS[value] || value || 'Indisponível';
}

function categoryLabel(value) {
  return CATEGORY_LABELS[value] || value || 'Sem editoria';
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
    resilience: automation.resilience || null,
    providerPolicy: automation.providerPolicy || null,
    publication: editorial.publicationPolicy,
    security: {
      automaticApproval: false,
      automaticPublication: false,
      emergencyPause: editorial.publicationPolicy?.emergencyPause,
      adminLoopbackOnly: true,
      sandboxPublicationEnabled: automation.sandboxPublicationEnabled === true,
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
        nextRunAt: automation.paused ? null : automation.nextRunAt,
        waitingForResume: automation.paused,
        lastRunAt: automation.lastRunAt,
        automaticApproval: false,
        automaticPublication: false,
        publicationMode: readJson(path.join(this.root, 'editorial/config.json')).publicationPolicy.mode,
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
      recentActivity: events.map((event) => ({
        ...event,
        actionLabel: ACTION_LABELS[event.action] || event.action,
      })),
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
        titleTranslation: null,
        category: topic.suggestedCategory,
        categoryLabel: categoryLabel(topic.suggestedCategory),
        status: topic.status,
        statusLabel: statusLabel(topic.status),
        priority: topic.priority,
        score: topic.score,
        editorialScore: topic.pulsoEditorial?.score ?? null,
        trendsScore: topic.pulsoTrends?.score ?? null,
        lastSeenAt: topic.lastSeenAt,
        sources: [...new Set(topic.signals.flatMap((signal) => [signal.provider, signal.organization]).filter(Boolean))].slice(0, 4),
        signalCount: topic.signals.length,
        statusReason: topic.statusReason || null,
        allowedActions: [
          ...(topic.status === 'new' ? ['select'] : []),
          ...(!['dismissed'].includes(topic.status) ? ['dismiss'] : []),
          'reassess',
        ],
      }))
      .sort((left, right) => (Number(right.editorialScore || right.score || 0) - Number(left.editorialScore || left.score || 0))
        || right.lastSeenAt.localeCompare(left.lastSeenAt));
    const sourceTopics = repo.read().topics;
    return {
      ...pageOf(items, query),
      filters: {
        categories: ['tecnologia', 'ia', 'games', 'espaco', 'tendencias'],
        statuses: [...new Set(sourceTopics.map((topic) => topic.status))].sort(),
        origins: [...new Set(sourceTopics.flatMap((topic) => topic.signals
          .flatMap((signal) => [signal.provider, signal.organization])
          .filter(Boolean)))].sort(),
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
      statusLabel: statusLabel(topic.status),
      categoryLabel: categoryLabel(topic.suggestedCategory),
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
      allowedActions: [
        ...(topic.status === 'new' ? ['select'] : []),
        ...(topic.status !== 'dismissed' ? ['dismiss'] : []),
        'reassess',
      ],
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
    const newsroomRepo = new NewsroomRepository(this.root);
    const newsroomEngine = new NewsroomEngine(newsroomRepo);
    const reviewEngine = new ReviewEngine(newsroomRepo);
    const newsroom = Object.values(newsroomRepo.read().topics);
    const editorial = new EditorialRepository(this.root).list();
    const byEditorial = new Map(newsroom.map((item) => [item.editorialId, item]));
    const search = text(query.q);
    const items = editorial
      .filter((record) => !query.category || record.input.article.category === query.category)
      .filter((record) => !query.state || record.state === query.state)
      .filter((record) => !search || text(record.input.article.title).includes(search) || text(record.input.id).includes(search))
      .map((record) => {
        const item = byEditorial.get(record.input.id) || null;
        let review = null;
        let quality = null;
        let eligibility = null;
        let risk = null;
        try {
          if (item?.draft) review = reviewEngine.status(item.id);
        } catch {}
        try {
          if (item?.draft && item.verification) quality = newsroomEngine.quality(item.id);
        } catch {}
        try {
          if (item?.draft) eligibility = evaluatePublicationEligibility(newsroomRepo, item.id);
        } catch {}
        try {
          if (item?.draft && item.dossier && eligibility && quality) {
            const latestReview = (item.reviews || []).find((entry) => entry.id === review?.latest?.id) || null;
            risk = classifyEditorialRisk({
              draft: item.draft,
              dossier: item.dossier,
              review: latestReview,
              eligibility,
              quality,
              validation: record.validation,
            });
          }
        } catch {}
        const blockers = [
          ...(eligibility?.errors || []).map((entry) => entry.code),
          ...(risk?.factors || []).filter((entry) => entry.severity === 'high').map((entry) => entry.code),
        ];
        return {
          editorialId: record.input.id,
          topicId: item?.id || null,
          title: record.input.article.title,
          category: record.input.article.category,
          categoryLabel: categoryLabel(record.input.article.category),
          state: record.state,
          stateLabel: statusLabel(record.state),
          validation: record.validation?.valid ?? null,
          approval: Boolean(record.approval),
          policyAuthorization: Boolean(record.policyAuthorization),
          reviewStatus: review?.latest?.status || null,
          reviewStatusLabel: review ? statusLabel(review.latest?.status || 'pending') : 'Não iniciada',
          reviewResult: review?.latest?.result || null,
          reviewStale: review?.stale ?? true,
          qualityScore: quality?.score ?? null,
          evidenceCoverage: quality?.coverage ?? review?.evidenceCoverage?.length ?? null,
          riskLevel: risk?.level || null,
          eligibilityStatus: eligibility?.status || null,
          eligibilityLabel: statusLabel(eligibility?.status),
          blockers: [...new Set(blockers)],
          updatedAt: record.history?.at(-1)?.at || record.createdAt,
        };
      })
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    return {
      ...pageOf(items, query),
      filters: {states: [...new Set(editorial.map((record) => record.state))].sort()},
      publicationMode: new EditorialRepository(this.root).config.publicationPolicy.mode,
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
    const eligibility = evaluatePublicationEligibility(newsroom, topicId);
    const latestReview = (item.reviews || []).find((entry) => entry.id === review.latest?.id) || null;
    const risk = quality ? classifyEditorialRisk({
      draft: item.draft,
      dossier: item.dossier,
      review: latestReview,
      eligibility,
      quality,
      validation: editorial?.validation,
    }) : null;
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
      reviewStatus: {
        state: review.latest?.status || 'pending',
        result: review.latest?.result || null,
        stale: review.stale,
        reviewId: review.latest?.id || null,
        contentHash: review.contentHash,
      },
      eligibility,
      risk,
      blockers: [...new Set([
        ...(eligibility.errors || []).map((entry) => entry.code),
        ...(risk?.factors || []).filter((entry) => entry.severity === 'high').map((entry) => entry.code),
      ])],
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
    const result = createPrivatePreview(new EditorialRepository(this.root), record.editorialId, {target});
    return {...result, url: `/api/preview/current/${result.articleHtml.replace(/^site\//, '')}`};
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
      .filter((article) => !query.from || String(article.updatedAt || article.date || '').slice(0, 10) >= query.from)
      .filter((article) => !query.to || String(article.updatedAt || article.date || '').slice(0, 10) <= query.to)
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
        authorizationType: record?.receipt?.authorizationType || (record?.approval ? 'human' : 'unknown'),
        availability: {local: true, remoteVerified: false},
      };})
      .sort((left, right) => String(right.publishedAt).localeCompare(String(left.publishedAt)));
    return pageOf(items, query);
  }

  automation() {
    const orchestrator = new AutomationOrchestrator(this.root, {now: this.now});
    const state = orchestrator.repository.readOrNull();
    const topics = new NewsroomRepository(this.root).read().topics;
    const jobs = orchestrator.jobs({limit: 100}).map((job) => {
      const topic = topics[job.topicId] || null;
      return {
        id: job.id,
        runId: job.runId,
        topicId: job.topicId,
        topicTitle: job.topicTitle || topic?.draft?.title || topic?.topic || job.topicId,
        status: job.status,
        statusLabel: statusLabel(job.status),
        stage: job.stage,
        stageLabel: statusLabel(job.stage),
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        attemptsRemaining: Math.max(0, (job.maxAttempts || 1) - (job.attempts || 0)),
        nextAttemptAt: job.nextAttemptAt || null,
        failureClass: job.failureClass || null,
        failureReason: job.error?.message || null,
        requiresHuman: Boolean(job.requiresHuman),
        retryable: ['failed', 'blocked', 'deferred'].includes(job.status) && !job.requiresHuman,
        retryBlockedReason: job.requiresHuman ? 'Intervenção humana ou confirmação explícita necessária.'
          : job.attemptsRemaining === 0 ? 'Limite de tentativas esgotado.'
            : null,
        error: job.error || null,
        steps: state?.steps?.filter((step) => step.jobId === job.id).slice(-20) || [],
        retryHistory: (job.retryHistory || []).slice(-3),
        result: job.result || null,
      };
    });
    return {
      status: orchestrator.status(),
      plan: orchestrator.plan(),
      jobs,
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
        sandboxRetryAllowed: true,
        reason: 'Retomada real e ações com custo permanecem bloqueadas nesta versão.',
      },
    };
  }

  retryAutomationJob(jobId, {reason, userId}) {
    check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON', 'Informe o motivo do reprocessamento.');
    const orchestrator = new AutomationOrchestrator(this.root, {now: this.now});
    const state = orchestrator.repository.read();
    const job = state.jobs.find((entry) => entry.id === jobId);
    check(job, 'NOT_FOUND', 'Job de automação não encontrado.');
    check(job.status !== 'running', 'STATE', 'Job em execução não pode ser reenfileirado.');
    check(['failed', 'blocked', 'deferred'].includes(job.status), 'STATE', 'Somente jobs bloqueados, adiados ou com falha podem ser reenfileirados.');
    check(!job.requiresHuman, 'STATE', 'Job exige intervenção humana; o reprocessamento manual não pode contornar este bloqueio.');
    check((job.maxAttempts || 1) - (job.attempts || 0) > 0, 'STATE', 'Limite de tentativas esgotado; abra um novo ciclo autorizado.');
    job.retryHistory = [...(job.retryHistory || []), {
      at: this.now(),
      priorStatus: job.status,
      priorError: job.error,
      reason: `${reason.trim()} [admin:${userId}]`,
      sandbox: true,
    }];
    job.status = 'queued';
    job.stage = 'retry-queued';
    job.nextAttemptAt = this.now();
    job.retryStage = job.failureClass === 'recoverable'
      ? (job.error?.code === 'RESEARCH_INSUFFICIENT' ? 'research' : 'write')
      : null;
    job.requiresHuman = false;
    job.updatedAt = this.now();
    orchestrator.repository.save(state);
    return {jobId, status: job.status, nextAttemptAt: job.nextAttemptAt, sandboxOnly: true};
  }

  confirmProviderAvailability(provider, {reason, userId}) {
    check(['groq', 'gemini'].includes(provider), 'PROVIDER', 'Provedor administrativo inválido.');
    check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON', 'Informe como a disponibilidade foi confirmada.');
    const orchestrator = new AutomationOrchestrator(this.root, {now: this.now});
    const state = orchestrator.repository.read();
    state.providers ||= {};
    state.providers[provider] = {
      ...(state.providers[provider] || {}),
      status: 'healthy',
      consecutiveFailures: 0,
      nextProbeAt: null,
      lastConfirmedAt: this.now(),
      lastConfirmedBy: userId,
      confirmationReason: reason.trim(),
    };
    orchestrator.repository.save(state);
    return {provider, status: 'healthy', confirmedAt: state.providers[provider].lastConfirmedAt, externalCallMade: false};
  }

  supervisionStatus() {
    return new AutomationOrchestrator(this.root, {now: this.now}).supervisionStatus();
  }

  authorizeSupervision(request, {userId}) {
    return new AutomationOrchestrator(this.root, {now: this.now}).authorizeSupervision(request, {actor: userId});
  }

  stopSupervision({reason, userId}) {
    return new AutomationOrchestrator(this.root, {now: this.now}).stopSupervision(reason, {actor: userId});
  }

  revokeSupervision({reason, userId}) {
    return new AutomationOrchestrator(this.root, {now: this.now}).revokeSupervision(reason, {actor: userId});
  }

  executeSupervision() {
    return new AutomationOrchestrator(this.root, {now: this.now}).executeSupervision();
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

  aiUsage(query = {}) {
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
          stage: metadata.stage || (metadata.operation ? `legacy-${metadata.operation}` : 'legacy-unclassified'),
          runId: metadata.runId || null,
          jobId: metadata.jobId || null,
        };
      }).filter((call) => (!query.from || String(call.at || '').slice(0, 10) >= query.from)
        && (!query.to || String(call.at || '').slice(0, 10) <= query.to)
        && (!query.provider || call.provider === query.provider)
        && (!query.model || call.model === query.model)
        && (!query.status || call.status === query.status));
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
      let providerHealth = {};
      try {
        providerHealth = new AutomationOrchestrator(this.root, {now: this.now}).repository.readOrNull()?.providers || {};
      } catch {}
      return {
        available: true,
        providers: [
          {provider: 'groq', model: 'openai/gpt-oss-120b', role: 'redação', enabled: false, credentialConfigured: Boolean(process.env.GROQ_API_KEY), quota: 'desconhecida', health: providerHealth.groq || null},
          {provider: 'gemini', model: 'gemini-3.5-flash-lite', role: 'revisão', enabled: false, credentialConfigured: Boolean(process.env.GEMINI_API_KEY), quota: 'desconhecida', health: providerHealth.gemini || null},
        ],
        totals,
        recentCalls: calls.slice(0, 50),
        daily: Object.entries(totals.byPeriod).map(([date, charged]) => ({date, charged})).sort((left, right) => right.date.localeCompare(left.date)),
        filters: {
          providers: [...new Set(rows.map((row) => row.provider).filter(Boolean))].sort(),
          models: [...new Set(rows.map((row) => row.model).filter(Boolean))].sort(),
          statuses: [...new Set(rows.map((row) => row.status).filter(Boolean))].sort(),
        },
        quotaStatement: 'Cotas e renovação não são inferidas quando o provedor não as informa.',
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
      const operational = operationalPaths(this.root, loadOperationalConfig(this.root));
      const dataRoot = path.dirname(path.dirname(operational.data));
      const backups = scanOperationalBackups(path.join(dataRoot, 'backups'));
      const policy = readJson(path.join(this.root, 'ops/backup-policy.json')).operational;
      return {
        available: true,
        environment: 'local',
        currentVersion: readJson(path.join(this.root, 'package.json')).version,
        health,
        backups,
        retentionSimulation: operationalBackupRetentionPlan(backups, policy),
        backupControls: {createEnabled: false, restoreEnabled: false, deleteEnabled: false, reason: 'Operações de escrita de backup permanecem fora do painel nesta fase.'},
      };
    } catch (error) {
      return {available: false, environment: 'local', currentVersion: readJson(path.join(this.root, 'package.json')).version, reason: error.message};
    }
  }

  settings() {
    const radarConfig = readJson(path.join(this.root, 'radar/config.json'));
    const automationConfig = readJson(path.join(this.root, 'automation/config.json'));
    const editorialConfig = readJson(path.join(this.root, 'editorial/config.json'));
    return {
      source: 'local',
      ...publicSettingSources(this.root),
      editable: [
        {key: 'radar.retentionDays', type: 'number', unit: 'dias', label: 'Retenção do radar', min: 1, max: 365, value: radarConfig.retentionDays},
        {key: 'automation.maxArticlesPerDay', type: 'number', unit: 'matérias/dia', label: 'Máximo diário da automação', min: 1, max: 3, value: automationConfig.maxArticlesPerDay},
        {key: 'editorial.maxContentAgeHours', type: 'number', unit: 'horas', label: 'Idade máxima de conteúdo', min: 24, max: 720, value: editorialConfig.publicationPolicy.limits.maxContentAgeHours},
        {
          key: 'editorial.publicationMode',
          type: 'select',
          label: 'Modo operacional',
          value: editorialConfig.publicationPolicy.mode,
          options: [
            {value: 'manual', label: 'Manual'},
            {value: 'assisted', label: 'Assistido'},
            {value: 'autonomous-controlled', label: 'Autônomo controlado (sandbox)'},
          ],
        },
      ],
      readOnlyReason: 'Apenas os limites acima e o modo operacional são editáveis. Chaves, credenciais, publicação real, fallback pago e bloqueios globais são somente leitura.',
    };
  }

  updateSetting(key, value, userId) {
    const allowed = {
      'radar.retentionDays': {type: 'number', file: 'radar/config.json', min: 1, max: 365, apply: (config, number) => { config.retentionDays = number; }},
      'automation.maxArticlesPerDay': {type: 'number', file: 'automation/config.json', min: 1, max: 3, apply: (config, number) => { config.maxArticlesPerDay = number; }},
      'editorial.maxContentAgeHours': {type: 'number', file: 'editorial/config.json', min: 24, max: 720, apply: (config, number) => { config.publicationPolicy.limits.maxContentAgeHours = number; }},
      'editorial.publicationMode': {type: 'select', file: 'editorial/config.json', options: ['manual', 'assisted', 'autonomous-controlled'], apply: (config, selected) => { config.publicationPolicy.mode = selected; }},
    };
    const rule = allowed[key];
    check(rule, 'SETTING', 'Configuração não editável.');
    let normalized;
    if (rule.type === 'select') {
      normalized = String(value);
      check(rule.options.includes(normalized), 'SETTING', 'Opção de configuração inválida.');
    } else {
      normalized = Number(value);
      check(Number.isInteger(normalized) && normalized >= rule.min && normalized <= rule.max, 'SETTING', `Valor deve ser inteiro entre ${rule.min} e ${rule.max}.`);
    }
    const file = path.join(this.root, rule.file);
    const before = fs.readFileSync(file);
    const config = JSON.parse(before.toString('utf8'));
    rule.apply(config, normalized);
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
    return {key, value: normalized, updatedBy: userId};
  }

}
