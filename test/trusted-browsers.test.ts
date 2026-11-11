import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openStores } from '../server/runtime.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, type Harness } from './helpers.js';
import { totpCode } from '../server/auth/totp.js';
import { TRUST_COOKIE, TRUST_COOKIE_SECONDS, TRUST_RENEW_MS } from '../server/auth/trustedBrowsers.js';
import type { LoginSessionRow } from '../server/auth/loginSessions.js';

let h: Harness;
let manager: Client;
const SESSION = '__Host-ccsess';

beforeAll(async () => {
  // Every DB, credential and fake app-server is private to makeHarness's temporary root.
  h = await makeHarness({ env: { CC_PUBLIC_ORIGIN: 'https://127.0.0.1:8787' } });
  manager = new Client(h.app);
  await manager.post('/api/auth/key', { key: issueConsoleKey(h, 'Manager').secret });
  // Management fixture only. Actual password + TOTP authorization is exercised below.
  h.runtime.logins.markAdminVerified(login(manager).id);
});
afterAll(async () => { await h?.close(); });

function login(c: Client): LoginSessionRow {
  const row = h.runtime.logins.validate(c.cookies.get(SESSION) ?? '');
  if (!row) throw new Error('fixture has no session');
  return row;
}
async function browser(trust = true) {
  const issued = issueConsoleKey(h);
  const c = new Client(h.app);
  const res = await c.post('/api/auth/key', { key: issued.secret, trustBrowser: trust });
  expect(res.statusCode, res.body).toBe(200);
  return { c, ...issued, state: res.json(), res };
}
function copy(c: Client, onlySession = false) {
  const clone = new Client(h.app);
  for (const [k, v] of c.cookies) if (!onlySession || k === SESSION) clone.cookies.set(k, v);
  return clone;
}
async function state(c: Client) { return (await c.get('/api/auth/state')).json(); }

