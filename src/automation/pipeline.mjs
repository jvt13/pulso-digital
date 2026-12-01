import {appendEvent, jobsToday} from './state.mjs';
import {
  classifyFailure,
  providerUnavailable,
  recordProviderFailure,
  recordProviderSuccess,
  retryPolicy,
} from './resilience.mjs';
import {canonicalJson, sha256} from '../storage/common.mjs';

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function classify(error) {
  const code = String(error?.code || 'ERROR');
  if (['BUDGET', 'RATE_LIMIT', 'REVIEW_BUDGET', 'BUDGET_EXHAUSTED'].includes(code)) return 'deferred';
  if (['AI_DISABLED', 'FREE_TIER_UNCONFIRMED', 'PAID_BLOCKED', 'CREDENTIALS', 'DETERMINISTIC_BLOCKED', 'REVIEW_CONTRACT', 'REVIEW_TOO_LARGE', 'REVIEW_BLOCKED', 'RESEARCH_INSUFFICIENT', 'MODEL_INSUFFICIENT', 'ELIGIBILITY_BLOCKED', 'BLOCKED'].includes(code)) return 'blocked';
  return 'failed';
}

export class Pipeline {
  constructor({repository, config, newsroom, reviewEngine, radarEngine, publicationEligibility, backup, editorialRepo = null, editorialEngineFactory = null, now = () => new Date().toISOString()}) {
    this.repository = repository;
    this.config = config;
    this.newsroom = newsroom;
    this.reviewEngine = reviewEngine;
    this.radarEngine = radarEngine;
    this.publicationEligibility = publicationEligibility;
    this.backup = backup;
    this.editorialRepo = editorialRepo;
    this.editorialEngineFactory = editorialEngineFactory;
    this.retryPolicy = retryPolicy(config);
    this.now = now;
  }

  _step(state, job, name, status, result = null, error = null) {
    const step = {
      id: this.repository.newId('step'),
      jobId: job.id,
      step: name,
      status,
      attempt: job.attempts || 1,
      startedAt: this.now(),
      finishedAt: status === 'running' ? null : this.now(),
      ...(result ? {result} : {}),
      ...(error ? {error: {code: error.code || 'ERROR', message: error.message || String(error)}} : {}),
    };
    state.steps.push(step);
    job.stage = name;
    job.updatedAt = this.now();
    return step;
  }

  _event(state, run, job, type, severity, message, details = {}) {
    appendEvent(state, {at: this.now(), type, severity, runId: run.id, jobId: job?.id || null, message, details}, this.config);
  }

