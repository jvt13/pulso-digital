import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {check} from '../storage/common.mjs';
import {AutomationRepository} from '../automation/repository.mjs';
import {loadStorageKey} from '../storage/env.mjs';
import {
  loadOperationalConfig,
  operationalActive,
  operationalMetrics,
  operationalPaths,
} from '../storage/operational.mjs';
import {scanOperationalBackups} from './backup.mjs';

function bytes(value) {
  return Number(value || 0);
}

function percent(free, total) {
  return total > 0 ? Number(((free / total) * 100).toFixed(2)) : null;
}

function directoryBytes(directory) {
  if (!fs.existsSync(directory)) return 0;
  let total = 0;
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, {withFileTypes: true})) {
      const target = path.join(current, entry.name);
      const stat = fs.lstatSync(target);
      check(!stat.isSymbolicLink(), 'MONITOR_PATH', `Link simbólico não permitido: ${target}.`);
      if (stat.isDirectory()) visit(target);
      else if (stat.isFile()) total += stat.size;
    }
  };
  visit(directory);
  return total;
}

function memoryInfo(file = '/proc/meminfo') {
  if (process.platform === 'win32') {
    const base = {
      totalBytes: os.totalmem(),
      availableBytes: os.freemem(),
      source: 'node-os',
      swapSource: 'windows-pagefile',
      swapApplicable: true,
    };
    const result = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_PageFileUsage | Measure-Object -Property AllocatedBaseSize -Sum).Sum',
    ], {encoding: 'utf8', windowsHide: true, timeout: 5000});
    if (result.status === 0) {
      const megabytes = Number(String(result.stdout || '').trim()) || 0;
      return {...base, swapTotalBytes: megabytes * 1024 * 1024, swapState: megabytes > 0 ? 'present' : 'absent'};
    }
    return {...base, swapTotalBytes: null, swapState: 'unavailable', collectionError: result.error?.code || 'PAGEFILE_UNAVAILABLE'};
  }
  if (!fs.existsSync(file)) {
    return {
      totalBytes: os.totalmem(),
      availableBytes: os.freemem(),
      swapTotalBytes: null,
      swapState: 'unavailable',
      source: 'node-os',
      collectionError: 'MEMINFO_UNAVAILABLE',
    };
  }
  const values = Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).map((line) => {
    const match = /^([^:]+):\s+(\d+)\s+kB$/.exec(line);
    return match ? [match[1], Number(match[2]) * 1024] : null;
  }).filter(Boolean));
  return {
    totalBytes: bytes(values.MemTotal),
    availableBytes: bytes(values.MemAvailable),
    swapTotalBytes: bytes(values.SwapTotal),
    swapState: bytes(values.SwapTotal) > 0 ? 'present' : 'absent',
    swapApplicable: true,
    source: '/proc/meminfo',
  };
}

function certificateHealth(file) {
  if (!file || !fs.existsSync(file)) return {configured: false, expiresAt: null, daysRemaining: null};
  try {
    const certificate = new crypto.X509Certificate(fs.readFileSync(file));
    const expires = new Date(certificate.validTo);
    return {
      configured: true,
      subject: certificate.subject,
      expiresAt: expires.toISOString(),
      daysRemaining: Math.floor((expires - Date.now()) / 86400000),
    };
  } catch {
    return {configured: true, error: 'CERT_INVALID', expiresAt: null, daysRemaining: null};
  }
}

function systemctlState(service) {
  if (process.platform !== 'linux') return {active: null, enabled: null};
  const active = spawnSync('systemctl', ['is-active', service], {encoding: 'utf8'});
  const enabled = spawnSync('systemctl', ['is-enabled', service], {encoding: 'utf8'});
  return {
    active: active.status === 0 ? true : active.status === 3 ? false : null,
    enabled: enabled.status === 0 ? true : enabled.status === 1 ? false : null,
  };
}

