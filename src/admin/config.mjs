import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {check, readJson} from '../storage/common.mjs';

export function loadAdminConfig(root) {
  const config = readJson(path.join(root, 'admin/config.json'), 65536);
  check(config.schemaVersion === '1.0', 'ADMIN_CONFIG', 'Versão da configuração administrativa inválida.');
  check(config.host === '127.0.0.1' || config.host === 'localhost', 'ADMIN_CONFIG', 'A central local deve escutar exclusivamente em loopback.');
  check(Number.isInteger(config.port) && config.port >= 1024 && config.port <= 65535, 'ADMIN_CONFIG', 'Porta administrativa inválida.');
  check(Number.isInteger(config.sessionTtlMs) && config.sessionTtlMs >= 300000 && config.sessionTtlMs <= 86400000, 'ADMIN_CONFIG', 'Expiração de sessão inválida.');
  check(Number.isInteger(config.sessionIdleMs) && config.sessionIdleMs >= 60000 && config.sessionIdleMs <= config.sessionTtlMs, 'ADMIN_CONFIG', 'Expiração ociosa inválida.');
  check(Number.isInteger(config.loginWindowMs) && config.loginWindowMs >= 60000, 'ADMIN_CONFIG', 'Janela de rate limit inválida.');
  check(Number.isInteger(config.loginMaxAttempts) && config.loginMaxAttempts >= 3 && config.loginMaxAttempts <= 20, 'ADMIN_CONFIG', 'Limite de autenticação inválido.');
  check(Number.isInteger(config.bodyLimitBytes) && config.bodyLimitBytes >= 1024 && config.bodyLimitBytes <= 1048576, 'ADMIN_CONFIG', 'Limite de corpo inválido.');
  check(config.password?.algorithm === 'scrypt', 'ADMIN_CONFIG', 'Algoritmo de senha inválido.');
  check(Number.isInteger(config.password.cost) && config.password.cost >= 16384 && config.password.cost <= 131072, 'ADMIN_CONFIG', 'Custo scrypt inválido.');
  check(config.password.blockSize === 8 && config.password.parallelization === 1 && config.password.keyLength === 64, 'ADMIN_CONFIG', 'Parâmetros scrypt inválidos.');
  check(Array.isArray(config.trustedHosts) && config.trustedHosts.length > 0, 'ADMIN_CONFIG', 'Hosts administrativos ausentes.');
  check(Array.isArray(config.trustedOrigins) && config.trustedOrigins.length > 0, 'ADMIN_CONFIG', 'Origens administrativas ausentes.');
  return config;
}

export function adminDatabasePath(root) {
  const stateRoot = path.resolve(process.env.PULSO_DATA_ROOT || root);
  return path.join(stateRoot, 'storage/data/admin-control.sqlcipher');
}

export function adminDerivedKey(storageKey) {
  check(Buffer.isBuffer(storageKey) && storageKey.length === 32, 'STORAGE_KEY_INVALID', 'Chave operacional inválida.');
  return Buffer.from(crypto.hkdfSync('sha256', storageKey, Buffer.from('pulso-admin-v1'), Buffer.from('admin-database-aes'), 32));
}

export function adminConfigExists(root) {
  return fs.existsSync(path.join(root, 'admin/config.json'));
}
