const RECOVERABLE = new Set([
  'RESEARCH_INSUFFICIENT',
  'MODEL_INSUFFICIENT',
  'REVIEW_BLOCKED',
  'REVIEW_CONTRACT',
  'DETERMINISTIC_BLOCKED',
  'OUTPUT_TRUNCATED',
  'TRUNCATED',
  'OUTPUT_SCHEMA_INVALID',
  'JSON_MALFORMED',
]);

const TEMPORARY = new Set([
  'RATE_LIMITED',
  'RATE_LIMIT',
  'HTTP_429',
  'PROVIDER_TRANSIENT',
  'TIMEOUT',
  'HTTP_503',
]);

const BUDGET = new Set(['BUDGET', 'BUDGET_EXHAUSTED', 'REVIEW_BUDGET', 'TOKEN_LIMIT', 'RATE_LIMIT']);
const AUTH = new Set(['CREDENTIALS', 'CREDENTIALS_MISSING', 'AUTH_FAILED', 'HTTP_401', 'HTTP_403', 'FREE_TIER_UNCONFIRMED']);
const POLICY_BLOCK = new Set([
  'AI_DISABLED',
  'PAID_BLOCKED',
  'POLICY_AUTHORIZATION_BLOCKED',
  'HIGH_EDITORIAL_RISK',
  'IMAGE_RIGHTS_REQUIRED',
  'IMAGE_AUTHORIZATION',
  'IMAGE_PREPARATION',
  'HUMAN_APPROVAL_REQUIRED',
  'PUBLICATION_POLICY_BLOCKED',
  'ELIGIBILITY_BLOCKED',
  'PROVIDER_SUSPENDED',
  'SYNTHETIC_PUBLICATION',
  'POLICY_AUTHORIZATION_EXPIRED',
  'SANDBOX_PUBLICATION_REQUIRED',
]);

export const DEFAULT_RETRY_POLICY = Object.freeze({
  maxStageAttempts: 3,
  baseBackoffMs: 1000,
  maxBackoffMs: 60000,
  jitterRatio: 0.2,
  providerFailureThreshold: 3,
  providerCooldownMs: 300000,
});

export function retryPolicy(config = {}) {
  const value = {...DEFAULT_RETRY_POLICY, ...(config.resilience || {})};
  for (const key of ['maxStageAttempts', 'baseBackoffMs', 'maxBackoffMs', 'providerFailureThreshold', 'providerCooldownMs']) {
    if (!Number.isInteger(value[key]) || value[key] < 1) throw Object.assign(new Error(`Política de resiliência inválida: ${key}.`), {code: 'AUTOMATION_CONFIG'});
  }
  if (!Number.isFinite(value.jitterRatio) || value.jitterRatio < 0 || value.jitterRatio > 1) {
    throw Object.assign(new Error('Política de jitter inválida.'), {code: 'AUTOMATION_CONFIG'});
  }
  return value;
}

function routeFor(code, stage) {
  if (['RESEARCH_INSUFFICIENT', 'MODEL_INSUFFICIENT'].includes(code)) return 'research';
  if (['REVIEW_BLOCKED', 'REVIEW_CONTRACT'].includes(code)) return 'write';
  if (['DETERMINISTIC_BLOCKED', 'OUTPUT_TRUNCATED', 'TRUNCATED'].includes(code)) return 'write';
  if (code === 'OUTPUT_SCHEMA_INVALID' || code === 'JSON_MALFORMED') return stage === 'review' ? 'review' : 'write';
  return 'same';
}

export function backoffDelay(attempt, policy = DEFAULT_RETRY_POLICY, jitter = 0) {
  const base = Math.min(policy.maxBackoffMs, policy.baseBackoffMs * 2 ** Math.max(0, attempt - 1));
  const boundedJitter = Math.max(0, Math.min(1, Number(jitter) || 0));
  return Math.max(1, Math.round(base * (1 + policy.jitterRatio * boundedJitter)));
}

