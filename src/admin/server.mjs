import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {check} from '../storage/common.mjs';
import {
  clearSessionCookie,
  clientKey,
  parseCookies,
  sessionCookie,
  validatePassword,
  validateUsername,
} from './security.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function securityHeaders() {
  return {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };
}

function sendJson(res, status, value) {
  if (res.headersSent) return;
  const bytes = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {...securityHeaders(), 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length});
  res.end(bytes);
}

function sendError(res, status, code, message) {
  sendJson(res, status, {ok: false, error: {code, message}});
}

function normalizeRemote(value) {
  return String(value || '').replace(/^::ffff:/, '');
}

function requestIp(req) {
  return clientKey(normalizeRemote(req.socket.remoteAddress));
}

function requestAgent(req) {
  return clientKey(req.headers['user-agent'] || 'unknown');
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Corpo da requisição excede o limite.'), {code: 'BODY_LIMIT'}));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('JSON inválido.'), {code: 'INVALID_JSON'}));
      }
    });
    req.on('error', reject);
  });
}

function staticFile(root, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  check(!relative.includes('\\') && !relative.split('/').some((part) => !part || part === '..'), 'STATIC_PATH', 'Caminho estático inválido.');
  const file = path.resolve(root, 'admin/web', relative);
  check(file.startsWith(path.resolve(root, 'admin/web') + path.sep), 'STATIC_PATH', 'Caminho estático fora do escopo.');
  const stat = fs.lstatSync(file);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2097152, 'STATIC_PATH', 'Arquivo estático inválido.');
  return file;
}

function cookieOptions(config, req) {
  return {maxAgeSeconds: Math.floor(config.sessionTtlMs / 1000), secure: config.secureCookies || req.socket.encrypted === true};
}

