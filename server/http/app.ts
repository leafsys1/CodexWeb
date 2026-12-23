import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { TRUST_COOKIE, trustCookieOptions } from '../auth/trustedBrowsers.js';
import { ApiError } from '../lib/errors.js';
import { clientIp, cookieOptions, eventCtx, sessionCookie, type AppDeps } from './context.js';
import { handleError } from './errorHandler.js';
import { CSP } from './headers.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerApiKeyRoutes } from './routes/apiKeys.js';
import { registerCodexAdminRoutes } from './routes/codexAdmin.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { DSH_CSP, isDshProxy, registerDshRoutes } from './routes/dsh.js';
import { AGY_CSP, isAgyProxy, registerAgyRoutes } from './routes/agy.js';
import { isOrcaProxy, registerOrcaRoutes } from './routes/orca.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerVisualizationRoutes } from './routes/visualizations.js';
import { isVisualizationFrame } from './visualizationFrame.js';
import { registerFileRoutes } from './routes/files.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerSessionRoutes } from './routes/sessions.js';
import { registerSetupRoutes } from './routes/setup.js';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const UNAUTH_API_PER_MIN = 120;
/** Client-side routes of the web app; every other non-API path is a 404. */
const APP_ROUTES = ['/', '/setup', '/s/:sessionId', '/admin', '/admin/:tab', '/dsh', '/dsh/s/:sessionId', '/agy', '/agy/s/:sessionId', '/overview', '/duo', '/duo/:id', '/collab', '/collab/:id', '/orca', '/orca/:id'];

/**
 * Whether the /api guards apply. The router matches on the *decoded* path, so the raw
 * URL alone is not enough: check the matched route pattern as well. (Raw paths with
 * percent-escapes or backslashes are rejected before this is consulted.)
 */
function isApi(req: FastifyRequest): boolean {
  return Boolean(req.routeOptions.url?.startsWith('/api/')) || req.url.startsWith('/api/');
}

