import crypto from 'node:crypto';
import {check} from '../storage/common.mjs';

export const SUPERVISION_CONFIRMATION = 'AUTORIZAR-HOMOLOGACAO-REAL';
export const SUPERVISION_STATUSES = ['active', 'expired', 'revoked', 'stopped', 'completed'];

export function supervisionPolicy(config) {
  const value = {
    realExecutionEnabled: false,
    executionBridgeEnabled: false,
    authorizationTtlMs: 1800000,
    maxTopics: 1,
    maxWriteCalls: 2,
    maxReviewCalls: 2,
    maxTokens: 20000,
    requireResearchAuthorization: true,
    isolatedPublicationOnly: true,
    ...(config.homologation || {}),
  };
  check(value.realExecutionEnabled === false || value.realExecutionEnabled === true, 'SUPERVISION_CONFIG', 'Trava de homologação real inválida.');
  check(value.executionBridgeEnabled === false, 'SUPERVISION_CONFIG', 'Ponte de execução real deve permanecer desativada na fase A.');
  for (const key of ['authorizationTtlMs', 'maxTopics', 'maxWriteCalls', 'maxReviewCalls', 'maxTokens']) {
    check(Number.isInteger(value[key]) && value[key] > 0, 'SUPERVISION_CONFIG', `Limite de homologação inválido: ${key}.`);
  }
  check(value.maxTopics <= 1 && value.maxWriteCalls <= 2 && value.maxReviewCalls <= 2 && value.maxTokens <= 20000, 'SUPERVISION_CONFIG', 'Limites iniciais excedem a política da fase A.');
  check(value.requireResearchAuthorization === true && value.isolatedPublicationOnly === true, 'SUPERVISION_CONFIG', 'Pesquisa e publicação devem permanecer explicitamente autorizadas/isoladas.');
  return value;
}

export function activeSupervision(state, now = new Date().toISOString()) {
  const authorization = state?.control?.supervisedAuthorization || null;
  if (!authorization) return null;
  if (authorization.status === 'active' && Date.parse(authorization.expiresAt) <= Date.parse(now)) {
    authorization.status = 'expired';
    authorization.expiredAt = now;
  }
  return authorization;
}

export function assertSupervision(state, config, {
  now = new Date().toISOString(),
  topicId = null,
  stage = null,
} = {}) {
  const policy = supervisionPolicy(config);
  check(policy.realExecutionEnabled, 'SUPERVISION_DISABLED', 'Execução real está desabilitada nesta raiz.');
  const authorization = activeSupervision(state, now);
  check(authorization?.status === 'active', 'SUPERVISION_AUTH_REQUIRED', 'Autorização supervisionada ativa é obrigatória.');
  if (topicId) check(!authorization.topicId || authorization.topicId === topicId, 'SUPERVISION_TOPIC', 'Pauta fora da autorização supervisionada.');
  if (stage === 'research') check(authorization.researchExternal === true, 'SUPERVISION_RESEARCH', 'Pesquisa externa não foi autorizada.');
  if (stage === 'write') check(authorization.aiWrite === true, 'SUPERVISION_AI_WRITE', 'Redação real não foi autorizada.');
  if (stage === 'review') check(authorization.aiReview === true, 'SUPERVISION_AI_REVIEW', 'Revisão real não foi autorizada.');
  if (stage === 'publication') check(authorization.isolatedPublication === true, 'SUPERVISION_PUBLICATION', 'Publicação isolada não foi autorizada.');
  return {authorization, policy};
}

