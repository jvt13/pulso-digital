import crypto from 'node:crypto';
import {check} from '../storage/common.mjs';

function normalizeUsername(value) {
  const username = String(value || '').trim().toLowerCase();
  check(/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username), 'AUTH_INPUT', 'Usuário administrativo inválido.');
  return username;
}

function normalizePassword(value) {
  const password = String(value || '');
  check(password.length >= 12 && password.length <= 200, 'AUTH_INPUT', 'A senha deve ter entre 12 e 200 caracteres.');
  check(!/[\u0000\r\n]/.test(password), 'AUTH_INPUT', 'A senha contém caracteres inválidos.');
  return password;
}

function derive(password, salt, parameters) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      parameters.keyLength,
      {
        N: parameters.cost,
        r: parameters.blockSize,
        p: parameters.parallelization,
        maxmem: parameters.maxMemory,
      },
      (error, result) => error ? reject(error) : resolve(result),
    );
  });
}

export async function hashPassword(password, parameters) {
  const value = normalizePassword(password);
  const salt = crypto.randomBytes(16);
  const hash = await derive(value, salt, parameters);
  return [
    'scrypt',
    parameters.cost,
    parameters.blockSize,
    parameters.parallelization,
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(password, encoded, parameters) {
  try {
    const [algorithm, cost, blockSize, parallelization, salt, expected] = String(encoded || '').split('$');
    check(algorithm === 'scrypt' && Number(cost) === parameters.cost && Number(blockSize) === parameters.blockSize && Number(parallelization) === parameters.parallelization, 'PASSWORD_HASH', 'Parâmetros de senha inesperados.');
    const expectedBytes = Buffer.from(expected, 'base64url');
    const actual = await derive(String(password || ''), Buffer.from(salt, 'base64url'), parameters);
    return expectedBytes.length === actual.length && crypto.timingSafeEqual(expectedBytes, actual);
  } catch {
    return false;
  }
}

export function usernameKey(username) {
  return crypto.createHash('sha256').update(normalizeUsername(username)).digest('hex');
}

export function opaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function clientKey(value) {
  return crypto.createHash('sha256').update(String(value || 'unknown')).digest('hex');
}

export function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (/^[A-Za-z0-9_-]+$/.test(key) && value.length <= 4096) result[key] = value;
  }
  return result;
}

export function sessionCookie(name, token, {maxAgeSeconds, secure}) {
  return `${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(name, {secure}) {
  return `${name}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function validateUsername(value) {
  return normalizeUsername(value);
}

export function validatePassword(value) {
  return normalizePassword(value);
}

export function safeEqualHex(left, right) {
  try {
    const a = Buffer.from(String(left), 'hex');
    const b = Buffer.from(String(right), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