export async function buildApp(deps: AppDeps, opts: { logger?: FastifyServerOptions['logger'] } = {}): Promise<FastifyInstance> {
  const { config, limiter, audit } = deps;
  const cookieName = sessionCookie(config);
  const servedOverHttps = Boolean(config.tls) || (config.secureCookies && config.trustProxy !== false);

  const app = Fastify({
    logger: opts.logger ?? { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    // Requests are recorded in the api_log table instead of the process log.
    logController: new LogController({ disableRequestLogging: true }),
    routerOptions: { maxParamLength: 200 },
    ...(config.tls ? { https: { cert: fs.readFileSync(config.tls.cert), key: fs.readFileSync(config.tls.key) } } : {}),
  } as FastifyServerOptions);

  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: config.limits.maxUploadBytes + 1, files: 20, fields: 10, fieldSize: 4096, parts: 40, headerPairs: 200 },
  });

  app.decorateRequest('auth', null as never);

  // 1. Host allowlist (blocks DNS-rebinding), 2. resolve the sign-in and its key, 3. rate limit, 4. CSRF/Origin.
  app.addHook('onRequest', async (req, reply) => {
    const host = (req.headers.host ?? '').toLowerCase();
    const forwardedHost = config.trustProxy !== false ? req.host.toLowerCase() : host;
    if (!config.allowedHosts.has(host) && !config.allowedHosts.has(forwardedHost)) {
      audit.security('host_rejected', { ip: clientIp(req), userAgent: req.headers['user-agent'] }, { host: host.slice(0, 200) });
      return reply.status(421).send({ error: { code: 'forbidden_host' } });
    }
    // No route needs escapes in its path; refusing them keeps the guards and the router
    // looking at the same string (e.g. /%61pi/... must never reach an /api handler).
    if (/[%\\]/.test(req.url.split('?', 1)[0]!) && !isDshProxy(req)) {
      return reply.status(400).send({ error: { code: 'path_invalid' } });
    }

    req.auth = { login: null, key: null, admin: false };
    const ip = clientIp(req);
    const secret = req.cookies[cookieName];
    let login = secret ? deps.logins.validate(secret) : null;
    const trustSecret = config.secureCookies ? req.cookies[TRUST_COOKIE] : undefined;
    const trust = trustSecret ? deps.trustedBrowsers.validate(trustSecret) : null;
    // A live ordinary sign-in is never silently switched to a different key/browser.
    if (!login && trust) {
      const boundKey = deps.keys.get(trust.api_key_id);
      if (boundKey && deps.keys.consoleProblem(boundKey, ip) === null) {
        const restored = deps.logins.create(boundKey.id, ip, req.headers['user-agent']);
        deps.trustedBrowsers.attach(restored.row.id, trust.id);
        login = deps.logins.get(restored.row.id)!;
        reply.setCookie(cookieName, restored.secret, cookieOptions(config, Math.floor(config.sessions.maxMs / 1000)));
      }
    }
    const key = login ? deps.keys.get(login.api_key_id) : undefined;
    if (login && key) {
      // The key is checked on every request: revoking it, letting it expire or taking away
      // its console access ends the sign-in at once.
      const problem = deps.keys.consoleProblem(key, ip);
      if (problem === null) {
        req.auth = { login, key, admin: deps.logins.isAdmin(login) };
        deps.logins.touch(login, ip);
        deps.keys.touch(key, ip);
        if (trust && trust.id === login.trusted_browser_id && deps.trustedBrowsers.touch(trust, ip)) {
          reply.setCookie(TRUST_COOKIE, trustSecret!, trustCookieOptions);
        }
      } else if (problem === 'ip_not_allowed') {
        audit.security('api_key_rejected', { apiKeyId: key.id, ip, userAgent: req.headers['user-agent'] }, { reason: problem, via: 'console' });
      } else {
        deps.logins.revoke(login.id);
      }
    }

    // A dedicated Orca worker login may read turn state and submit replies on loopback.
    // Keep it out of console management, file APIs and integration proxies.
    if (req.auth.key?.folder === 'internal/orca-bridge') {
      const route = req.routeOptions.url;
      const read = req.method === 'GET' && (
        route === '/api/sessions/:id' || route === '/api/sessions/:id/history' ||
        route === '/api/sessions/:id/queue' || route === '/api/approvals'
      );
      const post = req.method === 'POST' && route === '/api/sessions/:id/turns';
      // Peer delivery is limited to bound sessions, goal edits to the developer
      // session of a locally bound collaboration. Validate the body after parsing.
      const edit = (req.method === 'POST' && (route === '/api/sessions/:id/queue' || route === '/api/sessions/:id/steer'))
        || ((req.method === 'PATCH' || req.method === 'POST') && route === '/api/sessions/:id/goal');
      if (req.raw.socket.remoteAddress !== '127.0.0.1' || (!read && !post && !edit)) {
        return reply.status(403).send({ error: { code: 'setting_not_allowed' } });
      }
    }

    if (!isApi(req)) return;
    const signedIn = req.auth.key;
    const limited = limiter.consume(
      signedIn ? `api:key:${signedIn.id}` : `api:ip:${ip}`,
      signedIn ? config.limits.apiPerMinute : UNAUTH_API_PER_MIN,
      60_000,
    );
    if (!limited.ok) {
      audit.security('rate_limited', eventCtx(req), { scope: 'api' });
      const retryAfterSec = Math.ceil(limited.retryAfterMs / 1000);
      return reply.status(429).header('Retry-After', String(retryAfterSec)).send({ error: { code: 'rate_limited', retryAfterSec } });
    }

    if (STATE_CHANGING.has(req.method)) {
      const origin = req.headers.origin;
      if (origin !== undefined && !config.allowedOrigins.has(origin)) {
        audit.security('origin_rejected', eventCtx(req), { origin: origin.slice(0, 200) });
        return reply.status(403).send({ error: { code: 'forbidden_origin' } });
      }
      if (req.headers['x-codex-console'] !== '1') {
        return reply.status(403).send({ error: { code: 'csrf_header_missing' } });
      }
    }
  });

  // Every /api route requires a sign-in unless it opts out via config.auth.
  app.addHook('preHandler', async (req) => {
    if (!isApi(req)) return;
    if (req.auth.key?.folder === 'internal/orca-bridge' &&
        req.method !== 'GET' && req.routeOptions.url !== '/api/sessions/:id/turns') {
      const id = (req.params as { id?: string }).id;
      const body = req.body as Record<string, unknown> | undefined;
      const isGoal = req.routeOptions.url === '/api/sessions/:id/goal';
      const valid = body && (isGoal
        ? typeof body.objective === 'string' && (req.method === 'PATCH'
          ? (body.expectedStatus === 'active' || body.expectedStatus === 'paused') && Object.keys(body).length === 2
          : Object.keys(body).length === 1)
        : typeof body.text === 'string' && Object.keys(body).length === 1);
      if (!valid || !id) throw new ApiError(403, 'setting_not_allowed');
      let bound = false;
      try {
        const file = await fs.promises.readFile(path.join(config.dataDir, 'collab', 'tasks.json'), 'utf8');
        const { tasks } = JSON.parse(file);
        bound = Array.isArray(tasks) && tasks.some(task => {
          const loop = task?.loop;
          const dev = loop ? loop.devEngine === 'codex' && loop.devSessionId === id
            : task?.leadEngine === 'codex' && task.leadSessionId === id;
          if (isGoal) return dev;
          return dev || (loop ? loop.auditEngine === 'codex' && loop.auditSessionId === id
            : Array.isArray(task?.workers) && task.workers.some((w: {engine: string; id: string}) => w.engine === 'codex' && w.id === id));
        });
      } catch { /* No readable binding is a denial. */ }
      if (!bound) throw new ApiError(403, 'setting_not_allowed');
    }
    const level = req.routeOptions.config?.auth ?? 'login';
    if (level === 'public') return;
    if (!deps.owner.exists()) throw new ApiError(503, 'setup_required');
    if (!req.auth.login) throw new ApiError(401, 'login_required');
    if (level === 'login') return;
    if (!req.auth.admin) throw new ApiError(403, 'admin_required');
    deps.logins.touchAdmin(req.auth.login);
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', isDshProxy(req) ? DSH_CSP : isAgyProxy(req) ? AGY_CSP : CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', isDshProxy(req) || isAgyProxy(req) || isOrcaProxy(req) || isVisualizationFrame(req.routeOptions.url) ? 'SAMEORIGIN' : 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    if (servedOverHttps) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (isApi(req) && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.addHook('onResponse', async (req, reply) => {
    if (!isApi(req)) return;
    const len = reply.getHeader('content-length');
    audit.api({
      deviceId: null,
      apiKeyId: req.auth?.key?.id ?? null,
      method: req.method,
      route: req.routeOptions.url ?? req.url.split('?')[0]!,
      status: reply.statusCode,
      durationMs: reply.elapsedTime,
      bytesIn: Number(req.headers['content-length'] ?? 0) || null,
      bytesOut: len === undefined ? null : Number(len),
      ip: clientIp(req),
    });
  });

  app.setErrorHandler(handleError);

  registerAuthRoutes(app, deps);
  registerSetupRoutes(app, deps);
  registerSessionRoutes(app, deps);
  registerVisualizationRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerProjectRoutes(app, deps);
  registerAdminRoutes(app, deps);
  registerApiKeyRoutes(app, deps);
  registerCodexAdminRoutes(app, deps);
  registerMcpRoutes(app, deps);
  await registerDshRoutes(app, deps);
  await registerAgyRoutes(app, deps);
  await registerOrcaRoutes(app, deps);
  app.get('/api/health', { config: { auth: 'public' } }, async () => ({ ok: true }));

  const hasWeb = fs.existsSync(path.join(config.webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      prefix: '/',
      index: false,
      // Serve whatever is in dist/web now (rebuilds during `npm run dev`); misses fall through to the SPA handler.
      wildcard: true,
      setHeaders(res, filePath) {
        const hashed = filePath.includes(`${path.sep}assets${path.sep}`);
        if (hashed) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.header('Pragma', 'no-cache');
        }
      },
    });
  }

  // The app shell, on the client-side routes only (the static plugin answers "/" with 403).
  for (const route of APP_ROUTES) {
    app.get(route, { config: { auth: 'public' } }, (_req, reply) => {
      if (!hasWeb) return reply.status(404).type('text/plain; charset=utf-8').send('Web UI not built: run `npm run build`.');
      return reply
        .header('Cache-Control', 'no-store, no-cache, must-revalidate')
        .header('Pragma', 'no-cache')
        .header('Expires', '0')
        .sendFile('index.html');
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if (isApi(req)) return reply.status(404).send({ error: { code: 'not_found' } });
    return reply.status(404).type('text/plain; charset=utf-8').send('Not found');
  });

  return app;
}