export function classifyFailure(error, {
  stage = 'unknown',
  attempt = 1,
  now = new Date().toISOString(),
  policy = DEFAULT_RETRY_POLICY,
  jitter = 0,
} = {}) {
  const code = String(error?.code || error?.category || 'ERROR');
  const provider = error?.provider || null;
  const retryAfterSeconds = Number(error?.retryAfterSeconds);
  if (AUTH.has(code)) {
    return {
      code,
      kind: 'provider-blocked',
      status: 'blocked',
      retryable: false,
      retryStage: null,
      provider,
      providerStatus: 'credentials-invalid',
      requiresHuman: true,
      reason: 'O provedor exige correção de credencial ou confirmação explícita antes de novas chamadas.',
    };
  }
  if (code === 'QUOTA_EXHAUSTED' || code === 'QUOTA' || /quota/i.test(error?.message || '')) {
    return {
      code: 'QUOTA_EXHAUSTED',
      kind: 'provider-blocked',
      status: 'blocked',
      retryable: false,
      retryStage: null,
      provider,
      providerStatus: 'quota-exhausted',
      requiresHuman: true,
      reason: 'Cota esgotada; aguarde renovação confirmada ou confirme novo saldo.',
    };
  }
  if (BUDGET.has(code)) {
    return {
      code,
      kind: 'budget',
      status: 'deferred',
      retryable: false,
      retryStage: null,
      provider,
      requiresHuman: false,
      reason: 'Orçamento ou janela de consumo impede nova tentativa nesta execução.',
      nextAttemptAt: null,
    };
  }
  if (TEMPORARY.has(code)) {
    const delay = Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
      ? Math.max(backoffDelay(attempt, policy, jitter), retryAfterSeconds * 1000)
      : backoffDelay(attempt, policy, jitter);
    return {
      code,
      kind: 'temporary',
      status: 'deferred',
      retryable: attempt < policy.maxStageAttempts,
      retryStage: 'same',
      provider,
      requiresHuman: false,
      reason: 'Falha temporária; tentativa reagendada com backoff.',
      nextAttemptAt: new Date(Date.parse(now) + delay).toISOString(),
      retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null,
    };
  }
  if (RECOVERABLE.has(code)) {
    return {
      code,
      kind: 'recoverable',
      status: 'blocked',
      retryable: attempt < policy.maxStageAttempts,
      retryStage: routeFor(code, stage),
      provider,
      requiresHuman: false,
      reason: 'A pauta pode retornar à etapa anterior dentro do limite de tentativas.',
      nextAttemptAt: null,
    };
  }
  if (POLICY_BLOCK.has(code)) {
    return {
      code,
      kind: 'policy',
      status: 'blocked',
      retryable: false,
      retryStage: null,
      provider,
      requiresHuman: true,
      reason: 'Bloqueio editorial ou de segurança exige intervenção.',
      nextAttemptAt: null,
    };
  }
  if (code === 'HTTP_400' || code === 'REQUEST_INVALID' || code === 'SCHEMA_INVALID') {
    return {
      code,
      kind: 'invalid-request',
      status: 'blocked',
      retryable: false,
      retryStage: null,
      provider,
      requiresHuman: true,
      reason: 'A mesma requisição inválida não será repetida.',
      nextAttemptAt: null,
    };
  }
  return {
    code,
    kind: 'unknown',
    status: 'failed',
    retryable: false,
    retryStage: null,
    provider,
    requiresHuman: true,
    reason: 'Falha não classificada; nenhuma repetição automática será feita.',
    nextAttemptAt: null,
  };
}

export function providerState(state, provider) {
  state.providers ||= {};
  state.providers[provider] ||= {status: 'unknown', consecutiveFailures: 0, lastFailureAt: null, nextProbeAt: null};
  return state.providers[provider];
}

export function recordProviderFailure(state, provider, failure, {
  now = new Date().toISOString(),
  policy = DEFAULT_RETRY_POLICY,
} = {}) {
  if (!provider || !failure?.providerStatus) return null;
  const health = providerState(state, provider);
  health.consecutiveFailures = Number(health.consecutiveFailures || 0) + 1;
  health.lastFailureAt = now;
  health.lastCode = failure.code;
  health.status = failure.providerStatus;
  if (failure.providerStatus === 'credentials-invalid' || failure.providerStatus === 'quota-exhausted') {
    health.nextProbeAt = null;
  } else if (health.consecutiveFailures >= policy.providerFailureThreshold) {
    health.status = 'circuit-open';
    health.nextProbeAt = new Date(Date.parse(now) + policy.providerCooldownMs).toISOString();
  }
  return health;
}

export function recordProviderSuccess(state, provider, now = new Date().toISOString()) {
  if (!provider) return null;
  const health = providerState(state, provider);
  health.status = 'healthy';
  health.consecutiveFailures = 0;
  health.lastSuccessAt = now;
  health.nextProbeAt = null;
  return health;
}

export function providerUnavailable(state, provider, now = new Date().toISOString()) {
  const health = state.providers?.[provider];
  if (!health || health.status === 'healthy') return null;
  if (health.status === 'circuit-open' && health.nextProbeAt && Date.parse(health.nextProbeAt) <= Date.parse(now)) return null;
  return health;
}
