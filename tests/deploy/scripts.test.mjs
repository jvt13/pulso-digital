import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const scriptsDir = path.join(root, 'deploy/scripts');
const expectedScripts = [
  'lib.sh',
  '00-audit-vps.sh',
  '01-audit-production-security.sh',
  '02-monitor-production.sh',
  '03-plan-administrative-install.sh',
  '10-prepare-host.sh',
  '15-link-initial-release.sh',
  '20-install-node.sh',
  '30-install-dependencies.sh',
  '40-install-python.sh',
  '50-prepare-state.sh',
  '55-verify-platform.sh',
  '60-verify-storage-import.sh',
  '61-activate-storage-import.sh',
  '70-build-public.sh',
  '80-install-systemd.sh',
  '90-install-nginx-bootstrap.sh',
  '91-issue-certificate.sh',
  '92-enable-nginx-tls.sh',
  '93-install-renewal-hook.sh',
  '94-reconcile-production.sh',
  '95-homologate-vps.sh',
  '96-switch-release.sh',
  '97-rollback-release.sh',
  '98-operational-backup.sh',
  '99-verify-service-write.sh',
];

function bashSyntax(file) {
  if (process.platform !== 'win32') return spawnSync('bash', ['-n', file], {encoding: 'utf8'});
  const linux = `/mnt/${file[0].toLowerCase()}${file.slice(2).replaceAll('\\', '/')}`;
  return spawnSync('wsl.exe', ['/bin/bash', '-n', linux], {encoding: 'utf8'});
}

test('scripts de implantação estão organizados em etapas independentes', () => {
  const files = fs.readdirSync(scriptsDir).filter((name) => name.endsWith('.sh')).sort();
  assert.deepEqual(files, expectedScripts.slice().sort());
  for (const name of expectedScripts) {
    const text = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    assert.match(text, /^#!\/usr\/bin\/env bash\nset -euo pipefail/m, name);
  }
});

test('scripts não acessam SSH, não usam sudo e não alteram sistemas alheios', () => {
  const forbidden = [
    /\bssh\s/,
    /\bscp\s/,
    /\bsudo\s/,
    /\bapt(?:-get)?\s+(?:upgrade|dist-upgrade|autoremove)\b/,
    /\bnpm\s+(?:install\s+-g|update\s+-g)\b/,
    /\bpm2\s+(?:restart|reload|delete|stop|start)\b/,
    /\bsystemctl\s+(?:restart|stop|start)\s+(?:nginx|postgresql|pm2)\b/,
    /\bufw\s+(?:enable|disable|reset)\b/,
    /\bchmod\s+(?:-R\s+)?777\b/,
    /\brm\s+-rf\s+\/(?:\s|$)/,
  ];
  for (const name of expectedScripts) {
    const text = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    for (const pattern of forbidden) assert.doesNotMatch(text, pattern, `${name}: ${pattern}`);
  }
});

test('scripts Bash passam em verificação sintática', () => {
  for (const name of expectedScripts) {
    const result = bashSyntax(path.join(scriptsDir, name));
    if (result.error?.code === 'ENOENT') continue;
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
  const hook = path.join(root, 'deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh');
  const result = bashSyntax(hook);
  if (result.error?.code !== 'ENOENT') assert.equal(result.status, 0, result.stderr);
});

test('Nginx é exclusivo do PulsoBit e não cria servidor default', () => {
  const files = [
    path.join(root, 'deploy/nginx/pulsobit.tech.conf.example'),
    path.join(root, 'deploy/nginx/pulsobit.tech.bootstrap.conf.example'),
  ];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /server_name pulsobit\.tech www\.pulsobit\.tech;/);
    assert.doesNotMatch(text, /default_server/);
    assert.doesNotMatch(text, /root\s+\/(?:opt|var\/lib|etc)\//);
  }
  const tls = fs.readFileSync(files[0], 'utf8');
  assert.match(tls, /root \/var\/www\/pulso-digital;/);
  assert.match(tls, /return 301 https:\/\/pulsobit\.tech\$request_uri;/);
  assert.match(tls, /sqlcipher\|sqlite\|db/);
});

test('scripts mantêm automação, IA, indexação e publicidade desativadas', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.version, '1.9.0-rc.1');
  const site = JSON.parse(fs.readFileSync(path.join(root, 'site/environments.json'), 'utf8'));
  assert.equal(site.environments.production.indexing, false);
  assert.equal(site.environments.production.adsense, false);
  const automation = JSON.parse(fs.readFileSync(path.join(root, 'automation/config.json'), 'utf8'));
  assert.equal(automation.pausedByDefault, true);
  assert.equal(automation.ai.enabled, false);
  assert.equal(automation.ai.freeTierConfirmed, false);
  const systemd = fs.readFileSync(path.join(root, 'deploy/systemd/pulso-digital.service.example'), 'utf8');
  assert.doesNotMatch(systemd, /--confirm-free-tier/);
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'deploy/pd0072-expected-counts.json'), 'utf8'));
  assert.deepEqual(
    {topics: expected.counts.radarTopics, evidence: expected.counts.evidence, drafts: expected.counts.drafts, tokens: expected.ai.chargedTokens},
    {topics: 247, evidence: 81, drafts: 5, tokens: 80423},
  );
});

