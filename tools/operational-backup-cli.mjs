import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {check} from '../src/storage/common.mjs';
import {loadStorageKey} from '../src/storage/env.mjs';
import {
  createOperationalBackup,
  inspectOperationalBackup,
  operationalBackupRetentionPlan,
  scanOperationalBackups,
} from '../src/ops/backup.mjs';

function parse(argv) {
  const opts = {};
  const args = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) {
      args.push(argument);
      continue;
    }
    const key = argument.slice(2);
    if (key === 'json') opts.json = true;
    else {
      check(argv[index + 1] && !argv[index + 1].startsWith('--'), 'CLI', `Valor ausente para --${key}.`);
      opts[key] = argv[++index];
    }
  }
  check(args.length === 1, 'CLI', 'Informe um comando.');
  return {command: args[0], opts};
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function main(argv = process.argv.slice(2)) {
  let opts = {};
  try {
    const parsed = parse(argv);
    opts = parsed.opts;
    const projectRoot = path.resolve(opts.root || root);
    const {key, fingerprint} = loadStorageKey(projectRoot);
    let result;
    if (parsed.command === 'create') {
      check(opts['output-dir'], 'CLI', 'Use --output-dir DIRETORIO.');
      result = await createOperationalBackup(projectRoot, {
        snapshotId: opts.snapshot || null,
        outputDir: path.resolve(projectRoot, opts['output-dir']),
        key,
      });
    } else if (parsed.command === 'verify' || parsed.command === 'restore') {
      check(opts.archive && opts.target, 'CLI', 'Use --archive ARQUIVO --target DIRETORIO.');
      result = await inspectOperationalBackup(projectRoot, {
        backupPath: path.resolve(projectRoot, opts.archive),
        key,
        extractDir: path.resolve(projectRoot, opts.target),
      });
      result.command = parsed.command;
    } else if (parsed.command === 'list' || parsed.command === 'retention') {
      check(opts['backup-dir'], 'CLI', 'Use --backup-dir DIRETORIO.');
      const directory = path.resolve(projectRoot, opts['backup-dir']);
      const items = scanOperationalBackups(directory);
      if (parsed.command === 'retention') {
        const policyFile = path.join(projectRoot, 'ops/backup-policy.json');
        const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8')).operational;
        result = operationalBackupRetentionPlan(items, policy);
      } else {
        result = {backups: items, directory};
      }
    } else {
      check(false, 'CLI', 'Comando desconhecido.');
    }
    const payload = {ok: true, keyFingerprint: fingerprint, result};
    console.log(opts.json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
    return 0;
  } catch (error) {
    const payload = {
      ok: false,
      code: error.code || 'ERROR',
      message: error.message || 'Falha na operação de backup.',
    };
    console.error(opts.json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
    return /KEY_MISMATCH|BACKUP_AUTHENTICATION|TAMPERED/.test(payload.code) ? 4 : 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
