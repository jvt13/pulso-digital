import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {spawnSync} from 'node:child_process';
import {StorageError, check, isInside, safeRelativePath, sha256, sha256File} from '../storage/common.mjs';
import {closeQuietly, integrityCheck, openEncryptedDatabase} from '../storage/database.mjs';
import {storageKeyFingerprint} from '../storage/env.mjs';
import {verifyManifestSignature, verifySnapshot} from '../storage/integrity.mjs';
import {
  loadOperationalConfig,
  operationalActive,
  operationalPaths,
  verifyOperationalDatabase,
} from '../storage/operational.mjs';
import {listSnapshots, loadProjectConfig, selectSnapshot} from '../storage/snapshots.mjs';
import {runtimeDataPath} from '../runtime/paths.mjs';
import {AutomationRepository} from '../automation/repository.mjs';
import {adminDerivedKey} from '../admin/config.mjs';

const MAGIC = Buffer.from('PULSO-OPERATIONAL-BACKUP-1\n', 'utf8');
const HEADER_LIMIT = 65536;
const TAG_BYTES = 16;

function archiveKey(key) {
  return Buffer.from(crypto.hkdfSync(
    'sha256',
    key,
    Buffer.from('pulso-operational-backup-v1'),
    Buffer.from('operational-aes-256-gcm'),
    32,
  ));
}

function regularFile(file, label) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && !stat.isSymbolicLink(), 'BACKUP_PATH', `${label} não é arquivo regular.`);
}

function walkFiles(root) {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
      const absolute = path.join(directory, entry.name);
      const stat = fs.lstatSync(absolute);
      check(!stat.isSymbolicLink(), 'BACKUP_PATH', `Link simbólico não permitido: ${absolute}.`);
      if (stat.isDirectory()) visit(absolute);
      else {
        regularFile(absolute, absolute);
        files.push({
          path: path.relative(root, absolute).split(path.sep).join('/'),
          bytes: stat.size,
          sha256: sha256File(absolute),
        });
      }
    }
  };
  visit(root);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function copyTree(source, destination) {
  const stat = fs.lstatSync(source);
  check(!stat.isSymbolicLink(), 'BACKUP_PATH', `Link simbólico não permitido: ${source}.`);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, {recursive: true, mode: 0o700});
    for (const name of fs.readdirSync(source).sort()) copyTree(path.join(source, name), path.join(destination, name));
    return;
  }
  regularFile(source, source);
  fs.copyFileSync(source, destination);
  fs.chmodSync(destination, 0o600);
}

function tarCreate(directory, output) {
  const result = spawnSync('tar', [
    '-czf',
    output,
    '-C',
    directory,
    '.',
  ], {encoding: 'utf8', timeout: 120000});
  check(result.status === 0, 'BACKUP_TAR', `Falha ao criar backup: ${result.stderr || result.error?.message || 'erro desconhecido'}`);
}

