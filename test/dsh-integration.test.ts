import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, expect, it } from 'vitest';
import { loadConfig } from '../server/config.js';
import { DshGateway } from '../server/services/dsh.js';
import { Client, HOST, ORIGIN, issueConsoleKey, makeHarness, multipart, type Harness } from './helpers.js';

let h: Harness | undefined;
let fixture: Awaited<ReturnType<typeof fakeDsh>> | undefined;
let root: string | undefined;
const clients = new Set<WebSocket>();
afterEach(async () => {
  for (const socket of clients) socket.terminate();
  clients.clear();
  for (const socket of fixture?.wss.clients ?? []) socket.terminate();
  await h?.close(); h = undefined;
  await fixture?.close(); fixture = undefined;
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});

async function fakeDsh() {
  let token = 'launch-token-one-0123456789';
  let cookie = 'dsh-auth-test=native-cookie-one';
  let exchanges = 0;
  const requests: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer(async (req, res) => {
    requests.push({ url: req.url!, headers: req.headers });
    const url = new URL(req.url!, 'http://fixture');
    if (url.pathname === '/' && url.searchParams.get('token') === token) {
      exchanges++;
      res.writeHead(303, { 'set-cookie': cookie + '; Path=/; HttpOnly; SameSite=Strict', location: './' });
      return res.end();
    }
    if (!req.headers.cookie?.split(';').some((value) => value.trim() === cookie)) { res.writeHead(401); return res.end('Unauthorized'); }
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<html><head><base href="./"></head><body>DSH native fixture</body></html>');
    }
    if (url.pathname === '/redirect') { res.writeHead(302, { location: '/api/result' }); return res.end(); }
    if (url.pathname === '/aux-cookie') { res.writeHead(200, { 'set-cookie': ['plugin-state=abc; Path=/; HttpOnly', 'ccsess=malicious; Path=/'] }); return res.end('ok'); }
    if (url.pathname === '/api/long-events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: open\n\n'); return;
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      return setTimeout(() => res.end('data: second\n\n'), 50);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const data = Buffer.concat(chunks);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ path: req.url, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), type: req.headers['content-type'], cookie: req.headers.cookie, authorization: req.headers.authorization ?? null, origin: req.headers.origin, host: req.headers.host }));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    requests.push({ url: req.url!, headers: req.headers });
    if (!req.headers.cookie?.split(';').some((value) => value.trim() === cookie)) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => { ws.on('message', (data, binary) => ws.send(data, { binary })); });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url, requests, wss, get token() { return token; }, get exchanges() { return exchanges; },
    rotate() { token = 'launch-token-two-0123456789'; cookie = 'dsh-auth-test=native-cookie-two'; },
    close: () => new Promise<void>((resolve) => { wss.close(); server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

async function setup(overrides: Record<string, string> = {}) {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-proxy-'));
  fixture = await fakeDsh();
  const entry = path.join(root, 'entry.url');
  await fs.writeFile(entry, fixture.url + '/?token=' + fixture.token);
  h = await makeHarness({ env: { CC_DSH_URL: fixture.url, CC_DSH_HOME: path.join(root, 'home'), CC_DSH_TOKEN_FILE: entry,
    CC_DSH_LOG_FILE: path.join(root, 'web.log'), CC_DSH_BIN: path.join(root, 'missing-dsh'), ...overrides } });
  const client = new Client(h.app);
  const key = issueConsoleKey(h);
  await client.post('/api/auth/key', { key: key.secret });
  return { client, key, cookie: () => [...client.cookies].map(([name, value]) => `${name}=${value}`).join('; ') };
}

it('requires a live full-console sign-in before any native page, asset or upgrade', async () => {
  const { cookie } = await setup();
  const unsigned = new Client(h!.app);
  for (const url of ['/api/integrations/dsh/status', '/integrations/dsh/', '/integrations/dsh/plugins/client.js']) {
    expect((await unsigned.get(url)).statusCode).toBe(401);
  }
  await h!.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (h!.app.server.address() as { port: number }).port;
  for (const scenario of [{ cookie: '', origin: ORIGIN, status: 401 }, { cookie: cookie(), origin: 'https://attacker.example', status: 403 }]) {
    const status = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/integrations/dsh/api/remote.mux`, { headers: { host: HOST, cookie: scenario.cookie, origin: scenario.origin } });
      clients.add(socket);
      socket.on('error', () => undefined);
      socket.on('open', () => reject(new Error('Unexpected unauthenticated WS connection')));
      socket.on('unexpected-response', (_req, response) => { response.resume(); resolve(response.statusCode!); socket.terminate(); });
    });
    expect(status).toBe(scenario.status);
  }
  expect(fixture!.requests).toHaveLength(0);
});

it.each([{ consoleAccess: 'folder' as const }, { maxSandbox: 'read-only' as const }, { allowNetwork: false }, { approvals: 'deny' as const }])('does not use DSH to bypass restricted keys (%j)', async (restriction) => {
  await setup();
  const client = new Client(h!.app);
  await client.post('/api/auth/key', { key: issueConsoleKey(h!, 'restricted', restriction).secret });
  expect((await client.get('/api/integrations/dsh/status')).statusCode).toBe(403);
  expect((await client.get('/integrations/dsh/')).statusCode).toBe(403);
  expect(fixture!.requests).toHaveLength(0);
});

it('exchanges the entry on the server and preserves native pages, queries and same-origin framing', async () => {
  const { client } = await setup();
  expect((await client.get('/api/integrations/dsh/status')).json()).toEqual({ state: 'ready', frameUrl: '/integrations/dsh/' });
  const page = await client.get('/integrations/dsh/');
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain('DSH native fixture');
  expect(page.headers['set-cookie']).toBeUndefined();
  expect(page.body).not.toContain(fixture!.token);
  expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(page.headers['content-security-policy']).toContain("frame-ancestors 'self'");
  expect((await client.get('/api/auth/state')).headers['x-frame-options']).toBe('DENY');
  expect((await client.get('/api/auth/state')).headers['content-security-policy']).not.toContain('unsafe-inline');
  const resource = await client.get('/integrations/dsh/plugins/??one/client.js,two/client.js&rev=abc');
  expect(resource.json().path).toBe('/plugins/??one/client.js,two/client.js&rev=abc');
  expect((await client.get('/integrations/dsh/api/plugin-download?token=opaque-plugin-value')).json().path).toBe('/api/plugin-download?token=opaque-plugin-value');
  const redirect = await client.get('/integrations/dsh/redirect');
  expect(redirect.headers.location).toBe('/integrations/dsh/api/result');
  expect((await client.get('/integrations/dsh')).headers.location).toBe('/integrations/dsh/');
  expect(fixture!.exchanges).toBe(1);
});

it('streams binary and multipart uploads beyond the console JSON limit without its CSRF header or cookie leakage', async () => {
  const { client, cookie } = await setup();
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 0x9a);
  for (const upload of [{ raw: Buffer.from(JSON.stringify({ rpcId: 'fixture-rpc', payload: { text: '中文 JSON 消息' } })), contentType: 'application/json' },
    { raw: bytes, contentType: 'application/octet-stream' }, { ...multipart([{ name: 'image.png', content: bytes, type: 'image/png' }]) }]) {
    const result = await h!.app.inject({ method: 'POST', url: '/integrations/dsh/api/upload?file=%E6%B5%8B%E8%AF%95.png',
      headers: { host: HOST, origin: ORIGIN, cookie: cookie() + '; unrelated-secret=do-not-forward', authorization: 'Bearer do-not-forward', 'content-type': upload.contentType }, payload: upload.raw });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ bytes: upload.raw.length, sha256: createHash('sha256').update(upload.raw).digest('hex'), type: upload.contentType, authorization: null, origin: fixture!.url });
    expect(result.json().cookie).not.toContain('ccsess');
    expect(result.json().cookie).not.toContain('unrelated-secret');
  }
  expect((await client.get('/integrations/dsh/api/%E4%B8%AD%E6%96%87')).json().path).toContain('%E4%B8%AD%E6%96%87');
});

it('rejects cross-site, credential-query and traversal requests before reaching DSH', async () => {
  const { client, cookie } = await setup();
  const before = fixture!.requests.length;
  expect((await client.get('/integrations/dsh/', { origin: 'https://attacker.example' })).statusCode).toBe(403);
  expect((await client.get('/integrations/dsh/', { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
  expect((await client.get('/integrations/dsh/?token=client-provided')).statusCode).toBe(400);
  expect((await h!.app.inject({ method: 'POST', url: '/integrations/dsh/api/echo', headers: { host: HOST, cookie: cookie() } })).statusCode).toBe(403);
  expect(fixture!.requests).toHaveLength(before);
  expect([400, 404]).toContain((await client.get('/integrations/dsh/%2e%2e/api/auth/state')).statusCode);
  expect(fixture!.requests.some((request) => request.url === '/api/auth/state')).toBe(false);
});

it('refreshes a revoked native cookie from a newer startup log, including after a process-local cache reload', async () => {
  const { client } = await setup();
  expect((await client.get('/api/integrations/dsh/status')).json().state).toBe('ready');
  fixture!.rotate();
  await fs.writeFile(h!.runtime.config.dsh.logFile!, `other output\ndsh web: ${fixture!.url}/?token=${fixture!.token}\n`);
  expect((await client.get('/api/integrations/dsh/status')).json().state).toBe('ready');
  expect((await client.get('/integrations/dsh/api/echo')).statusCode).toBe(200);
  expect(fixture!.exchanges).toBe(2);
  await fs.writeFile(h!.runtime.config.dsh.tokenFile, '');
  await fs.writeFile(h!.runtime.config.dsh.logFile!, '');
  expect((await new DshGateway(h!.runtime.config.dsh).status()).state).toBe('ready');
  expect((await fs.stat(h!.runtime.config.dsh.cookieFile)).mode & 0o777).toBe(0o600);
});

it('keeps auxiliary plugin cookies scoped to the DSH mount and rejects console-cookie overwrite', async () => {
  const { client } = await setup();
  const result = await client.get('/integrations/dsh/aux-cookie');
  expect(result.headers['set-cookie']).toEqual(['plugin-state=abc; HttpOnly; Path=/integrations/dsh/']);
  expect((await client.get('/integrations/dsh/api/echo')).json().cookie).toContain('plugin-state=abc');
});

it('passes streaming responses through without changing their content', async () => {
  const { client } = await setup();
  const response = await client.get('/integrations/dsh/api/events');
  expect(response.headers['content-type']).toContain('text/event-stream');
  expect(response.headers['x-accel-buffering']).toBe('no');
  expect(response.body).toBe('data: first\n\ndata: second\n\n');
});

it('proxies native WebSocket messages in both directions and closes access on sign-out', async () => {
  const { cookie } = await setup();
  await h!.app.listen({ port: 0, host: '127.0.0.1' });
  const address = h!.app.server.address() as { port: number };
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/integrations/dsh/api/remote.mux`, { headers: { host: HOST, origin: ORIGIN, cookie: cookie() } });
  clients.add(socket);
  await once(socket, 'open');
  const reply = once(socket, 'message');
  socket.send(Buffer.from([0, 1, 0xff, 2]));
  expect(Buffer.from((await reply)[0])).toEqual(Buffer.from([0, 1, 0xff, 2]));
  const forwarded = fixture!.requests.find((request) => request.url === '/api/remote.mux')!;
  expect(forwarded.headers.origin).toBe(fixture!.url);
  expect(forwarded.headers.cookie).not.toContain('ccsess');
  const closed = once(socket, 'close');
  const login = h!.runtime.logins.validate(cookie().split('=').slice(1).join('='))!;
  h!.runtime.logins.revoke(login.id);
  await closed;
});

it('reports missing installation, stopped listener and unavailable bootstrap distinctly', async () => {
  const { client } = await setup();
  await fs.writeFile(h!.runtime.config.dsh.tokenFile, '');
  expect((await client.get('/api/integrations/dsh/status')).json().state).toBe('auth_required');
  await fixture!.close(); fixture = undefined;
  expect((await client.get('/api/integrations/dsh/status')).json().state).toBe('not_installed');
  await fs.writeFile(h!.runtime.config.dsh.executable!, 'test installation marker');
  expect((await client.get('/api/integrations/dsh/status')).json().state).toBe('not_running');
});

it.each(['http://example.com:3080', 'http://127.0.0.1:3080/path', 'http://user:secret@127.0.0.1:3080', 'file:///tmp/dsh'])('refuses an unsafe upstream origin: %s', (url) => {
  expect(() => loadConfig({ CC_DSH_URL: url })).toThrow();
});

it('closes native DSH streams and WebSockets before HTTP shutdown can wait on them', async () => {
  const { client, cookie } = await setup();
  expect((await client.get('/integrations/dsh/')).statusCode).toBe(200);
  await h!.app.listen({ host:'127.0.0.1',port:0 });
  const port=(h!.app.server.address() as {port:number}).port;
  const ws=new WebSocket(`ws://127.0.0.1:${port}/integrations/dsh/socket`,{headers:{host:HOST,origin:ORIGIN,cookie:cookie()}});
  clients.add(ws); await once(ws,'open');
  const res=await new Promise<http.IncomingMessage>((resolve,reject)=>{
    const req=http.get({host:'127.0.0.1',port,path:'/integrations/dsh/api/long-events',headers:{host:HOST,cookie:cookie()}},resolve);req.on('error',reject);
  });
  expect(res.headers['content-type']).toContain('text/event-stream');res.resume();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([h!.app.close(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('DSH connections blocked shutdown')),1800);})]);
  } finally {clearTimeout(timer);res.destroy();ws.terminate();}
});
