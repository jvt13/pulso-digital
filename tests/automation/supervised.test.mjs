import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SUPERVISION_CONFIRMATION,
  activeSupervision,
  assertSupervision,
  createSupervisionAuthorization,
  revokeSupervision,
  stopSupervision,
  supervisionPolicy,
  updateSupervisionUsage,
} from '../../src/automation/supervised.mjs';

const now = '2026-12-01T04:00:00.000Z';
const baseConfig = JSON.parse(fs.readFileSync('automation/config.json', 'utf8'));

function enabledConfig() {
  const config = structuredClone(baseConfig);
  config.homologation.realExecutionEnabled = true;
  return config;
}

function request(overrides = {}) {
  const config = enabledConfig();
  return {
    confirmation: SUPERVISION_CONFIRMATION,
    provider: config.ai.provider,
    model: config.ai.model,
    reviewProvider: config.ai.reviewProvider,
    reviewModel: config.ai.reviewModel,
    freeTierConfirmed: true,
    billingCompatibleZeroCost: true,
    quotasVerified: true,
    paidFallbackDisabled: true,
    researchExternal: true,
    aiWrite: true,
    aiReview: true,
    isolatedPublication: true,
    topicId: 'pauta-aaaaaaaaaaaaaaaaaaaaaaaa',
    maxTopics: 1,
    maxWriteCalls: 2,
    maxReviewCalls: 2,
    maxTokens: 20000,
    expiresAt: '2026-12-01T04:30:00.000Z',
    idempotencyKey: 'supervision-fixture-001',
    ...overrides,
  };
}

test('supervisão: execução real permanece bloqueada por padrão', () => {
  const config = baseConfig;
  assert.equal(supervisionPolicy(config).realExecutionEnabled, false);
  assert.equal(supervisionPolicy(config).executionBridgeEnabled, false);
  assert.throws(() => createSupervisionAuthorization({control: {}}, config, request(), {now}), {code: 'SUPERVISION_DISABLED'});
  assert.throws(() => assertSupervision({control: {}}, config, {now}), {code: 'SUPERVISION_DISABLED'});
});

test('supervisão: autorização exige provedores, gratuidade, cotas, limites e confirmação', () => {
  const config = enabledConfig();
  const state = {control: {}};
  assert.throws(() => createSupervisionAuthorization(state, config, request({model: 'unapproved'}), {now}), {code: 'SUPERVISION_MODEL'});
  assert.throws(() => createSupervisionAuthorization(state, config, request({freeTierConfirmed: false}), {now}), {code: 'SUPERVISION_FREE_TIER'});
  assert.throws(() => createSupervisionAuthorization(state, config, request({quotasVerified: false}), {now}), {code: 'SUPERVISION_QUOTA'});
  assert.throws(() => createSupervisionAuthorization(state, config, request({paidFallbackDisabled: false}), {now}), {code: 'SUPERVISION_FALLBACK'});
  assert.throws(() => createSupervisionAuthorization(state, config, request({confirmation: 'sim'}), {now}), {code: 'SUPERVISION_CONFIRMATION'});
  assert.throws(() => createSupervisionAuthorization(state, config, request({expiresAt: 'invalid'}), {now}), {code: 'SUPERVISION_AUTH_EXPIRED'});
  const authorization = createSupervisionAuthorization(state, config, request({maxTokens: 999999}), {now, actor: 'operator-test'});
  assert.equal(authorization.status, 'active');
  assert.equal(authorization.limits.maxTokens, 20000);
  assert.equal(authorization.publicPublication, false);
  assert.equal(authorization.automaticContinuous, false);
  assert.equal(authorization.isolatedPublication, true);
  assert.equal(state.control.supervisedAuthorization.id, authorization.id);
  const replay = createSupervisionAuthorization(state, config, request({maxTokens: 999999}), {now, actor: 'another-actor'});
  assert.equal(replay.id, authorization.id);
  assert.equal(replay.actor, 'operator-test');
});

test('supervisão: separa pesquisa, redação, revisão e publicação isolada', () => {
  const config = enabledConfig();
  const state = {control: {}};
  const authorization = createSupervisionAuthorization(state, config, request({aiWrite: false}), {now});
  assert.equal(assertSupervision(state, config, {now, topicId: authorization.topicId, stage: 'research'}).authorization.id, authorization.id);
  assert.throws(() => assertSupervision(state, config, {now, topicId: authorization.topicId, stage: 'write'}), {code: 'SUPERVISION_AI_WRITE'});
  assert.throws(() => assertSupervision(state, config, {now, topicId: 'pauta-bbbbbbbbbbbbbbbbbbbbbbbb', stage: 'review'}), {code: 'SUPERVISION_TOPIC'});
  assert.equal(assertSupervision(state, config, {now, topicId: authorization.topicId, stage: 'publication'}).authorization.isolatedPublication, true);
  const blockedState = {control: {}};
  const blocked = createSupervisionAuthorization(blockedState, config, request({idempotencyKey: 'supervision-fixture-blocked'}), {now});
  blocked.isolatedPublication = false;
  assert.throws(() => assertSupervision(blockedState, config, {now, stage: 'publication'}), {code: 'SUPERVISION_PUBLICATION'});
});

test('supervisão: expiração, limites, interrupção e revogação são persistentes', () => {
  const config = enabledConfig();
  const state = {control: {}};
  const authorization = createSupervisionAuthorization(state, config, request(), {now});
  assert.throws(() => updateSupervisionUsage(authorization, {writeCalls: 3}, now), {code: 'SUPERVISION_LIMIT'});
  assert.equal(updateSupervisionUsage(authorization, {topics: 1, writeCalls: 2, reviewCalls: 2, tokens: 20000}, now).tokens, 20000);
  assert.throws(() => updateSupervisionUsage(authorization, {tokens: 1}, now), {code: 'SUPERVISION_LIMIT'});
  const stopped = stopSupervision(state, {reason: 'Interrupção de homologação.', now: '2026-12-01T04:05:00.000Z'});
  assert.equal(stopped.status, 'stopped');
  const secondState = {control: {}};
  createSupervisionAuthorization(secondState, config, request({idempotencyKey: 'supervision-fixture-002'}), {now});
  const revoked = revokeSupervision(secondState, {reason: 'Revogação explícita.', now: '2026-12-01T04:06:00.000Z'});
  assert.equal(revoked.status, 'revoked');
  assert.equal(activeSupervision(secondState, '2026-12-01T04:07:00.000Z').status, 'revoked');
  const expiring = {control: {}};
  createSupervisionAuthorization(expiring, config, request({idempotencyKey: 'supervision-fixture-003'}), {now});
  assert.equal(activeSupervision(expiring, '2026-12-01T04:31:00.000Z').status, 'expired');
});
