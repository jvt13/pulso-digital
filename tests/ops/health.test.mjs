import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {evaluateHealth} from '../../src/ops/health.mjs';

const policy = JSON.parse(fs.readFileSync('ops/monitoring.json', 'utf8'));

function healthy() {
  return {
    disk: {totalBytes: 64 * 1024 ** 3, freeBytes: 20 * 1024 ** 3},
    memory: {totalBytes: 4 * 1024 ** 3, availableBytes: 2 * 1024 ** 3, swapTotalBytes: 1024 ** 3},
    storage: {databaseBytes: 20 * 1024 ** 2, snapshotBytes: 40 * 1024 ** 2},
    backup: {latestCreatedAt: new Date().toISOString(), ageHours: 2, offsiteConfirmed: true},
    automation: {paused: true, aiEnabled: false},
    certificate: {configured: true, daysRemaining: 80},
    service: {active: false, enabled: false},
  };
}

test('monitoramento: estado seguro e recursos disponíveis resultam em ok', () => {
  const result = evaluateHealth(healthy(), policy);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.findings, []);
});

test('monitoramento: disco, backup, automação e certificado críticos são detectados', () => {
  const snapshot = healthy();
  snapshot.disk.freeBytes = 512 * 1024 ** 2;
  snapshot.backup.latestCreatedAt = null;
  snapshot.backup.ageHours = null;
  snapshot.automation.paused = false;
  snapshot.automation.aiEnabled = true;
  snapshot.certificate.daysRemaining = 5;
  const result = evaluateHealth(snapshot, policy);
  assert.equal(result.status, 'critical');
  const codes = result.findings.map((item) => item.code);
  assert(codes.includes('DISK_CRITICAL'));
  assert(codes.includes('BACKUP_MISSING'));
  assert(codes.includes('AUTOMATION_UNPAUSED'));
  assert(codes.includes('AI_ENABLED'));
  assert(codes.includes('CERTIFICATE_EXPIRING'));
});

test('monitoramento: swap e cópia externa são avisos, não alterações automáticas', () => {
  const snapshot = healthy();
  snapshot.memory.swapTotalBytes = 0;
  snapshot.backup.offsiteConfirmed = false;
  const result = evaluateHealth(snapshot, policy);
  assert.equal(result.status, 'warning');
  assert.deepEqual(result.findings.map((item) => item.code).sort(), [
    'BACKUP_OFFSITE_UNCONFIRMED',
    'SWAP_DISABLED',
  ]);
});