function tarNames(archive) {
  const result = spawnSync('tar', ['-tzf', archive], {encoding: 'utf8', timeout: 120000});
  check(result.status === 0, 'BACKUP_TAR', `Falha ao listar backup: ${result.stderr || result.error?.message || 'erro desconhecido'}`);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function extractTar(archive, target) {
  for (const name of tarNames(archive)) {
    const normalized = name.replace(/^\.\//, '').replace(/\/$/, '');
    if (!normalized || normalized === '.') continue;
    check(safeRelativePath(normalized) === normalized, 'BACKUP_PATH', `Caminho inseguro no backup: ${name}.`);
  }
  fs.mkdirSync(target, {recursive: true, mode: 0o700});
  const result = spawnSync('tar', [
    '-xzf',
    archive,
    '-C',
    target,
  ], {encoding: 'utf8', timeout: 120000});
  check(result.status === 0, 'BACKUP_TAR', `Falha ao extrair backup: ${result.stderr || result.error?.message || 'erro desconhecido'}`);
}

async function encryptFile(source, destination, key, metadata) {
  const iv = crypto.randomBytes(12);
  const header = Buffer.from(JSON.stringify({
    formatVersion: '1.0',
    algorithm: 'aes-256-gcm',
    compression: 'gzip-tar',
    keyFingerprint: storageKeyFingerprint(key),
    iv: iv.toString('base64'),
    ...metadata,
  }));
  check(header.length <= HEADER_LIMIT, 'BACKUP_HEADER', 'Cabeçalho do backup excedeu o limite.');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  fs.writeFileSync(destination, Buffer.concat([MAGIC, length, header]), {mode: 0o600, flag: 'wx'});
  const cipher = crypto.createCipheriv('aes-256-gcm', archiveKey(key), iv);
  cipher.setAAD(header);
  const input = fs.createReadStream(source);
  const output = fs.createWriteStream(destination, {flags: 'a', mode: 0o600});
  await pipeline(input, cipher, output);
  fs.appendFileSync(destination, cipher.getAuthTag(), {mode: 0o600});
}

function readHeader(file) {
  regularFile(file, 'backup');
  const descriptor = fs.openSync(file, 'r');
  try {
    const magic = Buffer.alloc(MAGIC.length);
    check(fs.readSync(descriptor, magic, 0, magic.length, 0) === magic.length && magic.equals(MAGIC), 'BACKUP_INVALID', 'Formato de backup inválido.');
    const length = Buffer.alloc(4);
    fs.readSync(descriptor, length, 0, 4, MAGIC.length);
    const size = length.readUInt32BE(0);
    check(size > 0 && size <= HEADER_LIMIT, 'BACKUP_INVALID', 'Cabeçalho de backup inválido.');
    const headerBytes = Buffer.alloc(size);
    fs.readSync(descriptor, headerBytes, 0, size, MAGIC.length + 4);
    const header = JSON.parse(headerBytes.toString('utf8'));
    check(header.formatVersion === '1.0' && header.algorithm === 'aes-256-gcm' && header.compression === 'gzip-tar', 'BACKUP_INVALID', 'Metadados do backup inválidos.');
    const bytes = fs.statSync(file).size;
    check(bytes >= MAGIC.length + 4 + size + TAG_BYTES, 'BACKUP_INVALID', 'Backup truncado.');
    return {header, headerBytes, bodyOffset: MAGIC.length + 4 + size, bytes};
  } finally {
    fs.closeSync(descriptor);
  }
}

async function decryptFile(source, destination, key) {
  const {header, headerBytes, bodyOffset, bytes} = readHeader(source);
  check(header.keyFingerprint === storageKeyFingerprint(key), 'KEY_MISMATCH', 'A chave não corresponde ao backup.');
  const descriptor = fs.openSync(source, 'r');
  const tag = Buffer.alloc(TAG_BYTES);
  try {
    fs.readSync(descriptor, tag, 0, TAG_BYTES, bytes - TAG_BYTES);
  } finally {
    fs.closeSync(descriptor);
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', archiveKey(key), Buffer.from(header.iv, 'base64'));
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(tag);
  const input = fs.createReadStream(source, {start: bodyOffset, end: bytes - TAG_BYTES - 1});
  const output = fs.createWriteStream(destination, {mode: 0o600, flags: 'wx'});
  try {
    await pipeline(input, decipher, output);
  } catch (error) {
    throw new StorageError('BACKUP_AUTHENTICATION', 'Backup adulterado, incompleto ou chave incorreta.', error);
  }
  return header;
}

function verifyDatabase(database, key) {
  let db;
  try {
    db = openEncryptedDatabase(database, key, {readonly: true});
    const integrity = integrityCheck(db);
    check(integrity.ok, 'INTEGRITY', 'Banco do backup falhou na integridade.');
    return {integrity, schemaVersion: Number(db.pragma('user_version', {simple: true}))};
  } finally {
    closeQuietly(db);
  }
}

export async function createOperationalBackup(root, {
  snapshotId = null,
  outputDir,
  key,
  now = new Date().toISOString(),
} = {}) {
  check(Buffer.isBuffer(key) && key.length === 32, 'STORAGE_KEY_INVALID', 'Chave de backup inválida.');
  check(typeof outputDir === 'string' && path.isAbsolute(outputDir), 'BACKUP_PATH', 'Diretório de backup deve ser absoluto.');
  const {config, packageJson} = loadProjectConfig(root);
  const operationalConfig = loadOperationalConfig(root);
  check(operationalActive(root, operationalConfig), 'BACKEND_NOT_ACTIVE', 'Backend SQLite operacional não está ativo.');
  const automation = fs.existsSync(path.join(root, 'automation/config.json'))
    ? new AutomationRepository(root).readOrNull()
    : null;
  check(!automation || automation.control?.paused === true, 'AUTOMATION_UNPAUSED', 'A automação deve estar pausada para criar backup.');
  const activeLocks = config.sources.sourceLockPaths.filter((relative) => fs.existsSync(runtimeDataPath(root, relative)));
  check(activeLocks.length === 0, 'SOURCE_BUSY', `Operação ativa detectada: ${activeLocks.join(', ')}.`);
  const database = verifyOperationalDatabase(root, {key, config: operationalConfig});
  const selected = selectSnapshot(root, config, snapshotId);
  const snapshot = verifySnapshot(selected.directory, key, config);
  const paths = operationalPaths(root, operationalConfig);
  fs.mkdirSync(outputDir, {recursive: true, mode: 0o700});
  const outputStat = fs.lstatSync(outputDir);
  check(outputStat.isDirectory() && !outputStat.isSymbolicLink(), 'BACKUP_PATH', 'Diretório de backup deve ser real.');
  const stamp = now.replace(/[-:.]/g, '').replace('Z', 'Z');
  const output = path.join(outputDir, `operational-${stamp}-${selected.manifest.snapshotId}.pulsobackup`);
  const sidecar = `${output}.json`;
  check(!fs.existsSync(output) && !fs.existsSync(sidecar), 'BACKUP_EXISTS', 'Backup já existe; nenhuma sobrescrita será feita.');
  const staging = fs.mkdtempSync(path.join(outputDir, '.pulso-backup-'));
  const tree = path.join(staging, 'tree');
  const plain = path.join(staging, 'backup.tar.gz');
  try {
    const data = path.join(tree, 'storage/data');
    fs.mkdirSync(path.join(data, 'snapshots'), {recursive: true, mode: 0o700});
    for (const [source, name] of [
      [paths.database, 'operational.sqlcipher'],
      [paths.marker, 'operational.json'],
      [paths.receipt, 'operational-migration.json'],
      [path.join(paths.data, 'admin-control.sqlcipher'), 'admin-control.sqlcipher'],
    ]) {
      if (!fs.existsSync(source)) continue;
      regularFile(source, name);
      fs.copyFileSync(source, path.join(data, name));
      fs.chmodSync(path.join(data, name), 0o600);
    }
    copyTree(selected.directory, path.join(data, 'snapshots', selected.manifest.snapshotId));
    const manifest = {
      format: 'pulso-operational-backup',
      formatVersion: '1.0',
      createdAt: now,
      application: {name: packageJson.name, version: packageJson.version, gitCommit: selected.manifest.application.gitCommit},
      snapshotId: selected.manifest.snapshotId,
      schemaVersion: database.schemaVersion,
      sourceFingerprint: selected.manifest.content.sourceFingerprint,
      counts: database.metrics.counts,
      ai: database.metrics.ai,
      containsStorageKey: false,
      containsEnvFile: false,
      files: [],
    };
    fs.writeFileSync(path.join(tree, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {mode: 0o600});
    manifest.files = walkFiles(tree).filter((file) => file.path !== 'backup-manifest.json');
    fs.writeFileSync(path.join(tree, 'backup-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {mode: 0o600});
    tarCreate(tree, plain);
    await encryptFile(plain, output, key, {
      createdAt: now,
      snapshotId: selected.manifest.snapshotId,
      applicationVersion: packageJson.version,
      gitCommit: selected.manifest.application.gitCommit,
    });
    const metadata = {
      format: 'pulso-operational-backup-metadata',
      formatVersion: '1.0',
      createdAt: now,
      archive: path.basename(output),
      bytes: fs.statSync(output).size,
      sha256: sha256File(output),
      snapshotId: selected.manifest.snapshotId,
      version: packageJson.version,
      gitCommit: selected.manifest.application.gitCommit,
      schemaVersion: database.schemaVersion,
      containsStorageKey: false,
      keyRequiredSeparately: true,
    };
    fs.writeFileSync(sidecar, `${JSON.stringify(metadata, null, 2)}\n`, {mode: 0o600, flag: 'wx'});
    return {output, sidecar, ...metadata};
  } finally {
    if (isInside(outputDir, staging) && fs.existsSync(staging)) fs.rmSync(staging, {recursive: true, force: true});
  }
}

export async function inspectOperationalBackup(root, {backupPath, key, extractDir} = {}) {
  check(Buffer.isBuffer(key) && key.length === 32, 'STORAGE_KEY_INVALID', 'Chave de backup inválida.');
  check(typeof backupPath === 'string' && typeof extractDir === 'string', 'BACKUP_PATH', 'Backup e diretório isolado são obrigatórios.');
  const {config} = loadProjectConfig(root);
  const target = path.resolve(extractDir);
  check(!fs.existsSync(target), 'TARGET_EXISTS', 'O diretório de verificação já existe.');
  fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
  const temporary = fs.mkdtempSync(path.join(path.dirname(target), '.pulso-backup-verify-'));
  const tar = path.join(temporary, 'restored.tar.gz');
  try {
    const header = await decryptFile(path.resolve(backupPath), tar, key);
    extractTar(tar, target);
    const manifest = JSON.parse(fs.readFileSync(path.join(target, 'backup-manifest.json'), 'utf8'));
    check(manifest.format === 'pulso-operational-backup' && manifest.formatVersion === '1.0', 'BACKUP_INVALID', 'Manifesto interno inválido.');
    check(manifest.containsStorageKey === false && manifest.containsEnvFile === false, 'BACKUP_SECRET', 'Backup declara conteúdo secreto.');
    for (const file of manifest.files) {
      const relative = safeRelativePath(file.path);
      const absolute = path.join(target, ...relative.split('/'));
      check(isInside(target, absolute), 'BACKUP_PATH', `Arquivo fora do backup: ${file.path}.`);
      regularFile(absolute, file.path);
      check(fs.statSync(absolute).size === file.bytes && sha256File(absolute) === file.sha256, 'TAMPERED', `Arquivo do backup diverge: ${file.path}.`);
    }
    const snapshotDir = path.join(target, 'storage/data/snapshots', manifest.snapshotId);
    const snapshot = verifySnapshot(snapshotDir, key, config);
    const databaseFile = path.join(target, 'storage/data/operational.sqlcipher');
    const database = verifyDatabase(databaseFile, key);
    const adminDatabaseFile = path.join(target, 'storage/data/admin-control.sqlcipher');
    const adminDatabase = fs.existsSync(adminDatabaseFile)
      ? verifyDatabase(adminDatabaseFile, adminDerivedKey(key))
      : null;
    const marker = JSON.parse(fs.readFileSync(path.join(target, 'storage/data/operational.json'), 'utf8'));
    verifyManifestSignature(marker, key);
    return {
      authenticated: true,
      header,
      target,
      snapshotId: snapshot.snapshotId,
      schemaVersion: database.schemaVersion,
      adminControlVersion: adminDatabase?.schemaVersion ?? null,
      counts: snapshot.metrics.counts,
      archiveSha256: sha256File(path.resolve(backupPath)),
    };
  } catch (error) {
    if (fs.existsSync(target) && isInside(path.dirname(target), target)) fs.rmSync(target, {recursive: true, force: true});
    throw error;
  } finally {
    if (isInside(path.dirname(target), temporary) && fs.existsSync(temporary)) fs.rmSync(temporary, {recursive: true, force: true});
  }
}

export function operationalBackupRetentionPlan(items, {
  daily = 7,
  weekly = 4,
  monthly = 6,
} = {}) {
  check([daily, weekly, monthly].every((value) => Number.isInteger(value) && value >= 0), 'BACKUP_POLICY', 'Retenção configurável inválida.');
  const ordered = [...items].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  const buckets = {day: new Set(), week: new Set(), month: new Set()};
  const retained = [];
  const latest = ordered[0]?.archive;
  for (const item of ordered) {
    const date = new Date(item.createdAt);
    const year = date.getUTCFullYear();
    const day = date.toISOString().slice(0, 10);
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const weekNumber = Math.ceil((((date - jan4) / 86400000) + jan4.getUTCDay() + 1) / 7);
    const week = `${year}-W${String(weekNumber).padStart(2, '0')}`;
    const month = day.slice(0, 7);
    const reason = item.archive === latest ? 'latest'
      : buckets.day.size < daily && !buckets.day.has(day) ? 'daily'
        : buckets.week.size < weekly && !buckets.week.has(week) ? 'weekly'
          : buckets.month.size < monthly && !buckets.month.has(month) ? 'monthly'
            : null;
    if (!reason) continue;
    buckets.day.add(day);
    buckets.week.add(week);
    buckets.month.add(month);
    retained.push({...item, reason});
  }
  const retainedSet = new Set(retained.map((item) => item.archive));
  return {
    simulation: true,
    automaticDeletion: false,
    policy: {daily, weekly, monthly},
    total: ordered.length,
    retained,
    removalCandidates: ordered.filter((item) => !retainedSet.has(item.archive)),
  };
}

export function scanOperationalBackups(directory) {
  if (!fs.existsSync(directory)) return [];
  const items = [];
  for (const name of fs.readdirSync(directory).sort()) {
    if (!name.endsWith('.pulsobackup')) continue;
    const archive = path.join(directory, name);
    try {
      const {header} = readHeader(archive);
      items.push({
        archive: name,
        path: archive,
        bytes: fs.statSync(archive).size,
        sha256: sha256File(archive),
        createdAt: header.createdAt,
        snapshotId: header.snapshotId,
        version: header.applicationVersion,
        gitCommit: header.gitCommit,
      });
    } catch (error) {
      items.push({archive: name, path: archive, error: error.code || error.message});
    }
  }
  return items.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
}

export function availableSnapshots(root) {
  const {config} = loadProjectConfig(root);
  return listSnapshots(root, config);
}
