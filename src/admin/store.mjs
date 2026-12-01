import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {closeQuietly, integrityCheck, openEncryptedDatabase} from '../storage/database.mjs';
import {check} from '../storage/common.mjs';
import {hashPassword, tokenHash, usernameKey, verifyPassword} from './security.mjs';

function nowIso(now) {
  return new Date(now).toISOString();
}

export class AdminStore {
  constructor({
    dbPath,
    key,
    passwordParameters,
    loginWindowMs = 900000,
    loginMaxAttempts = 5,
    sessionTtlMs = 28800000,
    sessionIdleMs = 1800000,
    now = () => Date.now(),
  }) {
    check(typeof dbPath === 'string' && path.isAbsolute(dbPath), 'ADMIN_DB', 'Caminho do banco administrativo inválido.');
    check(Buffer.isBuffer(key) && key.length === 32, 'ADMIN_DB', 'Chave administrativa inválida.');
    this.dbPath = dbPath;
    this.key = key;
    this.passwordParameters = passwordParameters;
    this.loginWindowMs = loginWindowMs;
    this.loginMaxAttempts = loginMaxAttempts;
    this.sessionTtlMs = sessionTtlMs;
    this.sessionIdleMs = sessionIdleMs;
    this.now = now;
    fs.mkdirSync(path.dirname(dbPath), {recursive: true, mode: 0o700});
    this.db = openEncryptedDatabase(dbPath, key);
    this.db.pragma('journal_mode=DELETE');
    this.db.pragma('synchronous=FULL');
    this.db.pragma('foreign_keys=ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        password_changed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        ip_hash TEXT NOT NULL,
        agent_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_login_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        username_hash TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        success INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        user_id TEXT,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        ip_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS admin_sessions_expiry ON admin_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS admin_attempts_window ON admin_login_attempts(at, username_hash, ip_hash);
      CREATE INDEX IF NOT EXISTS admin_audit_time ON admin_audit(at DESC);
    `);
    this.db.pragma('user_version=1');
    this.db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL').run(nowIso(this.now() - 86400000));
    this.db.prepare('DELETE FROM admin_login_attempts WHERE at <= ?').run(nowIso(this.now() - 86400000));
    const integrity = integrityCheck(this.db);
    check(integrity.ok, 'ADMIN_DB_INTEGRITY', 'Banco administrativo falhou na verificação de integridade.');
  }

  close() {
    closeQuietly(this.db);
  }

  userCount() {
    return Number(this.db.prepare('SELECT count(*) AS total FROM admin_users').get().total);
  }

  async createUser(username, password) {
    check(this.userCount() === 0, 'ADMIN_BOOTSTRAP_CLOSED', 'A credencial inicial já foi configurada; use o procedimento de troca de senha.');
    const key = usernameKey(username);
    const at = nowIso(this.now());
    const hash = await hashPassword(password, this.passwordParameters);
    const id = `admin-${crypto.randomUUID()}`;
    this.db.prepare('INSERT INTO admin_users(id, username, password_hash, disabled, created_at, password_changed_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(id, key, hash, at, at);
    this.audit({userId: id, action: 'admin-user-created', targetType: 'admin-user', targetId: id, details: {usernameHash: key}, ipHash: 'bootstrap'});
    return {id, usernameHash: key, createdAt: at};
  }

  userByUsername(username) {
    return this.db.prepare('SELECT * FROM admin_users WHERE username = ?').get(usernameKey(username)) || null;
  }

  userById(id) {
    return this.db.prepare('SELECT * FROM admin_users WHERE id = ?').get(String(id || '')) || null;
  }

  recentFailedAttempts(username, ipHash) {
    const since = nowIso(this.now() - this.loginWindowMs);
    return Number(this.db.prepare(`SELECT count(*) AS total FROM admin_login_attempts
      WHERE at >= ? AND (username_hash = ? OR ip_hash = ?) AND success = 0`)
      .get(since, usernameKey(username), ipHash).total);
  }

  recordAttempt(username, ipHash, success) {
    this.db.prepare('INSERT INTO admin_login_attempts(at, username_hash, ip_hash, success) VALUES (?, ?, ?, ?)')
      .run(nowIso(this.now()), usernameKey(username), ipHash, success ? 1 : 0);
  }

  async authenticate(username, password, ipHash, agentHash) {
    check(this.recentFailedAttempts(username, ipHash) < this.loginMaxAttempts, 'AUTH_RATE_LIMIT', 'Muitas tentativas de acesso. Aguarde antes de tentar novamente.');
    const user = this.userByUsername(username);
    const valid = user && user.disabled === 0
      ? await verifyPassword(password, user.password_hash, this.passwordParameters)
      : (await hashPassword(`invalid-${crypto.randomUUID()}`, this.passwordParameters), false);
    this.recordAttempt(username, ipHash, Boolean(valid));
    check(valid, 'AUTH_INVALID', 'Usuário ou senha inválidos.');
    const token = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(32).toString('base64url');
    const id = `session-${crypto.randomUUID()}`;
    const at = nowIso(this.now());
    this.db.prepare(`INSERT INTO admin_sessions(id, user_id, token_hash, csrf_token, created_at, seen_at, expires_at, ip_hash, agent_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, user.id, tokenHash(token), csrf, at, at, nowIso(this.now() + this.sessionTtlMs), ipHash, agentHash);
    this.audit({userId: user.id, action: 'login', targetType: 'session', targetId: id, ipHash});
    return {token, csrf, sessionId: id, user: {id: user.id, created_at: user.created_at}};
  }

  session(token) {
    if (!token) return null;
    const row = this.db.prepare(`SELECT s.*, u.disabled FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id
      WHERE s.token_hash = ?`).get(tokenHash(token));
    if (!row || row.revoked_at || row.disabled !== 0 || Date.parse(row.expires_at) <= this.now() ||
      Date.parse(row.seen_at) + this.sessionIdleMs <= this.now()) return null;
    return row;
  }

  validateCsrf(session, csrf) {
    if (!csrf || !session) return false;
    const actual = Buffer.from(String(csrf));
    const expected = Buffer.from(session.csrf_token);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  touchSession(session) {
    const idleExpiry = this.now() + this.sessionIdleMs;
    if (Date.parse(session.seen_at) + this.sessionIdleMs <= this.now()) return false;
    const expiresAt = Math.min(Date.parse(session.expires_at), idleExpiry);
    this.db.prepare('UPDATE admin_sessions SET seen_at = ?, expires_at = ? WHERE id = ?')
      .run(nowIso(this.now()), nowIso(expiresAt), session.id);
    return true;
  }

  revoke(token, ipHash) {
    const session = this.session(token);
    if (!session) return false;
    this.db.prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ?').run(nowIso(this.now()), session.id);
    this.audit({userId: session.user_id, action: 'logout', targetType: 'session', targetId: session.id, ipHash});
    return true;
  }

  revokeAllSessions(userId, ipHash = 'admin') {
    const at = nowIso(this.now());
    const result = this.db.prepare('UPDATE admin_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(at, userId);
    this.audit({userId, action: 'sessions-revoked-all', targetType: 'admin-user', targetId: userId, details: {revoked: Number(result.changes)}, ipHash});
    return {revoked: Number(result.changes)};
  }

  async changePassword(userId, currentPassword, newPassword, ipHash = 'admin') {
    const user = this.userById(userId);
    check(user && user.disabled === 0, 'AUTH_INVALID', 'Usuário administrativo indisponível.');
    check(await verifyPassword(currentPassword, user.password_hash, this.passwordParameters), 'AUTH_INVALID', 'Senha atual inválida.');
    check(currentPassword !== newPassword, 'AUTH_INPUT', 'A nova senha deve ser diferente da atual.');
    const hash = await hashPassword(newPassword, this.passwordParameters);
    const apply = this.db.transaction(() => {
      this.db.prepare('UPDATE admin_users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(hash, nowIso(this.now()), userId);
      const revoked = this.revokeAllSessions(userId, ipHash).revoked;
      this.audit({userId, action: 'password-changed', targetType: 'admin-user', targetId: userId, details: {sessionsRevoked: revoked}, ipHash});
      return {changed: true, sessionsRevoked: revoked};
    });
    return apply();
  }

  audit({userId = null, action, targetType = null, targetId = null, details = {}, ipHash = 'unknown'}) {
    check(typeof action === 'string' && action.length >= 3 && action.length <= 120, 'ADMIN_AUDIT', 'Ação administrativa inválida.');
    const safeDetails = JSON.stringify(details, (key, value) => /password|secret|key|token/i.test(key) ? '[redacted]' : value);
    this.db.prepare(`INSERT INTO admin_audit(at, user_id, action, target_type, target_id, details_json, ip_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(nowIso(this.now()), userId, action, targetType, targetId, safeDetails, ipHash);
  }

  auditList({limit = 50} = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return this.db.prepare('SELECT id, at, user_id, action, target_type, target_id, details_json FROM admin_audit ORDER BY id DESC LIMIT ?')
      .all(safeLimit)
      .map((row) => ({...row, details: JSON.parse(row.details_json), details_json: undefined}));
  }

  setting(key) {
    const row = this.db.prepare('SELECT value_json FROM admin_settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value_json) : null;
  }

  setSetting(key, value, userId) {
    this.db.prepare(`INSERT INTO admin_settings(key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(key, JSON.stringify(value), nowIso(this.now()), userId);
  }
}
