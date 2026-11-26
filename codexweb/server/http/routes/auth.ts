import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ADMIN_MAX_MS } from '../../auth/loginSessions.js';
import { TRUST_COOKIE, trustCookieOptions } from '../../auth/trustedBrowsers.js';
import { ApiError } from '../../lib/errors.js';
import { authState, clientIp, cookieOptions, eventCtx, sessionCookie, type AppDeps } from '../context.js';

const LOCK_WINDOW_MS = 15 * 60_000;
const ADMIN_FAILS_PER_IP = 5;
const ADMIN_FAILS_GLOBAL = 20;
// Keys carry 256 random bits, so the lock only stops noise. It is per address: a global
// lock would let anyone keep the owner out by failing on purpose. During a flood (many
// failures overall) an address is locked after its first failure instead, so a valid key
// from an address that has not failed still gets in.
const KEY_FAILS_PER_IP = 10;
const KEY_FAILS_FLOOD = 100;

const keyBody = z.object({ key: z.string().min(1).max(200), trustBrowser: z.boolean().optional() }).strict();
const adminBody = z
  .object({ password: z.string().min(1).max(1024), code: z.string().min(1).max(16).optional(), trustBrowser: z.boolean().optional() })
  .strict();

export function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { config, limiter, audit, owner, logins, keys, trustedBrowsers } = deps;

  function grantTrust(req: FastifyRequest, reply: FastifyReply, admin: boolean): void {
    if (!config.secureCookies) throw new ApiError(400, 'bad_request', 'Browser trust requires HTTPS.');
    const login = logins.get(req.auth.login!.id)!;
    if (admin && (!req.auth.admin || login.mfa_verified_at === null || Date.now() - login.mfa_verified_at > ADMIN_MAX_MS)) {
      throw new ApiError(403, 'admin_required');
    }
    // Replace, rather than accumulate, credentials for this browser. Revoke all descendants.
    const old = login.trusted_browser_id ?? trustedBrowsers.validate(req.cookies[TRUST_COOKIE] ?? '')?.id;
    const created = deps.db.tx(() => {
      const created = trustedBrowsers.create(req.auth.key!.id, admin, clientIp(req), req.headers['user-agent']);
      // Detach this authenticated session before revoking its former credential.
      trustedBrowsers.attach(login.id, created.row.id);
      if (old) trustedBrowsers.revoke(old);
      return created;
    });
    req.auth.login = logins.get(login.id)!;
    reply.setCookie(TRUST_COOKIE, created.secret, trustCookieOptions);
    audit.security('login_success', eventCtx(req), { action: 'browserTrust.granted', browser: created.row.id, admin });
  }
  const cookieName = sessionCookie(config);

  /** Throws login_locked when too many recent failures share this address (or overall, if `global` is set). */
  function assertNotLocked(scope: string, ip: string, perIp: number, global: number | null): void {
    const ipWait = limiter.retryAfter(`${scope}:ip:${ip}`, perIp, LOCK_WINDOW_MS);
    const allWait = global === null ? 0 : limiter.retryAfter(`${scope}:all`, global, LOCK_WINDOW_MS);
    const wait = Math.max(ipWait, allWait);
    if (wait > 0) throw new ApiError(429, 'login_locked', undefined, Math.ceil(wait / 1000));
  }

  function recordFailure(scope: string, ip: string): void {
    limiter.record(`${scope}:ip:${ip}`, LOCK_WINDOW_MS);
    limiter.record(`${scope}:all`, LOCK_WINDOW_MS);
  }

  app.get('/api/auth/state', { config: { auth: 'public' } }, async (req) => authState(deps, req));

  // Sign in with an API key: the only thing a browser needs.
  app.post('/api/auth/key', { config: { auth: 'public' } }, async (req, reply) => {
    if (!owner.exists()) throw new ApiError(503, 'setup_required');
    const { key: token, trustBrowser } = keyBody.parse(req.body);
    if (trustBrowser && !config.secureCookies) throw new ApiError(400, 'bad_request');
    const ip = clientIp(req);
    const flood = limiter.usage('key:all', LOCK_WINDOW_MS) >= KEY_FAILS_FLOOD;
    try {
      assertNotLocked('key', ip, flood ? 1 : KEY_FAILS_PER_IP, null);
    } catch (err) {
      audit.security('login_locked', eventCtx(req), { via: 'key', flood });
      throw err;
    }

    const result = keys.authenticate(token.trim());
    const fail = (status: number, code: 'invalid_api_key' | 'api_key_revoked' | 'api_key_expired' | 'console_not_allowed' | 'ip_not_allowed', reason: string, keyId?: string) => {
      recordFailure('key', ip);
      audit.security('login_failure', { ...eventCtx(req), apiKeyId: keyId ?? null }, { via: 'key', reason });
      return new ApiError(status, code);
    };
    if (!result.ok) {
      if (result.reason === 'revoked') throw fail(401, 'api_key_revoked', result.reason, result.key?.id);
      if (result.reason === 'expired') throw fail(401, 'api_key_expired', result.reason, result.key?.id);
      throw fail(401, 'invalid_api_key', result.reason, result.key?.id);
    }
    const key = result.key;
    // After a rotation the old secret may still work for the API during its grace period, never for the console.
    if (result.viaPrevious) throw fail(401, 'invalid_api_key', 'rotated', key.id);
    const problem = keys.consoleProblem(key, ip);
    if (problem === 'console_not_allowed') throw fail(403, problem, problem, key.id);
    if (problem === 'ip_not_allowed') throw fail(403, problem, problem, key.id);
    if (problem) throw fail(401, problem, problem, key.id);

    // A new sign-in replaces whatever this browser was signed in with before.
    const previous = req.auth.login;
    const previousTrust = trustedBrowsers.validate(req.cookies[TRUST_COOKIE] ?? '');
    if (previousTrust) trustedBrowsers.revoke(previousTrust.id);
    reply.clearCookie(TRUST_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'strict' });
    if (previous) logins.revoke(previous.id);
    limiter.reset(`key:ip:${ip}`);
    const { row, secret } = logins.create(key.id, ip, req.headers['user-agent']);
    keys.touch(key, ip);
    reply.setCookie(cookieName, secret, cookieOptions(config, Math.floor(config.sessions.maxMs / 1000)));
    req.auth = { login: row, key, admin: false };
    if (trustBrowser) grantTrust(req, reply, false);
    audit.security('login_success', eventCtx(req), { via: 'key', session: row.id, access: key.consoleAccess });
    return authState(deps, req);
  });

  app.post('/api/auth/logout', { config: { auth: 'public' } }, async (req, reply) => {
    const trust = trustedBrowsers.validate(req.cookies[TRUST_COOKIE] ?? '');
    if (trust) trustedBrowsers.revoke(trust.id);
    if (req.auth.login) {
      logins.revoke(req.auth.login.id);
      audit.security('logout', eventCtx(req));
    }
    reply.clearCookie(cookieName, { path: '/' });
    reply.clearCookie(TRUST_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'strict' });
    req.auth = { login: null, key: null, admin: false };
    return authState(deps, req);
  });

  // The admin area needs the owner password and an authenticator code on top of a key sign-in.
  app.post('/api/auth/admin', { config: { auth: 'login' } }, async (req, reply) => {
    const { password, code, trustBrowser } = adminBody.parse(req.body);
    if (trustBrowser && !config.secureCookies) throw new ApiError(400, 'bad_request');
    const ip = clientIp(req);
    try {
      assertNotLocked('admin', ip, ADMIN_FAILS_PER_IP, ADMIN_FAILS_GLOBAL);
    } catch (err) {
      audit.security('login_locked', eventCtx(req), { via: 'admin' });
      throw err;
    }
    const passwordOk = await owner.checkPassword(password);
    // Local modification: when no authenticator is enrolled, the password is the only factor.
    const codeOk = passwordOk && (!owner.hasTotp() || owner.consumeTotp((code ?? '').replace(/\s/g, '')));
    if (!passwordOk || !codeOk) {
      recordFailure('admin', ip);
      audit.security('admin_verify_failure', eventCtx(req), { reason: passwordOk ? 'totp' : 'password' });
      throw new ApiError(401, 'invalid_credentials');
    }
    limiter.reset(`admin:ip:${ip}`);
    logins.markAdminVerified(req.auth.login!.id);
    audit.security('admin_verify_success', eventCtx(req));
    req.auth.admin = true;
    if (trustBrowser) grantTrust(req, reply, true);
    return authState(deps, req);
  });

  app.post('/api/auth/trusted-browser', { config: { auth: 'login' } }, async (req, reply) => {
    const { admin } = z.object({ admin: z.boolean() }).strict().parse(req.body);
    grantTrust(req, reply, admin);
    return authState(deps, req);
  });

  app.post('/api/auth/admin/lock', { config: { auth: 'login' } }, async (req) => {
    const trustId = req.auth.login!.trusted_browser_id;
    if (trustId) {
      trustedBrowsers.dropAdmin(trustId);
      audit.security('sessions_revoked', eventCtx(req), { action: 'browserTrust.adminDropped', browser: trustId });
    }
    logins.dropAdmin(req.auth.login!.id);
    req.auth.admin = false;
    return authState(deps, req);
  });
}
