import fs from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import type { IncomingHttpHeaders as Http2Headers } from 'node:http2';
import httpProxy from '@fastify/http-proxy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { OrcaIntegrationStatus } from '../../../shared/api.js';
import { ApiError } from '../../lib/errors.js';
import { clientIp, type AppDeps } from '../context.js';

export const ORCA_PREFIX = '/integrations/orca';
export const ORCA_GATEWAY_HEADER = 'x-codexweb-orca-gateway';
const GATEWAY_HEADER = ORCA_GATEWAY_HEADER;

export function isOrcaProxy(req: FastifyRequest): boolean {
  const route = req.routeOptions.url ?? '';
  const pathname = req.url.split('?', 1)[0]!;
  return route === ORCA_PREFIX || route.startsWith(ORCA_PREFIX + '/') ||
    pathname === ORCA_PREFIX || pathname.startsWith(ORCA_PREFIX + '/');
}

/** Orca drives local multi-agent workspaces and terminals, accessible only to the owner. */
function requireOrcaAccess(req: FastifyRequest, deps: AppDeps): void {
  if (!deps.owner.exists()) throw new ApiError(503, 'setup_required');
  const key = req.auth.key;
  if (!req.auth.login || !key) throw new ApiError(401, 'login_required');
  if (!req.auth.admin) throw new ApiError(403, 'admin_required');
  if (key.consoleAccess !== 'full' || key.maxSandbox !== 'danger-full-access' ||
      !key.allowNetwork || key.approvals === 'deny') {
    throw new ApiError(403, 'orca_access_denied');
  }
  deps.logins.touchAdmin(req.auth.login);
}

export async function readOrcaGatewayKey(file: string): Promise<string | null> {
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

const readGatewayKey = readOrcaGatewayKey;

export async function registerOrcaRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const upstream = new URL(deps.config.orca.url);
  const active = new Map<FastifyRequest, () => void>();
  const gatewayKeys = new WeakMap<object, string>();

  app.get('/api/integrations/orca/status', async (req): Promise<OrcaIntegrationStatus> => {
    requireOrcaAccess(req, deps);
    const key = await readGatewayKey(deps.config.orca.gatewayFile);
    if (!key) return { state: 'not_configured', baseUrl: null };
    try {
      const response = await fetch(new URL('/api/health', upstream), {
        headers: { [GATEWAY_HEADER]: key },
        signal: AbortSignal.timeout(4000),
        redirect: 'error',
      });
      const body = await response.json().catch(() => null) as { ok?: boolean; appVersion?: string | null; runtimeState?: string | null } | null;
      if (response.ok && body?.ok) {
        return {
          state: 'ready',
          baseUrl: ORCA_PREFIX + '/',
          appVersion: body.appVersion ?? null,
          runtimeState: body.runtimeState ?? 'ready',
        };
      }
      return {
        state: 'not_running',
        baseUrl: null,
        appVersion: body?.appVersion ?? null,
        runtimeState: body?.runtimeState ?? 'offline',
      };
    } catch { /* Offline or unavailable upstream. */ }
    return { state: 'not_running', baseUrl: null };
  });

  const rewriteRequestHeaders = (req: object, original: IncomingHttpHeaders | Http2Headers) => {
    const headers = { ...original };
    for (const key of Object.keys(headers)) {
      if (key.startsWith('x-forwarded-') || key.startsWith('x-codex') ||
          ['authorization', 'proxy-authorization', 'cookie', 'forwarded', 'referer'].includes(key)) delete headers[key];
    }
    headers.host = upstream.host;
    headers[GATEWAY_HEADER] = gatewayKeys.get(req)!;
    return headers;
  };

  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addHook('onRoute', (options) => { options.bodyLimit = 4 * 1024 * 1024; });
    scope.addHook('onRequest', async (req) => {
      requireOrcaAccess(req, deps);
      const origin = req.headers.origin;
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          (origin !== undefined && !deps.config.allowedOrigins.has(origin))) {
        throw new ApiError(403, 'forbidden_origin');
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        if (origin === undefined) throw new ApiError(403, 'forbidden_origin');
        if (req.headers['x-codexweb-orca'] !== '1') throw new ApiError(403, 'csrf_header_missing');
      }
      const key = await readGatewayKey(deps.config.orca.gatewayFile);
      if (!key) throw new ApiError(503, 'orca_not_configured');
      gatewayKeys.set(req, key);
    });

    await scope.register(httpProxy, {
      upstream: upstream.origin,
      prefix: ORCA_PREFIX,
      internalRewriteLocationHeader: false,
      preHandler: async (req, reply) => {
        const loginId = req.auth.login!.id;
        const keyId = req.auth.key!.id;
        const ip = clientIp(req);
        const socket = req.raw.socket;
        const check = () => {
          const login = deps.logins.get(loginId);
          const key = deps.keys.get(keyId);
          if (!login || !deps.logins.isAdmin(login) || !key || deps.keys.consoleProblem(key, ip) !== null ||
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
          for (const key of Object.keys(output)) {
            if (key.startsWith('access-control-') || ['set-cookie', 'set-cookie2', GATEWAY_HEADER,
              'www-authenticate', 'proxy-authenticate', 'service-worker-allowed'].includes(key)) delete output[key];
          }
          output['cache-control'] = 'private, no-store';
          output['x-accel-buffering'] = 'no';
          return output;
        },
        onError(reply) {
          reply.status(502).send({ error: { code: 'orca_not_running' } });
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