export function createAdminServer({
  root,
  config,
  store,
  dataService,
  logger = () => {},
}) {
  const webRoot = path.join(root, 'admin/web');
  let server;

  function validHost(req) {
    const host = String(req.headers.host || '').toLowerCase();
    const runtimeHosts = server?.address()
      ? [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`]
      : [];
    return [...config.trustedHosts, ...runtimeHosts].map((item) => item.toLowerCase()).includes(host);
  }

  function validOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    const runtimeOrigins = server?.address()
      ? [`http://127.0.0.1:${server.address().port}`, `http://localhost:${server.address().port}`]
      : [];
    return [...config.trustedOrigins, ...runtimeOrigins].map((item) => item.toLowerCase()).includes(String(origin).toLowerCase());
  }

  function authenticated(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.cookieName];
    const session = store.session(token);
    if (!session) return null;
    if (!store.touchSession(session)) return null;
    return {...session, token};
  }

  function requireCsrf(req, session) {
    check(store.validateCsrf(session, req.headers['x-csrf-token']), 'CSRF', 'Token CSRF inválido.');
  }

  async function login(req, res) {
    const body = await readBody(req, config.bodyLimitBytes);
    const username = validateUsername(body.username);
    const password = validatePassword(body.password);
    if (store.userCount() === 0) return sendError(res, 503, 'ADMIN_NOT_INITIALIZED', 'Configure a credencial administrativa inicial no terminal local.');
    const result = await store.authenticate(username, password, requestIp(req), requestAgent(req));
    res.setHeader('Set-Cookie', sessionCookie(config.cookieName, result.token, cookieOptions(config, req)));
    sendJson(res, 200, {ok: true, user: result.user, csrfToken: result.csrf, sessionExpiresAt: new Date(Date.now() + config.sessionTtlMs).toISOString()});
  }

  async function routeApi(req, res, url) {
    if (url.pathname === '/api/auth/login' && req.method === 'POST') return login(req, res);
    const session = authenticated(req);
    if (url.pathname === '/api/auth/session' && req.method === 'GET') {
      return session
        ? sendJson(res, 200, {ok: true, authenticated: true, user: {id: session.user_id}, csrfToken: session.csrf_token, initialized: store.userCount() > 0})
        : sendJson(res, 200, {ok: true, authenticated: false, initialized: store.userCount() > 0});
    }
    if (!session) return sendError(res, 401, 'AUTH_REQUIRED', 'Autenticação administrativa necessária.');
    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      requireCsrf(req, session);
      store.revoke(session.token, requestIp(req));
      res.setHeader('Set-Cookie', clearSessionCookie(config.cookieName, cookieOptions(config, req)));
      return sendJson(res, 200, {ok: true});
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) requireCsrf(req, session);
    if (url.pathname === '/api/auth/password-change' && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = await store.changePassword(session.user_id, body.currentPassword, body.newPassword, requestIp(req));
      res.setHeader('Set-Cookie', clearSessionCookie(config.cookieName, cookieOptions(config, req)));
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/auth/sessions/revoke-all' && req.method === 'POST') {
      const result = store.revokeAllSessions(session.user_id, requestIp(req));
      res.setHeader('Set-Cookie', clearSessionCookie(config.cookieName, cookieOptions(config, req)));
      return sendJson(res, 200, {ok: true, data: result});
    }

    if (url.pathname.startsWith('/api/preview/current/') && req.method === 'GET') {
      const relative = decodeURIComponent(url.pathname.slice('/api/preview/current/'.length));
      check(relative && !relative.includes('\\') && !relative.split('/').some((part) => part === '..' || part.includes('\0')), 'PREVIEW_PATH', 'Caminho de prévia inválido.');
      const previewRoot = path.resolve(root, 'reports/evidence/latest/admin-preview/site');
      const file = path.resolve(previewRoot, relative);
      check(file.startsWith(previewRoot + path.sep), 'PREVIEW_PATH', 'Caminho de prévia fora do escopo.');
      const stat = fs.lstatSync(file);
      check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2097152, 'PREVIEW_PATH', 'Arquivo de prévia inválido.');
      res.writeHead(200, {...securityHeaders(), 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size});
      return res.end(fs.readFileSync(file));
    }

    if (url.pathname === '/api/dashboard' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.dashboard()});
    if (url.pathname === '/api/radar' && req.method === 'GET') {
      return sendJson(res, 200, {ok: true, data: dataService.radarList(Object.fromEntries(url.searchParams))});
    }
    const radarAction = /^\/api\/radar\/(pauta-[a-f0-9]{24})\/(select|dismiss|reassess)$/.exec(url.pathname);
    if (radarAction && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = await dataService.radarAction(radarAction[1], radarAction[2], {reason: body.reason});
      store.audit({userId: session.user_id, action: `radar-${radarAction[2]}`, targetType: 'radar-topic', targetId: radarAction[1], details: {reason: body.reason || null}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    const radarDetail = /^\/api\/radar\/(pauta-[a-f0-9]{24})$/.exec(url.pathname);
    if (radarDetail && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.radarDetail(radarDetail[1])});

    if (url.pathname === '/api/articles' && req.method === 'GET') {
      return sendJson(res, 200, {ok: true, data: dataService.articlesList(Object.fromEntries(url.searchParams))});
    }
    const article = /^\/api\/articles\/(pauta-[a-f0-9]{24})$/.exec(url.pathname);
    if (article && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.articleDetail(article[1])});
    if (article && req.method === 'PUT') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = await dataService.reviseArticle(article[1], {
        title: body.title,
        summary: body.summary,
        reason: body.reason,
        userId: session.user_id,
      });
      store.audit({userId: session.user_id, action: 'article-revise', targetType: 'newsroom-topic', targetId: article[1], details: {reason: body.reason}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    const preview = /^\/api\/articles\/(pauta-[a-f0-9]{24})\/preview$/.exec(url.pathname);
    if (preview && req.method === 'POST') {
      const result = dataService.previewArticle(preview[1]);
      store.audit({userId: session.user_id, action: 'article-private-preview', targetType: 'newsroom-topic', targetId: preview[1], details: {target: result.target}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    const verify = /^\/api\/articles\/(pauta-[a-f0-9]{24})\/verify$/.exec(url.pathname);
    if (verify && req.method === 'POST') {
      const result = await dataService.verifyArticle(verify[1]);
      store.audit({userId: session.user_id, action: 'article-verify', targetType: 'newsroom-topic', targetId: verify[1], details: {}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }

    if (url.pathname === '/api/images' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.images()});
    const image = /^\/api\/images\/([a-f0-9]{24})\/content$/.exec(url.pathname);
    if (image && req.method === 'GET') {
      const asset = dataService.imageContent(image[1]);
      res.writeHead(200, {...securityHeaders(), 'Content-Type': asset.media_type, 'Content-Length': asset.content.length});
      return res.end(asset.content);
    }

    if (url.pathname === '/api/publications' && req.method === 'GET') {
      return sendJson(res, 200, {ok: true, data: dataService.publications(Object.fromEntries(url.searchParams))});
    }
    if (url.pathname === '/api/automation' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.automation()});
    if (url.pathname === '/api/supervision' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.supervisionStatus()});
    if (url.pathname === '/api/supervision/authorize' && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = dataService.authorizeSupervision(body, {userId: session.user_id});
      store.audit({userId: session.user_id, action: 'supervision-authorize', targetType: 'supervision', targetId: result.id, details: {expiresAt: result.expiresAt, limits: result.limits}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/supervision/stop' && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = dataService.stopSupervision({reason: body.reason, userId: session.user_id});
      store.audit({userId: session.user_id, action: 'supervision-stop', targetType: 'supervision', targetId: result.id, details: {reason: body.reason}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/supervision/revoke' && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = dataService.revokeSupervision({reason: body.reason, userId: session.user_id});
      store.audit({userId: session.user_id, action: 'supervision-revoke', targetType: 'supervision', targetId: result.id, details: {reason: body.reason}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/supervision/execute' && req.method === 'POST') {
      return sendJson(res, 200, {ok: true, data: dataService.executeSupervision()});
    }
    const retryJob = /^\/api\/automation\/jobs\/(job-[a-f0-9-]{36})\/retry$/.exec(url.pathname);
    if (retryJob && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = dataService.retryAutomationJob(retryJob[1], {reason: body.reason, userId: session.user_id});
      store.audit({userId: session.user_id, action: 'automation-retry', targetType: 'automation-job', targetId: retryJob[1], details: {reason: body.reason}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/automation/actions' && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = await dataService.automationAction(body.action, {reason: body.reason, userId: session.user_id});
      store.audit({userId: session.user_id, action: `automation-${body.action}`, targetType: 'automation', details: {reason: body.reason || null}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/ai' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.aiUsage(Object.fromEntries(url.searchParams))});
    const providerReset = /^\/api\/ai\/providers\/(groq|gemini)\/confirm$/.exec(url.pathname);
    if (providerReset && req.method === 'POST') {
      const body = await readBody(req, config.bodyLimitBytes);
      const result = dataService.confirmProviderAvailability(providerReset[1], {reason: body.reason, userId: session.user_id});
      store.audit({userId: session.user_id, action: 'provider-confirm-available', targetType: 'ai-provider', targetId: providerReset[1], details: {reason: body.reason}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: result});
    }
    if (url.pathname === '/api/system' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.system()});
    if (url.pathname === '/api/settings' && req.method === 'GET') return sendJson(res, 200, {ok: true, data: dataService.settings()});
    if (url.pathname === '/api/settings' && req.method === 'PUT') {
      const body = await readBody(req, config.bodyLimitBytes);
      check(typeof body.key === 'string', 'SETTING', 'Configuração obrigatória.');
      const previousValue = dataService.settings().editable.find((item) => item.key === body.key)?.value ?? null;
      const result = dataService.updateSetting(body.key, body.value, session.user_id);
      store.audit({userId: session.user_id, action: 'setting-update', targetType: 'setting', targetId: body.key, details: {previousValue, newValue: result.value}, ipHash: requestIp(req)});
      return sendJson(res, 200, {ok: true, data: {key: result.key, value: result.value}});
    }
    if (url.pathname === '/api/audit' && req.method === 'GET') {
      return sendJson(res, 200, {ok: true, data: store.auditList({limit: url.searchParams.get('limit')})});
    }
    return sendError(res, 404, 'NOT_FOUND', 'Rota administrativa não encontrada.');
  }

  server = http.createServer(async (req, res) => {
    const started = Date.now();
    try {
      if (!validHost(req) || !validOrigin(req)) return sendError(res, 403, 'ORIGIN', 'Host ou origem não autorizado.');
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith('/api/')) return await routeApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'METHOD', 'Método não permitido.');
      const file = staticFile(root, url.pathname);
      const stat = fs.statSync(file);
      res.writeHead(200, {...securityHeaders(), 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size});
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    } catch (error) {
      const status = error.code === 'AUTH_RATE_LIMIT' ? 429
        : error.code === 'AUTH_INVALID' ? 401
          : ['CSRF', 'ORIGIN'].includes(error.code) ? 403
            : ['BODY_LIMIT', 'INVALID_JSON', 'AUTH_INPUT', 'INPUT', 'SETTING', 'REASON', 'ACTION'].includes(error.code) ? 400
              : error.code === 'ADMIN_NOT_INITIALIZED' ? 503
                : error.code === 'NOT_FOUND' ? 404
                  : ['LOCK_REQUIRED', 'LOCK_BUSY', 'ADMIN_CONFIG_BUSY', 'CONCURRENT_CHANGE', 'RECOVERY_REQUIRED', 'SUPERVISION_DISABLED', 'SUPERVISION_AUTH_REQUIRED', 'SUPERVISION_MODEL', 'SUPERVISION_FREE_TIER', 'SUPERVISION_BILLING', 'SUPERVISION_QUOTA', 'SUPERVISION_FALLBACK', 'SUPERVISION_CONFIRMATION', 'SUPERVISION_ACTIVE', 'SUPERVISION_LIMIT', 'SUPERVISION_TOPIC', 'SUPERVISION_EXECUTION_BLOCKED'].includes(error.code) ? 409 : 500;
      if (status === 500) logger({level: 'error', method: req.method, path: req.url, code: error.code || 'ERROR', message: error.message});
      sendError(res, status, error.code || 'ERROR', status === 500 ? 'Falha interna ao processar a operação.' : error.message);
    } finally {
      logger({level: 'info', method: req.method, path: req.url, status: res.statusCode, durationMs: Date.now() - started});
    }
  });
  return server;
}