  async runSelection(state, run, {
    persist,
    maxArticles = this.config.maxArticlesPerDay,
    provider = 'mock',
    model = 'mock-sintetico',
    freeTierConfirmed = false,
    fixture = null,
    writeTransport = null,
    reviewTransport = null,
    sandboxPublication = false,
  } = {}) {
    const remaining = Math.max(0, Math.min(maxArticles, this.config.maxArticlesPerDay - jobsToday(state)));
    if (!remaining) {
      this._event(state, run, null, 'pipeline', 'warning', 'Limite diário de matérias atingido.');
      run.summary = {selected: 0, remaining: 0, reason: 'DAILY_ARTICLE_LIMIT', jobs: []};
      return run;
    }
    const now = this.now();
    const plan = this.newsroom.plan({limit: remaining, now: Date.parse(now)});
    const retryJobs = state.jobs.filter((job) => ['deferred', 'queued'].includes(job.status)
      && (!job.nextAttemptAt || Date.parse(job.nextAttemptAt) <= Date.parse(now)));
    const selected = [];
    for (const candidate of plan.selected || []) {
      if (selected.length >= remaining) break;
      if (!selected.some((item) => item.id === candidate.id)) selected.push(candidate);
    }
    for (const job of retryJobs) {
      if (selected.length >= remaining) break;
      if (!selected.some((item) => item.id === job.topicId)) {
        selected.push(job.candidate || {id: job.topicId, topic: job.topicTitle || job.topicId, reasons: ['RETRY_PERSISTED']});
      }
    }
    run.summary = {
      selected: selected.length,
      remaining,
      decisions: (plan.decisions || []).map(({id, topic, category, eligible, reasons, editorialScore, trendsScore}) => ({
        id, topic, category, eligible, reasons, editorialScore, trendsScore,
      })),
      jobs: [],
      publications: [],
    };
    if (!selected.length) {
      this._event(state, run, null, 'pipeline', 'info', 'Nenhuma pauta elegível.');
      return run;
    }

    for (const candidate of selected) {
      let job = [...state.jobs].reverse().find((entry) => entry.topicId === candidate.id
        && ['deferred', 'queued'].includes(entry.status));
      if (!job) {
        job = {
          id: this.repository.newId('job'),
          runId: run.id,
          topicId: candidate.id,
          topicTitle: candidate.topic || candidate.id,
          candidate,
          status: 'queued',
          stage: 'planned',
          attempts: 0,
          maxAttempts: this.retryPolicy.maxStageAttempts,
          nextAttemptAt: null,
          createdAt: now,
          updatedAt: now,
          result: null,
          error: null,
          failureClass: null,
          retryStage: null,
          retryHistory: [],
        };
        state.jobs.push(job);
      } else {
        job.runId = run.id;
        job.candidate = candidate;
        job.topicTitle = candidate.topic || job.topicTitle || candidate.id;
        job.maxAttempts = Math.max(job.maxAttempts || 1, this.retryPolicy.maxStageAttempts);
        job.nextAttemptAt = null;
        job.error = null;
        job.status = 'queued';
        job.stage = 'retry-planned';
        job.updatedAt = now;
      }
      this._event(state, run, job, 'pipeline', 'info', 'Pauta selecionada.', {
        editorialScore: candidate.editorialScore,
        trendsScore: candidate.trendsScore,
        reasons: candidate.reasons,
        resumed: Boolean(job.attempts),
      });
      persist();

      const providerName = provider || this.config.ai.provider;
      const unavailable = providerUnavailable(state, providerName, now);
      if (unavailable) {
        job.status = 'blocked';
        job.error = {
          code: 'PROVIDER_SUSPENDED',
          message: 'Provedor suspenso por falha de credencial, cota ou circuit breaker.',
          details: unavailable,
        };
        job.failureClass = 'provider-blocked';
        job.requiresHuman = true;
        job.updatedAt = this.now();
        this._step(state, job, 'provider', 'blocked', null, job.error);
        this._event(state, run, job, 'provider', 'error', job.error.message, unavailable);
        run.summary.jobs.push({id: job.id, topicId: job.topicId, status: job.status, error: job.error});
        persist();
        continue;
      }

      while ((job.attempts || 0) < job.maxAttempts) {
        job.attempts = (job.attempts || 0) + 1;
        job.status = 'running';
        job.updatedAt = this.now();
        const retryStage = job.retryStage;
        job.retryStage = null;
        try {
          if (!this.config.ai.enabled) {
            throw Object.assign(new Error('IA real desativada na configuração da automação.'), {code: 'AI_DISABLED'});
          }
          if (!freeTierConfirmed || !this.config.ai.freeTierConfirmed) {
            throw Object.assign(new Error('Modalidade gratuita da IA não confirmada.'), {code: 'FREE_TIER_UNCONFIRMED'});
          }

          this._step(state, job, 'research', 'running');
          persist();
          let record;
          try {
            record = this.newsroom.show(candidate.id);
          } catch (error) {
            if (error?.code !== 'NOT_FOUND') throw error;
            record = {dossier: null};
          }
          if (!record.dossier || retryStage === 'research') {
            record = await this.newsroom.research(candidate.id, {
              force: retryStage === 'research',
              reason: retryStage === 'research' ? 'Recuperação automática de evidência insuficiente.' : undefined,
            });
          }
          this._step(state, job, 'research', 'completed', {
            status: record.status,
            evidence: record.dossier?.evidence?.length || 0,
            resumed: retryStage !== 'research',
          });
          if (record.status === 'research-insufficient' || !record.dossier || record.dossier.insufficient) {
            throw Object.assign(new Error('Pesquisa insuficiente.'), {code: 'RESEARCH_INSUFFICIENT'});
          }
          persist();

          record = this.newsroom.show(candidate.id);
          if (!record.draft || retryStage === 'write') {
            this._step(state, job, 'write', 'running');
            persist();
            await this.newsroom.write(candidate.id, {
              provider,
              model,
              freeTierConfirmed,
              transport: writeTransport || undefined,
              fixture: fixture || undefined,
              retryReason: retryStage === 'write' ? 'Nova redação solicitada após bloqueio editorial recuperável.' : 'Execução do orquestrador editorial.',
              runContext: {runId: run.id, jobId: job.id},
            });
            recordProviderSuccess(state, providerName, this.now());
            this._step(state, job, 'write', 'completed', {retry: retryStage === 'write'});
          } else {
            this._step(state, job, 'write', 'completed', {resumed: true, attemptId: record.ai?.attemptId || null});
          }
          persist();

          record = this.newsroom.show(candidate.id);
          let verification;
          if (record.verification?.valid && retryStage !== 'write') {
            verification = {id: candidate.id, status: record.status, verification: record.verification};
            this._step(state, job, 'verify', 'completed', {...verification.verification, resumed: true});
          } else {
            this._step(state, job, 'verify', 'running');
            verification = await this.newsroom.verify(candidate.id);
          }
          this._step(state, job, 'verify', verification.verification.valid ? 'completed' : 'blocked', verification.verification);
          persist();
          if (!verification.verification.valid) {
            const error = Object.assign(new Error('Validação determinística bloqueou o rascunho.'), {code: 'DETERMINISTIC_BLOCKED'});
            error.details = verification.verification.errors;
            throw error;
          }

          this._step(state, job, 'review', 'running');
          persist();
          const review = await this.reviewEngine.review(candidate.id, {
            provider: this.config.ai.reviewProvider,
            freeTierConfirmed,
            runContext: {runId: run.id, jobId: job.id},
          });
          recordProviderSuccess(state, this.config.ai.reviewProvider, this.now());
          this._step(state, job, 'review', review.review.result === 'pass' ? 'completed' : 'blocked', {
            result: review.review.result,
            findings: review.review.findings?.length || 0,
          });
          persist();
          if (review.review.result !== 'pass') {
            const error = Object.assign(new Error('Revisão semântica não autorizou o encaminhamento.'), {code: 'REVIEW_BLOCKED'});
            error.details = review.review.findings;
            throw error;
          }

          this._step(state, job, 'image', 'running');
          const image = await this.newsroom.prepareImage(candidate.id);
          this._step(state, job, 'image', 'completed', {status: image.status});
          persist();

          this._step(state, job, 'import', 'running');
          const imported = await this.newsroom.importDraft(candidate.id);
          this._step(state, job, 'import', 'completed', {
            editorialId: imported.editorialId,
            imageStatus: imported.imageStatus,
          });
          this._step(state, job, 'eligibility', 'running');
          const eligibility = this.publicationEligibility
            ? this.publicationEligibility(candidate.id)
            : {status: 'unknown', eligible: false, errors: [{code: 'ELIGIBILITY_NOT_CONFIGURED'}]};
          const eligibilityBlocked = !['awaiting-human-approval', 'eligible', 'already-published'].includes(eligibility.status);
          this._step(state, job, 'eligibility', eligibilityBlocked ? 'blocked' : 'completed', {
            status: eligibility.status,
            eligible: eligibility.eligible,
            errors: eligibility.errors?.map((item) => item.code) || [],
          });
          if (eligibilityBlocked) {
            const error = Object.assign(new Error('Política de elegibilidade bloqueou a publicação.'), {code: 'ELIGIBILITY_BLOCKED'});
            error.details = eligibility.errors;
            throw error;
          }

          const publicationMode = this.editorialRepo?.config?.publicationPolicy?.mode || 'manual';
          let publication = null;
          let approvalTrace = null;
          let policyDecisionStatus = null;
          if (sandboxPublication && publicationMode === 'autonomous-controlled') {
            const editorialEngine = this.editorialEngineFactory(this.editorialRepo);
            this._step(state, job, 'editorial-validation', 'running');
            editorialEngine.validate(imported.editorialId);
            this._step(state, job, 'editorial-validation', 'completed');
            this._step(state, job, 'publication-policy', 'running');
            const policy = await this.newsroom.publicationPolicy(candidate.id, {mode: publicationMode});
            policyDecisionStatus = policy.status;
            this._step(state, job, 'publication-policy', policy.status === 'simulation-eligible' ? 'completed' : 'blocked', {
              decisionId: policy.decisionId,
              status: policy.status,
              risk: policy.risk?.level,
              blockers: policy.blockers?.map((item) => item.code) || [],
            });
            if (policy.status !== 'simulation-eligible') {
              const error = Object.assign(new Error('Política autônoma não autorizou publicação simulada.'), {code: 'PUBLICATION_POLICY_BLOCKED'});
              error.details = {status: policy.status, blockers: policy.blockers, risk: policy.risk};
              throw error;
            }
            record = this.newsroom.show(candidate.id);
            const contextHash = sha256(canonicalJson({
              mode: publicationMode,
              dossier: record.dossier,
              review: this.reviewEngine.status(candidate.id).latest,
              image: record.image?.manifest || null,
              policyVersion: '1.0',
            }));
            this._step(state, job, 'automatic-approval', 'running');
            const authorized = editorialEngine.authorizePolicy(imported.editorialId, {
              decision: policy,
              contextHash,
              expiresAt: new Date(Date.parse(this.now()) + 30 * 86400000).toISOString(),
              reason: 'Aprovação automatizada por política determinística em sandbox.',
            });
            approvalTrace = {
              type: 'policy-automated',
              decisionId: policy.decisionId,
              contentHash: authorized.policyAuthorization.contentHash,
              contextHash,
              isolated: true,
            };
            this._step(state, job, 'automatic-approval', 'completed', approvalTrace);
            this._step(state, job, 'publication', 'running');
            const published = editorialEngine.publish(imported.editorialId, {policyContextHash: contextHash});
            publication = {
              editorialId: imported.editorialId,
              state: published.expected.state,
              idempotent: published.idempotent,
              changed: published.changed,
              receipt: published.receipt,
              output: published.expected,
            };
            this._step(state, job, 'publication', 'completed', {
              state: publication.state,
              changed: publication.changed,
              slug: publication.receipt?.slug,
            });
            run.summary.publications.push(publication);
          }

          job.status = 'completed';
          job.stage = publication ? 'published-sandbox' : 'completed';
          job.error = null;
          job.failureClass = null;
          job.nextAttemptAt = null;
          job.completedAt = this.now();
          job.result = {
            editorialId: imported.editorialId,
            imageStatus: imported.imageStatus,
            review: review.review.result,
            eligibility: eligibility.status,
            autonomousEligibility: policyDecisionStatus,
            eligibleForPublication: eligibility.eligible,
            publicationMode,
            automaticApproval: Boolean(approvalTrace),
            approvalTrace,
            publication,
          };
          job.updatedAt = this.now();
          this._event(state, run, job, 'pipeline', 'info', publication ? 'Publicação isolada concluída.' : 'Rascunho privado importado.', job.result);
          run.summary.jobs.push({id: job.id, topicId: job.topicId, status: job.status, result: job.result});
          persist();
          break;
        } catch (caught) {
          const failure = classifyFailure(caught, {
            stage: job.stage,
            attempt: job.attempts,
            now: this.now(),
            policy: this.retryPolicy,
          });
          const failureProvider = caught.provider || (failure.providerStatus ? providerName : null);
          if (failureProvider) recordProviderFailure(state, failureProvider, failure, {now: this.now(), policy: this.retryPolicy});
          job.failureClass = failure.kind;
          job.error = {
            code: failure.code,
            message: caught.message || failure.reason,
            details: caught.details || null,
            category: caught.category || failure.kind,
            provider: failureProvider,
            retryAfterSeconds: failure.retryAfterSeconds || null,
          };
          job.nextAttemptAt = failure.nextAttemptAt || null;
          job.requiresHuman = failure.requiresHuman;
          job.updatedAt = this.now();
          this._step(state, job, job.stage || 'unknown', failure.status, null, job.error);
          this._event(state, run, job, 'pipeline', failure.status === 'deferred' ? 'warning' : 'error', job.error.message, {
            code: job.error.code,
            failureClass: failure.kind,
            nextAttemptAt: job.nextAttemptAt,
            attempt: job.attempts,
            maxAttempts: job.maxAttempts,
          });
          const canRetryNow = failure.retryable && failure.kind !== 'temporary' && job.attempts < job.maxAttempts;
          if (canRetryNow) {
            job.retryStage = failure.retryStage;
            job.retryHistory.push({
              at: this.now(),
              attempt: job.attempts,
              code: failure.code,
              retryStage: failure.retryStage,
              reason: failure.reason,
            });
            job.status = 'queued';
            job.stage = `retry-${failure.retryStage}`;
            job.nextAttemptAt = this.now();
            persist();
            continue;
          }
          job.status = failure.status;
          job.stage = `blocked-${failure.kind}`;
          run.summary.jobs.push({id: job.id, topicId: job.topicId, status: job.status, error: job.error});
          persist();
          break;
        }
      }
    }
    return run;
  }