describe('revocable trusted browser credentials', () => {
  it('requires initial key authentication, has HTTPS-only support, and stores only an HMAC', async () => {
    const none = new Client(h.app);
    expect((await state(none)).trustedBrowserSupported).toBe(true);
    expect((await none.post('/api/auth/trusted-browser', { admin: false })).statusCode).toBe(401);
    expect((await none.post('/api/auth/key', { key: 'forged', trustBrowser: true })).statusCode).toBe(401);
    expect(h.runtime.trustedBrowsers.list()).toHaveLength(0);
    const { c, state: s, res } = await browser();
    expect(s).toMatchObject({ loggedIn: true, admin: false, trustedBrowser: { admin: false } });
    const raw = c.cookies.get(TRUST_COOKIE)!;
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = h.runtime.trustedBrowsers.validate(raw)!;
    expect(row.token_hash).not.toBe(raw);
    expect(JSON.stringify(row)).not.toContain(raw);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((v) => v.startsWith(TRUST_COOKIE))!;
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain(`Max-Age=${TRUST_COOKIE_SECONDS}`); expect(cookie).not.toContain('Domain=');
  });

  it('restores after ordinary idle/max expiry and after long inactivity without UA identity', async () => {
    const { c, key } = await browser();
    const id = login(c).id;
    const trust = h.runtime.trustedBrowsers.validate(c.cookies.get(TRUST_COOKIE)!)!;
    h.runtime.db.run('UPDATE login_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', 1, 2, id);
    h.runtime.db.run('UPDATE trusted_browsers SET last_used_at = ? WHERE id = ?', 1, trust.id);
    const restored = await c.get('/api/auth/state', { 'user-agent': 'A completely different display string' });
    expect(restored.json()).toMatchObject({ loggedIn: true, admin: false, key: { id: key.id } });
    expect(login(c).id).not.toBe(id);
    c.cookies.delete(SESSION);
    expect((await state(c)).loggedIn).toBe(true);
  });

  it('renews at a reasonable interval, with no short server expiry', async () => {
    const { c, state: s } = await browser();
    expect((await c.get('/api/auth/state')).headers['set-cookie']).toBeUndefined();
    h.runtime.db.run('UPDATE trusted_browsers SET cookie_renewed_at = ? WHERE id = ?', Date.now() - TRUST_RENEW_MS - 1, s.trustedBrowser.id);
    const res = await c.get('/api/auth/state');
    expect(String(res.headers['set-cookie'])).toContain(`Max-Age=${TRUST_COOKIE_SECONDS}`);
    expect((await c.get('/api/auth/state')).headers['set-cookie']).toBeUndefined();
  });

  it('retains MFA for first admin authorization and allows explicit trust only after password + TOTP', async () => {
    const { c } = await browser();
    expect((await c.get('/api/admin/trusted-browsers')).statusCode).toBe(403);
    expect((await c.post('/api/auth/trusted-browser', { admin: true })).statusCode).toBe(403);
    expect((await c.post('/api/auth/admin', { password: 'incorrect', code: '123456', trustBrowser: true })).statusCode).toBe(401);
    const result = await c.post('/api/auth/admin', { password: h.password, code: totpCode(h.totpSecret, Date.now()), trustBrowser: true });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ admin: true, trustedBrowser: { admin: true } });
    c.cookies.delete(SESSION);
    expect((await state(c)).admin).toBe(true);
    expect(login(c).mfa_verified_at).toBeNull();
    // Restored admin authority cannot be used to mint a newly MFA-authorized credential.
    expect((await c.post('/api/auth/trusted-browser', { admin: true })).statusCode).toBe(403);
    expect((await c.get('/api/admin/trusted-browsers')).statusCode).toBe(200);
    const oldSession = copy(c, true);
    expect((await c.post('/api/auth/admin/lock')).json().admin).toBe(false);
    expect((await state(oldSession)).admin).toBe(false);
    c.cookies.delete(SESSION);
    expect(await state(c)).toMatchObject({ loggedIn: true, admin: false, trustedBrowser: { admin: false } });
    expect((await c.get('/api/admin/trusted-browsers')).statusCode).toBe(403);
  });

  it('does not grant long-term admin trust implicitly on a normal MFA unlock', async () => {
    const { c } = await browser();
    const res = await c.post('/api/auth/admin', { password: h.password, code: totpCode(h.totpSecret, Date.now() + 30_000) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().trustedBrowser.admin).toBe(false);
    const restored = copy(c);
    restored.cookies.delete(SESSION);
    expect((await state(restored)).admin).toBe(false);
    expect((await c.post('/api/auth/trusted-browser', { admin: true })).json()).toMatchObject({ admin: true, trustedBrowser: { admin: true } });
    // Reissuing trust invalidates all prior descendants except the authorizing session.
    expect((await state(restored)).loggedIn).toBe(false);
  });

  it('lists sanitized records with current flag and revokes all descendants, even with ordinary cookie only', async () => {
    const { c, state: s } = await browser();
    const first = copy(c, true);
    c.cookies.delete(SESSION);
    await state(c);
    const second = copy(c, true);
    const lists = (await manager.get('/api/admin/trusted-browsers')).json();
    const row = lists.browsers.find((b: { id: string }) => b.id === s.trustedBrowser.id);
    expect(row).toMatchObject({ current: false, admin: false, valid: true, access: 'full' });
    expect(JSON.stringify(row)).not.toMatch(/token_hash|key_hash/);
    const result = await manager.req('DELETE', `/api/admin/trusted-browsers/${row.id}`);
    expect(result.statusCode).toBe(200);
    for (const client of [c, first, second]) {
      expect((await state(client)).loggedIn).toBe(false);
      expect((await client.get('/api/sessions')).statusCode).toBe(401);
    }
    expect((await manager.req('DELETE', `/api/admin/trusted-browsers/${row.id}`)).statusCode).toBe(404);
  });

  it('logout revokes trust and descendants even when the normal cookie is missing', async () => {
    const { c } = await browser();
    const stolen = copy(c);
    c.cookies.delete(SESSION);
    expect((await c.post('/api/auth/logout')).json().loggedIn).toBe(false);
    expect(c.cookies.has(TRUST_COOKIE)).toBe(false);
    expect(c.cookies.has(SESSION)).toBe(false);
    expect((await state(stolen)).loggedIn).toBe(false);
  });

  it('logout with only an ordinary derived cookie still revokes the parent trust', async () => {
    const { c } = await browser();
    const stolen = copy(c);
    c.cookies.delete(TRUST_COOKIE);
    await c.post('/api/auth/logout');
    expect((await state(stolen)).loggedIn).toBe(false);
  });

  it('ordinary session revoke cannot be bypassed with the persistent cookie', async () => {
    const { c } = await browser();
    const id = login(c).id;
    expect((await manager.post(`/api/admin/logins/${id}/revoke`)).statusCode).toBe(200);
    expect((await state(c)).loggedIn).toBe(false);
  });

  it('key rotation, revocation, expiry and console permission removal invalidate trust immediately', async () => {
    for (const action of ['rotate', 'revoke', 'expire', 'access'] as const) {
      const { c, key } = await browser();
      const onlySession = copy(c, true);
      const url = `/api/admin/api-keys/${key.id}`;
      if (action === 'rotate') await manager.post(`${url}/rotate`, { graceSec: 3600 });
      if (action === 'revoke') await manager.post(`${url}/revoke`);
      if (action === 'expire') await manager.req('PATCH', url, { body: { expiresAt: Date.now() - 1 } });
      if (action === 'access') await manager.req('PATCH', url, { body: { consoleAccess: 'folder' } });
      expect((await state(c)).loggedIn, action).toBe(false);
      expect((await state(onlySession)).loggedIn, action).toBe(false);
      c.cookies.delete(SESSION);
      expect((await state(c)).loggedIn, action).toBe(false);
    }
  });

  it('still checks IP policy and live permission caps on each request and restore', async () => {
    const { c, key } = await browser();
    await manager.req('PATCH', `/api/admin/api-keys/${key.id}`, { body: { maxSandbox: 'read-only', allowNetwork: false, approvals: 'deny' } });
    expect((await state(c)).key).toMatchObject({ maxSandbox: 'read-only', allowNetwork: false, approvals: 'deny' });
    await manager.req('PATCH', `/api/admin/api-keys/${key.id}`, { body: { ipAllowlist: ['10.0.0.0/8'] } });
    expect((await state(c)).loggedIn).toBe(false);
    c.cookies.delete(SESSION);
    expect((await state(c)).loggedIn).toBe(false);
  });

  it('cannot authenticate by forged UA, malformed token or the record id', async () => {
    const { c, state: s } = await browser();
    for (const token of [undefined, 'A'.repeat(43), s.trustedBrowser.id, c.cookies.get(TRUST_COOKIE)! + 'x']) {
      const forged = new Client(h.app);
      if (token) forged.cookies.set(TRUST_COOKIE, token);
      const result = await forged.get('/api/auth/state', { 'user-agent': 'same as trusted browser', 'x-device-fingerprint': s.trustedBrowser.id });
      expect(result.json().loggedIn).toBe(false);
    }
  });

  it('does not relax Host, Origin or CSRF validation for trust management', async () => {
    const { c } = await browser(false);
    expect((await c.get('/api/admin/trusted-browsers')).statusCode).toBe(403);
    expect((await c.req('POST', '/api/auth/trusted-browser', { body: { admin: false }, headers: { 'x-codex-console': '' } })).statusCode).toBe(403);
    expect((await c.req('POST', '/api/auth/trusted-browser', { body: { admin: false }, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await c.req('POST', '/api/auth/trusted-browser', { body: { admin: false }, headers: { host: 'evil.example' } })).statusCode).toBe(421);
    expect((await c.post('/api/auth/trusted-browser', { admin: false, userAgent: 'spoof' })).statusCode).toBe(400);
    expect((await c.post('/api/auth/trusted-browser', { admin: false })).statusCode).toBe(200);
  });

  it('persists hashed trust across independent storage openings', async () => {
    const { c } = await browser();
    const stores = openStores(h.runtime.config);
    try {
      const row = stores.trustedBrowsers.validate(c.cookies.get(TRUST_COOKIE)!)!;
      expect(row.api_key_id).toBe(login(c).api_key_id);
      expect(stores.logins.validate(c.cookies.get(SESSION)!)?.trusted_browser_id).toBe(row.id);
    } finally { stores.db.close(); }
  });

  it('ends existing event streams when browser trust is revoked', async () => {
    const { c, state: s } = await browser();
    const session = (await c.post('/api/sessions', { title: 'Trust stream test' })).json().session;
    if (!h.app.server.listening) await h.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.server.address() as AddressInfo).port;
    const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: `/api/sessions/${session.id}/events`, headers: { host: '127.0.0.1:8787', cookie } }, resolve).on('error', reject);
    });
    expect(res.statusCode).toBe(200);
    res.resume();
    let timer: ReturnType<typeof setTimeout>;
    const ended = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => { res.destroy(); reject(new Error('revoked stream remained open')); }, 2000);
      res.on('end', () => { clearTimeout(timer); resolve(); });
    });
    expect((await manager.req('DELETE', `/api/admin/trusted-browsers/${s.trustedBrowser.id}`)).statusCode).toBe(200);
    await ended;
  });

  it('does not offer persistent trust over plain HTTP', async () => {
    const plain = await makeHarness();
    try {
      const c = new Client(plain.app);
      expect((await c.get('/api/auth/state')).json().trustedBrowserSupported).toBe(false);
      const issued = issueConsoleKey(plain);
      expect((await c.post('/api/auth/key', { key: issued.secret, trustBrowser: true })).statusCode).toBe(400);
      expect(c.cookies.size).toBe(0);
      expect((await c.post('/api/auth/key', { key: issued.secret })).statusCode).toBe(200);
      expect((await c.post('/api/auth/trusted-browser', { admin: false })).statusCode).toBe(400);
      expect(plain.runtime.trustedBrowsers.list()).toHaveLength(0);
    } finally { await plain.close(); }
  });

  it('key sign-in without opt-in keeps the existing legacy behavior and replacing a key removes old trust', async () => {
    const { c } = await browser();
    const old = copy(c);
    const next = issueConsoleKey(h);
    const response = await c.post('/api/auth/key', { key: next.secret });
    expect(response.json()).toMatchObject({ loggedIn: true, admin: false, trustedBrowser: null });
    expect(c.cookies.has(TRUST_COOKIE)).toBe(false);
    expect((await state(old)).loggedIn).toBe(false);
    c.cookies.delete(SESSION);
    expect((await state(c)).loggedIn).toBe(false);
  });
});