export function createSupervisionAuthorization(state, config, request, {
  now = new Date().toISOString(),
  actor = 'operador',
} = {}) {
  const policy = supervisionPolicy(config);
  check(policy.realExecutionEnabled, 'SUPERVISION_DISABLED', 'A fase A não autoriza execução real; habilite somente em raiz de homologação supervisionada.');
  check(request?.confirmation === SUPERVISION_CONFIRMATION, 'SUPERVISION_CONFIRMATION', 'Confirmação explícita ausente ou inválida.');
  check(request.provider === config.ai.provider && request.model === config.ai.model, 'SUPERVISION_MODEL', 'Provedor/modelo de redação diferem da configuração autorizada.');
  check(request.reviewProvider === config.ai.reviewProvider && request.reviewModel === config.ai.reviewModel, 'SUPERVISION_MODEL', 'Provedor/modelo de revisão diferem da configuração autorizada.');
  check(request.freeTierConfirmed === true, 'SUPERVISION_FREE_TIER', 'Gratuidade da conta não foi confirmada.');
  check(request.billingCompatibleZeroCost === true, 'SUPERVISION_BILLING', 'Faturamento compatível com custo zero não foi confirmado.');
  check(request.quotasVerified === true, 'SUPERVISION_QUOTA', 'Cotas efetivas da conta não foram verificadas.');
  check(request.paidFallbackDisabled === true && config.providerPolicy?.automaticPaidFallback === false, 'SUPERVISION_FALLBACK', 'Fallback pago deve permanecer desabilitado.');
  check(request.researchExternal === true, 'SUPERVISION_RESEARCH', 'A primeira homologação exige autorização explícita para pesquisa externa.');
  check(typeof request.aiWrite === 'boolean' && typeof request.aiReview === 'boolean', 'SUPERVISION_FLAGS', 'Autorizações de IA inválidas.');
  check(request.isolatedPublication === true, 'SUPERVISION_PUBLICATION', 'A primeira execução exige publicação exclusivamente isolada.');
  check(typeof request.idempotencyKey === 'string' && request.idempotencyKey.trim().length >= 8, 'SUPERVISION_IDEMPOTENCY', 'Chave idempotente obrigatória.');
  check(Number.isFinite(Date.parse(request.expiresAt)), 'SUPERVISION_AUTH_EXPIRED', 'Prazo de expiração obrigatório.');
  const previous = state.control.supervisedAuthorization;
  if (previous?.idempotencyKey === request.idempotencyKey.trim()) return previous;
  const current = activeSupervision(state, now);
  check(!current || ['expired', 'revoked', 'stopped', 'completed'].includes(current.status), 'SUPERVISION_ACTIVE', 'Já existe uma autorização supervisionada ativa.');
  const limits = {
    maxTopics: Math.min(policy.maxTopics, Number(request.maxTopics) || policy.maxTopics),
    maxWriteCalls: Math.min(policy.maxWriteCalls, Number(request.maxWriteCalls) || policy.maxWriteCalls),
    maxReviewCalls: Math.min(policy.maxReviewCalls, Number(request.maxReviewCalls) || policy.maxReviewCalls),
    maxTokens: Math.min(policy.maxTokens, Number(request.maxTokens) || policy.maxTokens),
  };
  const expiresAt = new Date(Math.min(Date.parse(now) + policy.authorizationTtlMs, Date.parse(request.expiresAt))).toISOString();
  check(Date.parse(expiresAt) > Date.parse(now), 'SUPERVISION_AUTH_EXPIRED', 'Prazo da autorização inválido.');
  const authorization = {
    id: `supervision-${crypto.randomUUID()}`,
    idempotencyKey: request.idempotencyKey.trim(),
    status: 'active',
    actor,
    createdAt: now,
    expiresAt,
    provider: request.provider,
    model: request.model,
    reviewProvider: request.reviewProvider,
    reviewModel: request.reviewModel,
    topicId: request.topicId || null,
    researchExternal: true,
    aiWrite: request.aiWrite,
    aiReview: request.aiReview,
    isolatedPublication: true,
    publicPublication: false,
    automaticContinuous: false,
    paidServices: false,
    freeTierConfirmedAt: now,
    billingCompatibleZeroCost: true,
    quotasVerifiedAt: now,
    limits,
    usage: {topics: 0, writeCalls: 0, reviewCalls: 0, tokens: 0},
  };
  state.control.supervisedAuthorization = authorization;
  return authorization;
}

export function updateSupervisionUsage(authorization, delta, now = new Date().toISOString()) {
  check(authorization?.status === 'active', 'SUPERVISION_AUTH_REQUIRED', 'Autorização supervisionada inativa.');
  check(Date.parse(authorization.expiresAt) > Date.parse(now), 'SUPERVISION_AUTH_EXPIRED', 'Autorização supervisionada expirada.');
  const current = authorization.usage || {topics: 0, writeCalls: 0, reviewCalls: 0, tokens: 0};
  const usage = {
    topics: current.topics + Number(delta.topics || 0),
    writeCalls: current.writeCalls + Number(delta.writeCalls || 0),
    reviewCalls: current.reviewCalls + Number(delta.reviewCalls || 0),
    tokens: current.tokens + Number(delta.tokens || 0),
  };
  check(usage.topics <= authorization.limits.maxTopics, 'SUPERVISION_LIMIT', 'Limite de pautas da autorização atingido.');
  check(usage.writeCalls <= authorization.limits.maxWriteCalls, 'SUPERVISION_LIMIT', 'Limite de redação da autorização atingido.');
  check(usage.reviewCalls <= authorization.limits.maxReviewCalls, 'SUPERVISION_LIMIT', 'Limite de revisão da autorização atingido.');
  check(usage.tokens <= authorization.limits.maxTokens, 'SUPERVISION_LIMIT', 'Limite de tokens da autorização atingido.');
  authorization.usage = usage;
  return usage;
}

export function stopSupervision(state, {reason, now = new Date().toISOString(), actor = 'operador'} = {}) {
  check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON_REQUIRED', 'Informe o motivo da interrupção.');
  const authorization = activeSupervision(state, now);
  check(authorization, 'SUPERVISION_NOT_FOUND', 'Nenhuma autorização supervisionada encontrada.');
  if (authorization.status === 'active') authorization.status = 'stopped';
  authorization.stoppedAt = now;
  authorization.stopReason = reason.trim();
  authorization.stoppedBy = actor;
  return authorization;
}

export function revokeSupervision(state, {reason, now = new Date().toISOString(), actor = 'operador'} = {}) {
  check(typeof reason === 'string' && reason.trim().length >= 5, 'REASON_REQUIRED', 'Informe o motivo da revogação.');
  const authorization = activeSupervision(state, now);
  check(authorization, 'SUPERVISION_NOT_FOUND', 'Nenhuma autorização supervisionada encontrada.');
  authorization.status = 'revoked';
  authorization.revokedAt = now;
  authorization.revokeReason = reason.trim();
  authorization.revokedBy = actor;
  return authorization;
}
