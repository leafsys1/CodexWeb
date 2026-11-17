import type { IncomingHttpHeaders } from 'node:http';
import type { IncomingHttpHeaders as Http2Headers } from 'node:http2';
import httpProxy from '@fastify/http-proxy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../../lib/errors.js';
import { DshGateway } from '../../services/dsh.js';
import { clientIp, type AppDeps } from '../context.js';

export const DSH_PREFIX = '/integrations/dsh';
// DSH's native plugin loader uses inline bootstrap code, styles and its own base URI.
// This policy applies to DSH responses only; the CodexWeb application keeps its strict CSP.
export const DSH_CSP = "frame-ancestors 'self'; base-uri 'self'";

export function isDshProxy(req: FastifyRequest): boolean {
  const route = req.routeOptions.url ?? '';
  const pathname = req.url.split('?', 1)[0]!;
  return route === DSH_PREFIX || route.startsWith(DSH_PREFIX + '/') || pathname === DSH_PREFIX || pathname.startsWith(DSH_PREFIX + '/');
}

/** DSH is an independent, unrestricted host, so a scoped/restricted Codex key cannot enter it. */
function requireDshAccess(req: FastifyRequest, deps: AppDeps): void {
  if (!deps.owner.exists()) throw new ApiError(503, 'setup_required');
  const key = req.auth.key;
  if (!req.auth.login || !key) throw new ApiError(401, 'login_required');
  if (key.consoleAccess !== 'full' || key.maxSandbox !== 'danger-full-access' || !key.allowNetwork || key.approvals === 'deny') {
    throw new ApiError(403, 'dsh_access_denied');
  }
}

export async function registerDshRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const gateway = new DshGateway(deps.config.dsh);
  const upstream = new URL(deps.config.dsh.url);
  const active = new Map<FastifyRequest, () => void>();
  app.get('/api/integrations/dsh/status', async (req) => {
    requireDshAccess(req, deps);
    return gateway.status();
  });

  const rewriteRequestHeaders = (req: { headers: IncomingHttpHeaders | Http2Headers }, original: IncomingHttpHeaders | Http2Headers) => {
    const headers = { ...original };
    for (const key of Object.keys(headers)) {
      if (key.startsWith('x-forwarded-') || ['authorization', 'proxy-authorization', 'cookie', 'x-codex-console', 'forwarded'].includes(key)) delete headers[key];
    }
    headers.host = upstream.host;
    headers.cookie = gateway.cookieHeader(req.headers.cookie);
    if (req.headers.origin) headers.origin = upstream.origin;
    if (req.headers.referer) headers.referer = upstream.origin + '/';
    return headers;
  };

  await app.register(async (scope) => {
    // The console's multipart parser must not consume DSH's native request stream.
    scope.removeAllContentTypeParsers();
    scope.addHook('onRoute', (options) => { options.bodyLimit = Math.max(300 * 1024 * 1024, deps.config.limits.maxUploadBytes); });
    // Authenticate before parsing uploads or making an upstream connection, including WS upgrades.
    scope.addHook('onRequest', async (req) => {
      requireDshAccess(req, deps);
      const origin = req.headers.origin;
      if (req.headers['sec-fetch-site'] === 'cross-site' || (origin !== undefined && !deps.config.allowedOrigins.has(origin))) {
        throw new ApiError(403, 'forbidden_origin');
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin === undefined) throw new ApiError(403, 'forbidden_origin');
      const url = new URL(req.url, 'http://dsh.invalid');
      if ([DSH_PREFIX, DSH_PREFIX + '/', DSH_PREFIX + '/index.html'].includes(url.pathname) && url.searchParams.has('token')) {
        throw new ApiError(400, 'dsh_token_not_accepted');
      }
    });

    await scope.register(httpProxy, {
      upstream: upstream.origin,
      prefix: DSH_PREFIX,
      websocket: true,
      internalRewriteLocationHeader: false,
      preHandler: async (req, reply) => {
        if (req.url.split('?', 1)[0] === DSH_PREFIX) return reply.redirect(DSH_PREFIX + '/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''), 308);
        await gateway.prepare(req.method !== 'GET' || req.headers.upgrade?.toLowerCase() === 'websocket' || req.url === DSH_PREFIX + '/');
        const loginId = req.auth.login!.id;
        const keyId = req.auth.key!.id;
        const ip = clientIp(req);
        const socket = req.raw.socket;
        const check = () => {
          const login = deps.logins.get(loginId);
          const key = deps.keys.get(keyId);
          if (!login || !deps.logins.isLive(login) || !key || deps.keys.consoleProblem(key, ip) !== null ||
              key.consoleAccess !== 'full' || key.maxSandbox !== 'danger-full-access' || !key.allowNetwork || key.approvals === 'deny') socket.destroy();
        };
        active.set(req, check);
        const cleanup = () => {
          active.delete(req);
          socket.off('close', cleanup);
          reply.raw.off('close', cleanup);
        };
        socket.once('close', cleanup);
        if (req.headers.upgrade?.toLowerCase() !== 'websocket') reply.raw.once('close', cleanup);
      },
      replyOptions: {
        rewriteRequestHeaders,
        rewriteHeaders(headers) {
          const output = { ...headers };
          const rawCookies = output['set-cookie'];
          if (rawCookies) {
            const cookies = gateway.responseCookies(Array.isArray(rawCookies) ? rawCookies : [String(rawCookies)], deps.config.secureCookies);
            if (cookies.length) output['set-cookie'] = cookies;
            else delete output['set-cookie'];
          }
          if (output.location) {
            const location = new URL(String(output.location), upstream);
            if (location.origin === upstream.origin) output.location = DSH_PREFIX + location.pathname + location.search + location.hash;
          }
          if (output['service-worker-allowed']) output['service-worker-allowed'] = DSH_PREFIX + '/';
          output['cache-control'] = 'private, no-store';
          output['x-accel-buffering'] = 'no';
          return output;
        },
      },
      wsClientOptions: {
        // The proxy's WebSocket header callback receives the same authenticated Fastify request.
        rewriteRequestHeaders: (_headers: IncomingHttpHeaders, req: FastifyRequest) => rewriteRequestHeaders(req, {}),
        handshakeTimeout: 8000,
      } as NonNullable<Parameters<typeof httpProxy>[1]['wsClientOptions']>,
    });
  });

  const recheck = () => { for (const check of active.values()) check(); };
  const timer = setInterval(recheck, 5000);
  timer.unref();
  deps.logins.changes.on('changed', recheck);
  // Close proxied streams/upgrades before HTTP shutdown waits for their sockets.
  app.addHook('preClose', async () => {
    clearInterval(timer);
    deps.logins.changes.off('changed', recheck);
    for (const req of active.keys()) req.raw.socket.destroy();
    active.clear();
    await gateway.close();
  });
}
