import fs from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import type { IncomingHttpHeaders as Http2Headers } from 'node:http2';
import httpProxy from '@fastify/http-proxy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AgyIntegrationStatus } from '../../../shared/api.js';
import { ApiError } from '../../lib/errors.js';
import { clientIp, type AppDeps } from '../context.js';

export const AGY_PREFIX = '/integrations/agy';
const GATEWAY_HEADER = 'x-codexweb-agy-gateway';
export const AGY_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "worker-src 'none'",
].join('; ');

export function isAgyProxy(req: FastifyRequest): boolean {
  const route = req.routeOptions.url ?? '';
  const pathname = req.url.split('?', 1)[0]!;
  return route === AGY_PREFIX || route.startsWith(AGY_PREFIX + '/') ||
    pathname === AGY_PREFIX || pathname.startsWith(AGY_PREFIX + '/');
}

/** AGY is an independent, unrestricted execution host, so a scoped/restricted Codex key cannot enter it. */
function requireAgyAccess(req: FastifyRequest, deps: AppDeps): void {
  if (!deps.owner.exists()) throw new ApiError(503, 'setup_required');
  const key = req.auth.key;
  if (!req.auth.login || !key) throw new ApiError(401, 'login_required');
  if (key.consoleAccess !== 'full' || key.maxSandbox !== 'danger-full-access' ||
      !key.allowNetwork || key.approvals === 'deny') {
    throw new ApiError(403, 'agy_access_denied');
  }
}

function isAgyAdminPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?', 1)[0]!;
  return pathname === AGY_PREFIX + '/api/admin' || pathname.startsWith(AGY_PREFIX + '/api/admin/');
}

async function readGatewayKey(file: string): Promise<string | null> {
  try {
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 512) return null;
      const value = (await handle.readFile('utf8')).trim();
      return /^[A-Za-z0-9_-]{32,256}$/.test(value) ? value : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function registerAgyRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const upstream = new URL(deps.config.agy.url);
  const active = new Map<FastifyRequest, () => void>();
  const gatewayKeys = new WeakMap<object, string>();

  app.get('/api/integrations/agy/status', async (req): Promise<AgyIntegrationStatus> => {
    requireAgyAccess(req, deps);
    const key = await readGatewayKey(deps.config.agy.gatewayFile);
    if (!key) return { state: 'not_configured', frameUrl: null };
    try {
      const response = await fetch(new URL('/api/health', upstream), {
        headers: { [GATEWAY_HEADER]: key },
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
      });
      await response.body?.cancel();
      if (response.ok) return { state: 'ready', frameUrl: AGY_PREFIX + '/' };
    } catch { /* Offline or unavailable upstream. */ }
    return { state: 'not_running', frameUrl: null };
  });

  const rewriteRequestHeaders = (req: object, original: IncomingHttpHeaders | Http2Headers) => {
    const headers = { ...original };
    for (const key of Object.keys(headers)) {
      if (key.startsWith('x-forwarded-') || key.startsWith('x-codex') ||
          ['authorization', 'proxy-authorization', 'cookie', 'forwarded', 'referer'].includes(key)) delete headers[key];
    }
    headers.host = upstream.host;
    headers[GATEWAY_HEADER] = gatewayKeys.get(req)!;
    // Keep the already validated public Origin so the upstream can enforce it independently.
    return headers;
  };

  await app.register(async (scope) => {
    // The AGY service owns request parsing and response streams.
    scope.removeAllContentTypeParsers();
    scope.addHook('onRoute', (options) => { options.bodyLimit = 10 * 1024 * 1024; });
    scope.addHook('onRequest', async (req) => {
      requireAgyAccess(req, deps);
      if (isAgyAdminPath(req.url)) {
        if (!req.auth.admin) throw new ApiError(403, 'admin_required');
        deps.logins.touchAdmin(req.auth.login!);
      }
      const origin = req.headers.origin;
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          (origin !== undefined && !deps.config.allowedOrigins.has(origin))) {
        throw new ApiError(403, 'forbidden_origin');
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        if (origin === undefined) throw new ApiError(403, 'forbidden_origin');
        if (req.headers['x-codexweb-agy'] !== '1') throw new ApiError(403, 'csrf_header_missing');
      }
      const key = await readGatewayKey(deps.config.agy.gatewayFile);
      if (!key) throw new ApiError(503, 'agy_not_configured');
      gatewayKeys.set(req, key);
    });

    await scope.register(httpProxy, {
      upstream: upstream.origin,
      prefix: AGY_PREFIX,
      internalRewriteLocationHeader: false,
      preHandler: async (req, reply) => {
        if (req.url.split('?', 1)[0] === AGY_PREFIX) return reply.redirect(AGY_PREFIX + '/', 308);
        const loginId = req.auth.login!.id;
        const keyId = req.auth.key!.id;
        const ip = clientIp(req);
        const socket = req.raw.socket;
        const adminOnly = isAgyAdminPath(req.url);
        const check = () => {
          const login = deps.logins.get(loginId);
          const key = deps.keys.get(keyId);
          if (!login || !deps.logins.isLive(login) || (adminOnly && !deps.logins.isAdmin(login)) || !key || deps.keys.consoleProblem(key, ip) !== null ||
              key.consoleAccess !== 'full' || key.maxSandbox !== 'danger-full-access' ||
              !key.allowNetwork || key.approvals === 'deny') socket.destroy();
        };
        active.set(req, check);
        const cleanup = () => {
          active.delete(req);
          socket.off('close', cleanup);
          reply.raw.off('close', cleanup);
        };
        socket.once('close', cleanup);
        reply.raw.once('close', cleanup);
      },
      replyOptions: {
        rewriteRequestHeaders,
        rewriteHeaders(headers) {
          const output = { ...headers };
          // The gateway credential is never sent to the browser. AGY owns Google auth.
          for (const key of Object.keys(output)) {
            if (key.startsWith('access-control-') || ['set-cookie', 'set-cookie2', GATEWAY_HEADER,
              'www-authenticate', 'proxy-authenticate', 'service-worker-allowed'].includes(key)) delete output[key];
          }
          if (output.location) {
            try {
              const location = new URL(String(output.location), upstream);
              if (location.origin === upstream.origin) {
                output.location = location.pathname.startsWith(AGY_PREFIX + '/') ? location.pathname + location.search + location.hash :
                  AGY_PREFIX + location.pathname + location.search + location.hash;
              } else delete output.location;
            } catch { delete output.location; }
          }
          output['content-security-policy'] = AGY_CSP;
          output['cache-control'] = 'private, no-store';
          output['x-accel-buffering'] = 'no';
          return output;
        },
        onError(reply) {
          // Do not expose an upstream URL, request headers, or credential-bearing diagnostics.
          reply.status(502).send({ error: { code: 'agy_not_running' } });
        },
      },
    });
  });

  const recheck = () => { for (const check of active.values()) check(); };
  const timer = setInterval(recheck, 5000);
  timer.unref();
  deps.logins.changes.on('changed', recheck);
  app.addHook('preClose', async () => {
    clearInterval(timer);
    deps.logins.changes.off('changed', recheck);
    for (const req of active.keys()) req.raw.socket.destroy();
    active.clear();
  });
}