export function evaluateHealth(snapshot, policy) {
  check(policy?.schemaVersion === '1.0' && policy.thresholds, 'MONITOR_POLICY', 'Política de monitoramento inválida.');
  const findings = [];
  const add = (severity, code, message, measured) => findings.push({severity, code, message, measured});
  const {thresholds} = policy;
  if (snapshot.disk.freeBytes < thresholds.diskCriticalFreeBytes) {
    add('critical', 'DISK_CRITICAL', 'Espaço livre abaixo do limite crítico.', snapshot.disk);
  } else if (snapshot.disk.freeBytes < thresholds.diskWarningFreeBytes) {
    add('warning', 'DISK_WARNING', 'Espaço livre abaixo do limite de aviso.', snapshot.disk);
  }
  if (!(snapshot.memory.totalBytes > 0) || !(snapshot.memory.availableBytes >= 0)) {
    add('warning', 'MEMORY_UNAVAILABLE', 'Memória disponível não pôde ser coletada.', null);
  } else if (snapshot.memory.availableBytes < thresholds.memoryWarningAvailableBytes) {
    add('warning', 'MEMORY_LOW', 'Memória disponível abaixo do limite de aviso.', snapshot.memory);
  }
  if (snapshot.memory.swapState === 'absent' || (snapshot.memory.swapState === undefined && snapshot.memory.swapTotalBytes === 0)) {
    add('warning', 'SWAP_DISABLED', 'Swap ausente; qualquer alteração requer avaliação específica.', null);
  } else if (snapshot.memory.swapState === 'unavailable') {
    add('warning', 'SWAP_UNAVAILABLE', 'Swap ou paginação não pôde ser coletado.', null);
  }
  if (snapshot.storage.databaseBytes > thresholds.databaseWarningBytes) {
    add('warning', 'DATABASE_GROWTH', 'Banco operacional acima do limite de aviso.', snapshot.storage.databaseBytes);
  }
  if (snapshot.storage.snapshotBytes > thresholds.snapshotWarningBytes) {
    add('warning', 'SNAPSHOT_GROWTH', 'Snapshots acima do limite de aviso.', snapshot.storage.snapshotBytes);
  }
  if (snapshot.backup.latestCreatedAt == null) {
    add('critical', 'BACKUP_MISSING', 'Nenhum backup operacional autenticado encontrado.', null);
  } else if (snapshot.backup.ageHours > thresholds.backupMaxAgeHours) {
    add('critical', 'BACKUP_STALE', 'Backup operacional acima da idade máxima.', snapshot.backup.ageHours);
  }
  if (!snapshot.backup.offsiteConfirmed) {
    add('warning', 'BACKUP_OFFSITE_UNCONFIRMED', 'Cópia externa não foi confirmada no estado local.', null);
  }
  if (snapshot.automation.paused !== true) {
    add('critical', 'AUTOMATION_UNPAUSED', 'Automação não está explicitamente pausada.', snapshot.automation);
  }
  if (snapshot.automation.aiEnabled !== false) {
    add('critical', 'AI_ENABLED', 'IA real não está explicitamente desativada.', null);
  }
  if (snapshot.certificate.configured && snapshot.certificate.daysRemaining != null) {
    if (snapshot.certificate.daysRemaining < thresholds.certificateCriticalDays) {
      add('critical', 'CERTIFICATE_EXPIRING', 'Certificado próximo da expiração crítica.', snapshot.certificate.daysRemaining);
    } else if (snapshot.certificate.daysRemaining < thresholds.certificateWarningDays) {
      add('warning', 'CERTIFICATE_WARNING', 'Certificado próximo da renovação recomendada.', snapshot.certificate.daysRemaining);
    }
  }
  if (snapshot.service.enabled === true) {
    add('warning', 'SERVICE_ENABLED', 'Serviço está habilitado para início automático.', null);
  }
  const severity = findings.some((item) => item.severity === 'critical') ? 'critical'
    : findings.some((item) => item.severity === 'warning') ? 'warning' : 'ok';
  return {status: severity, findings};
}

export function collectHealth(root, {
  key = loadStorageKey(root).key,
  certificatePath = process.env.PULSO_CERTIFICATE_PATH || '/etc/letsencrypt/live/pulsobit.tech/cert.pem',
  offsiteConfirmed = process.env.PULSO_OFFSITE_BACKUP_CONFIRMED === 'true',
  now = new Date(),
} = {}) {
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'ops/monitoring.json'), 'utf8'));
  const operationalConfig = loadOperationalConfig(root);
  check(operationalActive(root, operationalConfig), 'BACKEND_NOT_ACTIVE', 'Backend SQLite operacional não está ativo.');
  const metrics = operationalMetrics(root, {key, config: operationalConfig});
  const paths = operationalPaths(root, operationalConfig);
  const dataRoot = path.dirname(path.dirname(paths.data));
  const statfs = fs.statfsSync(path.dirname(paths.data));
  const disk = {
    totalBytes: bytes(statfs.blocks) * bytes(statfs.bsize),
    freeBytes: bytes(statfs.bavail) * bytes(statfs.bsize),
  };
  disk.freePercent = percent(disk.freeBytes, disk.totalBytes);
  const memory = memoryInfo();
  const automation = new AutomationRepository(root).readOrNull();
  const backups = scanOperationalBackups(path.join(dataRoot, 'backups'));
  const latest = backups.find((item) => !item.error) || null;
  const backup = {
    count: backups.length,
    latestArchive: latest?.archive || null,
    latestCreatedAt: latest?.createdAt || null,
    latestBytes: latest?.bytes || 0,
    ageHours: latest?.createdAt ? Number(((now - new Date(latest.createdAt)) / 3600000).toFixed(2)) : null,
    offsiteConfirmed,
  };
  const snapshot = {
    generatedAt: now.toISOString(),
    host: os.hostname(),
    platform: {platform: process.platform, arch: process.arch, cpus: os.cpus().length, loadAverage: os.loadavg()},
    disk,
    memory,
    storage: {
      databaseBytes: bytes(metrics.databaseBytes),
      snapshotBytes: directoryBytes(path.join(paths.data, 'snapshots')),
      schemaVersion: metrics.schemaVersion,
      counts: metrics.counts,
    },
    automation: {
      paused: automation?.control?.paused === true,
      aiEnabled: automation?.config?.ai?.enabled === true,
      jobs: automation ? {
        failed: Object.values(automation.jobs || {}).filter((job) => job.status === 'failed').length,
        blocked: Object.values(automation.jobs || {}).filter((job) => job.status === 'blocked').length,
      } : {failed: 0, blocked: 0},
    },
    backup,
    certificate: certificateHealth(certificatePath),
    service: systemctlState('pulso-digital'),
  };
  return {...snapshot, evaluation: evaluateHealth(snapshot, policy)};
}
