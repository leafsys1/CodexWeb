import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { loadConfig } from '../server/config.js';
import { Client, HOST, ORIGIN, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

const gatewaySecret = 'test-gateway-secret-000000000000000000000000000';
const prefix = '/integrations/agy';
let h: Harness | undefined;
let upstream: http.Server | undefined;
let root: string | undefined;
const requests: { url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (upstream) {
    const server = upstream;
    upstream = undefined;
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
  requests.length = 0;
});

async function setup() {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-proxy-'));
  const keyFile = path.join(root, 'gateway.key');
  await fs.writeFile(keyFile, gatewaySecret, { mode: 0o600 });
  upstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
    if (req.headers['x-codexweb-agy-gateway'] !== gatewaySecret) {
      res.writeHead(401);
      return res.end('Unauthorized');
    }
    if (req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['ccsess=attempt; Path=/'],
        'x-codexweb-agy-gateway': gatewaySecret });
      return res.end('<html>AGY test UI</html>');
    }
    if (req.url === '/redirect') {
      res.writeHead(303, { location: '/api/result' });
      return res.end();
    }
    if (req.url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      return setTimeout(() => res.end('data: second\n\n'), 25);
    }
    if (req.url === '/api/long-events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.write('data: open\n\n');
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>(resolve => upstream!.listen(0, '127.0.0.1', resolve));
  const upstreamUrl = 'http://127.0.0.1:' + (upstream.address() as { port: number }).port;
  h = await makeHarness({ env: { CC_AGY_URL: upstreamUrl, CC_AGY_GATEWAY_FILE: keyFile } });
  return { keyFile, client: await signIn(h) };
}

it('allows full-console keys without admin unlock, blocks restricted keys and keeps /api/admin admin-only', async () => {
  await setup();
  const unsigned = new Client(h!.app);
  for (const url of ['/api/integrations/agy/status', prefix + '/', prefix + '/assets/main.js']) {
    expect((await unsigned.get(url)).statusCode).toBe(401);
  }
  for (const restriction of [{ consoleAccess: 'folder' as const }, { maxSandbox: 'read-only' as const }, { allowNetwork: false }, { approvals: 'deny' as const }]) {
    const client = await signIn(h!, new Client(h!.app), { key: issueConsoleKey(h!, 'restricted', restriction).secret });
    expect((await client.get('/api/integrations/agy/status')).json().error.code).toBe('agy_access_denied');
    expect((await client.get(prefix + '/')).statusCode).toBe(403);
  }
  const nonAdmin = await signIn(h!, new Client(h!.app), { admin: false });
  expect((await nonAdmin.get(prefix + '/api/admin/config')).json().error.code).toBe('admin_required');
  expect(requests).toHaveLength(0);
  expect((await nonAdmin.get('/api/integrations/agy/status')).json()).toEqual({ state: 'ready', frameUrl: prefix + '/' });
  expect((await nonAdmin.get(prefix + '/')).statusCode).toBe(200);
});

it('checks local health, keeps the gateway secret server-side, and applies framing only to AGY', async () => {
  const { client } = await setup();
  expect((await client.get('/api/integrations/agy/status')).json()).toEqual({ state: 'ready', frameUrl: prefix + '/' });
  expect(requests[0]!.url).toBe('/api/health');
  expect(requests[0]!.headers['x-codexweb-agy-gateway']).toBe(gatewaySecret);
  const page = await client.get(prefix + '/', { authorization: 'Bearer do-not-forward', 'x-codexweb-agy-gateway': 'client-spoofed' });
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain('AGY test UI');
  expect(page.headers['set-cookie']).toBeUndefined();
  expect(page.headers['x-codexweb-agy-gateway']).toBeUndefined();
  expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(page.headers['content-security-policy']).toContain("frame-ancestors 'self'");
  expect(page.headers['content-security-policy']).not.toContain('unsafe-inline');
  const forwarded = requests.at(-1)!.headers;
  expect(forwarded.cookie).toBeUndefined();
  expect(forwarded.authorization).toBeUndefined();
  expect(forwarded['x-codexweb-agy-gateway']).toBe(gatewaySecret);
  expect(forwarded['x-codex-console']).toBeUndefined();
  expect((await client.get(prefix + '/redirect')).headers.location).toBe(prefix + '/api/result');
  expect((await client.get(prefix)).headers.location).toBe(prefix + '/');
  expect((await client.get('/api/auth/state')).headers['x-frame-options']).toBe('DENY');
});

it('rejects foreign origins and missing AGY CSRF header; forwards validated JSON and SSE', async () => {
  const { client } = await setup();
  expect((await client.get(prefix + '/', { origin: 'https://foreign.example' })).statusCode).toBe(403);
  expect((await client.get(prefix + '/', { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
  expect((await client.post(prefix + '/api/message', { prompt: 'fixture' })).json().error.code).toBe('csrf_header_missing');
  expect(requests).toHaveLength(0);
  const result = await client.req('POST', prefix + '/api/message', { headers: { 'x-codexweb-agy': '1' }, body: { prompt: 'fixture' } });
  expect(result.statusCode).toBe(200);
  expect(requests[0]).toMatchObject({ url: '/api/message', body: '{"prompt":"fixture"}' });
  expect(requests[0]!.headers.origin).toBe(ORIGIN);
  expect(requests[0]!.headers['x-codexweb-agy']).toBeUndefined();
  const events = await client.get(prefix + '/api/events');
  expect(events.headers['content-type']).toContain('text/event-stream');
  expect(events.headers['x-accel-buffering']).toBe('no');
  expect(events.body).toBe('data: first\n\ndata: second\n\n');
});

it('closes an active proxied stream when the CodexWeb sign-in is revoked', async () => {
  const { client } = await setup();
  await h!.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (h!.app.server.address() as { port: number }).port;
  const cookie = [...client.cookies].map(([name, val]) => name + '=' + val).join('; ');
  const incoming = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: prefix + '/api/long-events', headers: { host: HOST, cookie } }, resolve);
    req.on('error', reject);
  });
  expect(incoming.statusCode).toBe(200);
  incoming.resume();
  const closed = new Promise<void>(resolve => incoming.once('close', resolve));
  incoming.on('error', () => undefined); // Sign-out ends an unfinished HTTP response.
  const login = h!.runtime.logins.validate(client.cookies.get('ccsess')!)!;
  h!.runtime.logins.revoke(login.id);
  await closed;
  expect((await client.get(prefix + '/')).statusCode).toBe(401);
});

it('reports unavailable or insecurely stored credentials and rejects non-loopback upstream configuration', async () => {
  const { client, keyFile } = await setup();
  await fs.chmod(keyFile, 0o644);
  expect((await client.get('/api/integrations/agy/status')).json()).toEqual({ state: 'not_configured', frameUrl: null });
  expect((await client.get(prefix + '/')).statusCode).toBe(503);
  expect(requests).toHaveLength(0);
  for (const url of ['https://127.0.0.1:3999', 'http://foreign.example:3999', 'http://127.0.0.1:3999/path', 'http://user:pass@127.0.0.1:3999']) {
    expect(() => loadConfig({ CC_AGY_URL: url })).toThrow();
  }
});