  async runRadar(state, run, {persist} = {}) {
    const result = await this.radarEngine.fetch({dryRun: false});
    run.summary = {
      radarRunId: result.id || null,
      signals: result.signals,
      newTopics: result.newTopics,
      observedTopics: result.observedTopics,
      uniqueTopics: result.uniqueTopics,
    };
    run.radarRunId = result.id || null;
    this._event(state, run, null, 'radar', 'info', 'Coleta do radar concluída.', run.summary);
    persist();
    return run;
  }

  async runHealth(state, run, {persist} = {}) {
    const metrics = this.repository.metrics();
    run.summary = {
      backend: metrics.backend,
      databaseBytes: metrics.databaseBytes,
      aiCalls: metrics.ai.calls,
      incomplete: metrics.ai.incomplete,
      reviews: metrics.reviews?.total || 0,
      imagesPending: metrics.statuses?.images?.['image-pending'] || 0,
      openJobs: state.jobs.filter((job) => ['queued', 'running', 'recovery-required'].includes(job.status)).length,
    };
    this._event(state, run, null, 'health', 'info', 'Health check concluído.', run.summary);
    persist();
    return run;
  }

  async runBackup(state, run, {persist} = {}) {
    const result = await this.backup();
    run.summary = result;
    state.control.lastBackupAt = this.now();
    this._event(state, run, null, 'backup', 'info', 'Backup concluído.', {snapshotId: result.snapshotId});
    persist();
    return run;
  }
}

export {classify, utcDay};