test('comparador de atualização aceita release candidate e ordena SemVer', () => {
  const script = path.join(root, 'deploy/scripts/version-greater.cjs');
  const compare = (current, target) => spawnSync(process.execPath, [script, current, target], {encoding: 'utf8'}).status;
  assert.equal(compare('1.8.0', '1.9.0-rc.1'), 0);
  assert.equal(compare('1.9.0-rc.1', '1.9.0-rc.2'), 0);
  assert.equal(compare('1.9.0-rc.2', '1.9.0'), 0);
  assert.equal(compare('1.9.0', '1.9.0-rc.1'), 1);
  assert.equal(compare('1.9.0-rc.1', '1.9.0-rc.1'), 1);
  assert.equal(compare('inválida', '1.9.0'), 2);
});

test('bundle de migração não inclui chave ou .env no código gerador', () => {
  const text = fs.readFileSync(path.join(root, 'tools/create-migration-bundle.mjs'), 'utf8');
  assert.match(text, /containsStorageKey:\s*false/);
  assert.match(text, /containsEnvFile:\s*false/);
  assert.match(text, /storage\/data\/lock/);
  assert.match(text, /A automação local precisa estar pausada/);
  assert.doesNotMatch(text, /copyFileSync\([^)]*\.env/);
  assert.doesNotMatch(text, /['"]\.env['"]/);
});

test('publicação e restauração operam em raiz isolada sem alterar o pai compartilhado', () => {
  const script = path.join(root, 'tests/deploy/publish-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PUBLISH_SIMULATION_OK/);
});

test('dry-run do atualizador central funciona em raiz isolada e não troca release', () => {
  const script = path.join(root, 'tests/deploy/update-dry-run-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /UPDATE_DRY_RUN_SIMULATION_OK/);
});

test('ativação inicial aceita árvore estrutural vazia e recusa arquivos existentes', () => {
  const script = path.join(root, 'tests/deploy/import-activation-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /IMPORT_ACTIVATION_SIMULATION_OK/);
});

test('reconciliação real em raiz isolada aplica e restaura configurações', () => {
  const script = path.join(root, 'tests/deploy/reconciliation-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RECONCILIATION_SIMULATION_OK/);
});

test('diagnóstico de segurança em raiz isolada não expõe valores secretos', () => {
  const script = path.join(root, 'tests/deploy/security-audit-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SECURITY_AUDIT_SIMULATION_OK/);
});

test('hook de renovação bloqueia falha de reload e ignora outra linhagem', () => {
  const script = path.join(root, 'tests/deploy/renewal-hook-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RENEWAL_HOOK_SIMULATION_OK/);
});

test('unidade systemd passa no parser real em rootfs isolado', () => {
  const script = path.join(root, 'tests/deploy/systemd-simulation.sh');
  const command = process.platform === 'win32' ? 'wsl.exe' : 'bash';
  const args = process.platform === 'win32'
    ? ['/bin/bash', `/mnt/${script[0].toLowerCase()}${script.slice(2).replaceAll('\\', '/')}`]
    : [script];
  const result = spawnSync(command, args, {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SYSTEMD_SIMULATION_(?:OK|SKIPPED)/);
});

test('ativação do import aceita somente diretórios estruturais vazios', () => {
  const lib = fs.readFileSync(path.join(scriptsDir, 'lib.sh'), 'utf8');
  assert.match(lib, /find "\$\{active_data\}" -mindepth 1 ! -type d -print -quit/);
  assert.match(lib, /snapshot \$\{snapshot_id\} já existe no estado ativo/);
  assert.doesNotMatch(lib, /rmdir "\$\{active_data\}"/);
  assert.match(lib, /find "\$\{active_data\}"[^\n]+! -type d/);
  const activate = fs.readFileSync(path.join(scriptsDir, '61-activate-storage-import.sh'), 'utf8');
  assert.match(activate, /activate_staged_storage "\$\{active_data\}" "\$\{activation\}" "\$\{snapshot_id\}"/);
});

test('atualização central oferece dry-run, checkpoint, confirmação e rollback automático', () => {
  const update = fs.readFileSync(path.join(scriptsDir, '96-switch-release.sh'), 'utf8');
  assert.match(update, /--dry-run/);
  assert.match(update, /run_storage "\$\{target\}" checkpoint/);
  assert.match(update, /run_storage "\$\{current\}" metrics --json/);
  assert.match(update, /95-homologate-vps\.sh" pulsobit\.tech "\$\{baseline_file\}"/);
  assert.doesNotMatch(update, /verify-expected-state\.mjs/);
  assert.match(update, /Digite PREPARAR/);
  assert.match(update, /Digite CONFIRMAR/);
  assert.match(update, /on_exit_rollback/);
  assert.match(update, /95-homologate-vps\.sh/);
  assert.doesNotMatch(update, /npm_config_jobs/);
  const rollback = fs.readFileSync(path.join(scriptsDir, '97-rollback-release.sh'), 'utf8');
  assert.match(rollback, /--dry-run/);
  assert.match(rollback, /Digite ROLLBACK/);
  assert.match(rollback, /run_storage "\$\{current\}" checkpoint/);
  assert.match(rollback, /run_storage "\$\{current\}" metrics --json/);
  assert.doesNotMatch(rollback, /verify-expected-state\.mjs/);
  assert.match(rollback, /95-homologate-vps\.sh" pulsobit\.tech "\$\{baseline_file\}" "\$\{target\}"/);
  assert.match(rollback, /banco e chave não foram alterados/);
  const homologation = fs.readFileSync(path.join(scriptsDir, '95-homologate-vps.sh'), 'utf8');
  assert.match(homologation, /baseline_file=\$\{2:-\}/);
  assert.match(homologation, /verify-metrics-baseline\.mjs/);
});

test('linha de base de métricas é dinâmica e bloqueia divergência', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulso-metrics-baseline-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const baseline = path.join(dir, 'baseline.json');
  const current = path.join(dir, 'current.json');
  const payload = {
    ok: true,
    result: {
      backend: 'sqlite',
      schemaVersion: 5,
      sourceFingerprint: 'fingerprint-dinamico',
      counts: {radarTopics: 901, drafts: 41},
      statuses: {radarTopics: {queued: 901}},
      ai: {calls: 77, chargedTokens: 12345},
      operationalAssets: {files: 9, bytes: 1234},
    },
  };
  fs.writeFileSync(baseline, JSON.stringify(payload));
  fs.writeFileSync(current, JSON.stringify(payload));
  const tool = path.join(root, 'tools/verify-metrics-baseline.mjs');
  const passed = spawnSync(process.execPath, [tool, baseline, current], {encoding: 'utf8'});
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /"dynamicBaseline": true/);

  payload.result.counts.radarTopics = 902;
  fs.writeFileSync(current, JSON.stringify(payload));
  const blocked = spawnSync(process.execPath, [tool, baseline, current], {encoding: 'utf8'});
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /counts\.radarTopics/);
});

test('Systemd usa limites na seção Unit e declara escrita Unix necessária', () => {
  const text = fs.readFileSync(path.join(root, 'deploy/systemd/pulso-digital.service.example'), 'utf8');
  const unit = text.match(/\[Unit\]([\s\S]*?)\[Service\]/)?.[1] || '';
  const service = text.match(/\[Service\]([\s\S]*?)\[Install\]/)?.[1] || '';
  assert.match(unit, /StartLimitIntervalSec=300/);
  assert.match(unit, /StartLimitBurst=3/);
  assert.doesNotMatch(service, /StartLimitIntervalSec|StartLimitBurst/);
  assert.match(service, /ReadWritePaths=\/opt\/pulso-digital\/current\/content/);
  assert.match(service, /ReadWritePaths=\/opt\/pulso-digital\/current\/public/);
  assert.match(service, /MemoryMax=512M/);
  assert.match(service, /CPUWeight=50/);
  assert.match(service, /MemorySwapMax=0/);
  assert.match(service, /TasksMax=64/);
  assert.match(service, /Nice=10/);
});

test('Nginx bloqueia privados antes de cache e HTTPS usa hook verificado', () => {
  const nginx = fs.readFileSync(path.join(root, 'deploy/nginx/pulsobit.tech.conf.example'), 'utf8');
  const hidden = nginx.indexOf('location ~ (^|/)\\.');
  const privateFiles = nginx.indexOf('sqlcipher|sqlite|db');
  const assets = nginx.indexOf('location ~* \\.(?:css|js|svg');
  assert.ok(hidden > 0 && hidden < assets);
  assert.ok(privateFiles > 0 && privateFiles < assets);
  assert.match(nginx, /location (?:\^~ )?\/\.well-known\/acme-challenge\//);
  assert.match(nginx, /server_tokens off/);
  assert.match(nginx, /max-age=3600, must-revalidate/);
  assert.doesNotMatch(nginx, /max-age=604800/);
  const certbot = fs.readFileSync(path.join(scriptsDir, '91-issue-certificate.sh'), 'utf8');
  assert.match(certbot, /--webroot/);
  assert.doesNotMatch(certbot, /--dns-cloudflare/);
  const hook = fs.readFileSync(path.join(root, 'deploy/letsencrypt/renewal-hooks/deploy/pulsobit-nginx.sh'), 'utf8');
  assert.match(hook, /nginx -t/);
  assert.match(hook, /systemctl reload nginx/);
  assert.match(hook, /RENEWED_LINEAGE/);
  assert.match(hook, /nginx reload failed/);
});

test('credenciais não aparecem em argumentos de runuser/env e ambiente é lido de forma protegida', () => {
  for (const name of expectedScripts) {
    const text = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    assert.doesNotMatch(text, /PULSO_STORAGE_KEY="\$\{PULSO_STORAGE_KEY\}"[^\n]*\n?/, name);
    assert.doesNotMatch(text, /runuser[^\n]*-- env\s+\\?\s*\n?\s*PULSO_STORAGE_KEY=/, name);
  }
  const lib = fs.readFileSync(path.join(scriptsDir, 'lib.sh'), 'utf8');
  assert.match(lib, /run_with_service_env\(\)/);
  assert.match(lib, /PULSO_ENV_FILE/);
  assert.match(lib, /owner.*root.*group.*SERVICE_GROUP/s);
  assert.match(lib, /env_bin.*-i HOME=/s);
  const audit = fs.readFileSync(path.join(scriptsDir, '01-audit-production-security.sh'), 'utf8');
  assert.match(audit, /<redacted>/);
  assert.doesNotMatch(audit, /cat\s+"\$\{ENV_FILE\}"/);
});

test('reconciliação exige confirmação, preserva backups e não altera firewall ou SSH', () => {
  const script = fs.readFileSync(path.join(scriptsDir, '94-reconcile-production.sh'), 'utf8');
  assert.match(script, /Digite RECONCILIAR/);
  assert.match(script, /rollback_all/);
  assert.match(script, /nginx -t/);
  assert.match(script, /systemd-analyze verify/);
  assert.match(script, /Firewall, SSH e serviços compartilhados: fora do escopo/);
  assert.match(script, /verify_release_code_trusted/);
  assert.doesNotMatch(script, /\bufw\s+enable/);
  assert.doesNotMatch(script, /systemctl\s+restart/);
});

test('código privilegiado recusa links e escrita do usuário de serviço', () => {
  const lib = fs.readFileSync(path.join(scriptsDir, 'lib.sh'), 'utf8');
  assert.match(lib, /verify_release_code_trusted\(\)/);
  assert.match(lib, /deploy.*src.*tools/s);
  assert.match(lib, /-type l -o -group/);
  assert.match(lib, /gravável pelo grupo ou por outros/);
  for (const name of ['94-reconcile-production.sh', '96-switch-release.sh', '97-rollback-release.sh']) {
    assert.match(fs.readFileSync(path.join(scriptsDir, name), 'utf8'), /verify_release_code_trusted/);
  }
});

test('backup operacional exige criptografia, restauração isolada e retenção não destrutiva', () => {
  const backup = fs.readFileSync(path.join(scriptsDir, '98-operational-backup.sh'), 'utf8');
  assert.match(backup, /restore-tests/);
  assert.match(backup, /run_storage "\$\{release\}" checkpoint/);
  assert.match(backup, /--target/);
  assert.doesNotMatch(backup, /storage\/data\/operational\.sqlcipher.*rm /);
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'ops/backup-policy.json'), 'utf8'));
  assert.deepEqual(policy.operational, {daily: 7, weekly: 4, monthly: 6});
  assert.equal(policy.warnings.sameHostIsNotDisasterRecovery, true);
});

test('documentação versionada de segurança não expõe detalhes privados da VPS', () => {
  const document = fs.readFileSync(path.join(root, 'docs/security-operations.md'), 'utf8');
  assert.match(document, /Cloudflare não substitui firewall na origem/);
  assert.match(document, /NEEDRESTART_MODE=l/);
  assert.match(document, /restore-tests/);
  assert.doesNotMatch(document, /\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  assert.doesNotMatch(document, /api-ordin-flow|contas-api|contrle_ticket|whisper-stt/);
  assert.doesNotMatch(document, /\b(?:3001|3100|3333|5432|8001)\b/);
});

test('run_npm prioriza o Node independente e não usa npm_config_jobs', () => {
  const text = fs.readFileSync(path.join(scriptsDir, 'lib.sh'), 'utf8');
  assert.match(text, /PATH="\$\{NODE_ROOT\}\/bin:\$\{PATH\}"/);
  assert.doesNotMatch(text, /npm_config_jobs/);
  const dependencies = fs.readFileSync(path.join(scriptsDir, '30-install-dependencies.sh'), 'utf8');
  assert.match(dependencies, /new Database\(':memory:'\)/);
  assert.match(dependencies, /sqlite-native-memory-ok/);
});

test('instalação usa prebuild SQLite sem executar scripts de dependências', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(packageJson.allowScripts, undefined);
  const dependencies = fs.readFileSync(path.join(scriptsDir, '30-install-dependencies.sh'), 'utf8');
  assert.match(dependencies, /run_npm ci --ignore-scripts/);
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.match(workflow, /npm ci --ignore-scripts/);
});

test('scripts operacionais exigem Ubuntu 24.04, mas simulações confinadas não', () => {
  const lib = fs.readFileSync(path.join(scriptsDir, 'lib.sh'), 'utf8');
  assert.match(lib, /require_ubuntu_2404\(\) \{\n  \[\[ \$\{TEST_MODE\} == "1" \]\] && return 0/);
  assert.match(lib, /VERSION_ID:-} == "24\.04"/);
  assert.match(lib, /PULSO_DEPLOY_TEST_MODE/);
});
