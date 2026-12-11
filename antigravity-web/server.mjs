import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, realpath, stat } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { AcpClient, RpcError } from './acp.mjs';
import { GoogleLogin } from './login.mjs';
import { HttpError, SessionManager, workspaceChildren, publicRpcError } from './sessions.mjs';
import { SessionMetadata } from './session-metadata.mjs';
import { defaultSecurityPreset, isSecurityPreset, securityPresetArgs } from './security-presets.mjs';
import { AgyCollectionStore } from './collections.mjs';
import { listSubagents, readSubagentDetail } from './subagents.mjs';
import { getAgyAdminConfig, listAgySkills, mutateAgyMcp, mutateAgyPlugin } from './config-admin.mjs';
import { AgyAccountUsageService, readAgyAccountIdentity } from './account-usage.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']]
]);
const publicDirectory = fileURLToPath(new URL('./public/', import.meta.url));
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'; worker-src 'none'";

function authorized(req, secret) {
  const supplied = req.headers['x-codexweb-agy-gateway'];
  if (typeof supplied !== 'string') return false;
  const actual = Buffer.from(supplied);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}
function json(res, status, body) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json'))
    throw new HttpError(415, 'Expected JSON body');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10 * 1024 * 1024) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw new HttpError(400, 'Invalid JSON body'); }
}
function sessionRoute(pathname) {
  const match = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/(?:(open|stream|prompt|config|cancel|permission|metadata|queue|delete|handoff|goal|fork|edit-rerun|side-chats|subagents)|image\/([a-f0-9-]{36})|subagents\/([^/]+)|tool\/([^/]+)))?$/);
  if (!match) return null;
  try {
    return {
      id: decodeURIComponent(match[1]),
      action: match[2] || (match[3] ? 'image' : match[4] ? 'subagent-detail' : match[5] ? 'tool' : 'view'),
      imageId: match[3],
      subagentId: match[4] ? decodeURIComponent(match[4]) : undefined,
      toolId: match[5] ? decodeURIComponent(match[5]) : undefined,
    };
  } catch { throw new HttpError(400, 'Invalid session id'); }
}

export async function makeServer({ bin, root, gatewayFile, expectedOrigin, acpArgs, loginHelper, python }) {
  root = await realpath(root);
  if (!(await stat(root)).isDirectory()) throw new Error('Invalid workspace root');
  const secret = Buffer.from((await readFile(gatewayFile, 'utf8')).trim());
  if (secret.length < 32) throw new Error('Gateway secret must be at least 32 bytes');
  const expectedOrigins = new Set(
    String(expectedOrigin || '')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean)
      .map(item => new URL(item).origin),
  );
  if (!expectedOrigins.size) throw new Error('Expected origin is required');
  const security = new SessionMetadata(path.join(path.dirname(gatewayFile), 'security-web.json'));
  const savedPreset = (await security.all()).get('global')?.preset;
  let securityPreset = isSecurityPreset(savedPreset) ? savedPreset : defaultSecurityPreset;
  const acp = new AcpClient({ bin, args: securityPresetArgs(securityPreset, acpArgs), root });
  const metadata = new SessionMetadata(path.join(path.dirname(gatewayFile), 'sessions-web.json'));
  const collections = new AgyCollectionStore(new SessionMetadata(path.join(path.dirname(gatewayFile), 'collections-web.json')));
  const sessions = new SessionManager({ acp, root, metadata, collections });
  const accountUsage = new AgyAccountUsageService({
    bin,
    root,
    getVersion: () => acp.initialized?.agentInfo?.version || null,
    getSecurityPreset: () => securityPreset,
  });
  const login = new GoogleLogin({ bin, root, helperPath: loginHelper, python, onSuccess: () => { accountUsage.invalidate(); acp.stop(); } });

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // The proxy sets this header after authenticating the CodexWeb administrator.
    if (!authorized(req, secret)) return json(res, 401, { error: 'Gateway authorization required' });
    // Every state-changing request must come from a configured HTTPS site origin.
    if (!['GET', 'HEAD'].includes(req.method) && !expectedOrigins.has(req.headers.origin))
      return json(res, 403, { error: 'Invalid request origin' });

    try {
      const url = new URL(req.url, 'http://localhost');
      const route = sessionRoute(url.pathname);
      if (req.method === 'GET') {
        if (assets.has(url.pathname)) {
          const [name, type] = assets.get(url.pathname);
          const contents = await readFile(path.join(publicDirectory, name));
          res.writeHead(200, { 'Content-Type': type });
          return res.end(contents);
        }
        if (url.pathname === '/api/health') return json(res, 200, { ok: true });
        if (url.pathname === '/api/status') {
          const pending = login.snapshot();
          if (['starting', 'awaiting_code', 'verifying'].includes(pending.state)) {
            return json(res, 200, { authenticated: false, version: acp.initialized?.agentInfo?.version || null, login: pending });
          }
          const [status, identity] = await Promise.all([sessions.status(), readAgyAccountIdentity()]);
          return json(res, 200, { ...status, account: status.authenticated ? identity : null, login: pending });
        }
        if (url.pathname === '/api/account') {
          const force = url.searchParams.get('refresh') === '1';
          return json(res, 200, await accountUsage.get({ force }));
        }
        if (url.pathname === '/api/login') return json(res, 200, login.snapshot());
        if (url.pathname === '/api/security-preset') return json(res, 200, { preset: securityPreset });
        if (url.pathname === '/api/workspaces')
          return json(res, 200, await workspaceChildren(root, url.searchParams.get('path') || '.'));
        if (url.pathname === '/api/collections')
          return json(res, 200, { collections: await collections.list() });
        if (url.pathname === '/api/skills')
          return json(res, 200, await listAgySkills({ root, cwd: url.searchParams.get('cwd') || root }));
        if (url.pathname === '/api/admin/config')
          return json(res, 200, await getAgyAdminConfig());
        if (url.pathname === '/api/sessions') {
          if (['starting', 'awaiting_code', 'verifying'].includes(login.state))
            throw new HttpError(409, 'Complete Google sign-in first');
          const force = url.searchParams.get('refresh') === '1';
          return json(res, 200, { sessions: await sessions.list({ force }) });
        }
        if (route?.action === 'side-chats')
          return json(res, 200, { sessions: await sessions.listSideChats(route.id) });
        if (route?.action === 'subagents')
          return json(res, 200, await listSubagents(route.id, sessions.states.get(route.id) || null));
        if (route?.action === 'subagent-detail') {
          const detail = await readSubagentDetail(route.id, route.subagentId, sessions.states.get(route.id) || null);
          if (!detail) throw new HttpError(404, 'Subagent not found');
          return json(res, 200, detail);
        }
        if (route?.action === 'view') return json(res, 200, sessions.snapshot(sessions.get(route.id), { slim: url.searchParams.get('slim') === '1' }));
        if (route?.action === 'tool') return json(res, 200, sessions.getTool(sessions.get(route.id), route.toolId));
        if (route?.action === 'handoff') return json(res, 200, { messages: sessions.get(route.id).handoff?.messages ?? [] });
        if (route?.action === 'stream') {
          const sinceParam = url.searchParams.get('since');
          const since = sinceParam !== null && /^\d+$/.test(sinceParam) ? Number(sinceParam) : null;
          const slim = url.searchParams.get('slim') === '1';
          return sessions.subscribe(sessions.get(route.id), res, since, { slim });
        }
        if (route?.action === 'image') {
          const image = sessions.get(route.id).images.get(route.imageId);
          if (!image) throw new HttpError(404, 'Image unavailable');
          res.writeHead(200, { 'Content-Type': image.mimeType, 'Content-Length': image.bytes.length });
          return res.end(image.bytes);
        }
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (url.pathname === '/api/login/start') {
          accountUsage.invalidate();
          sessions.reset();
          return json(res, 200, login.start());
        }
        if (url.pathname === '/api/login/code') {
          try { return json(res, 200, login.submit(body.code)); }
          catch { throw new HttpError(400, 'Invalid code or no active authorization'); }
        }
        if (url.pathname === '/api/login/cancel') return json(res, 200, login.cancel());
        if (['starting', 'awaiting_code', 'verifying'].includes(login.state))
          throw new HttpError(409, 'Complete Google sign-in first');
        if (url.pathname === '/api/security-preset') {
          if (!isSecurityPreset(body.preset)) throw new HttpError(400, 'Invalid Antigravity security preset');
          if (body.preset !== securityPreset) {
            await sessions.changeSecurityPreset(async () => {
              await security.update('global', { preset: body.preset });
              securityPreset = body.preset;
              acp.args = securityPresetArgs(securityPreset, acpArgs);
              acp.stop();
            });
          }
          return json(res, 200, { preset: securityPreset });
        }
        if (url.pathname === '/api/sessions') return json(res, 201, await sessions.create(body.cwd, body.title, body.handoff));
        if (url.pathname === '/api/sessions/batch-metadata') return json(res, 200, await sessions.batchMetadata(body));
        if (url.pathname === '/api/collections') return json(res, 200, await collections.mutate(body));
        if (url.pathname === '/api/admin/mcp') return json(res, 200, await mutateAgyMcp(body));
        if (url.pathname === '/api/admin/plugins') return json(res, 200, await mutateAgyPlugin(body));
        if (route?.action === 'open') {
          const since = Number.isInteger(body.since) && body.since >= 0 ? body.since : null;
          const slim = body.slim === true;
          return json(res, 200, await sessions.open(route.id, since, { slim }));
        }
        if (route?.action === 'delete') return json(res, 200, await sessions.remove(route.id));
        if (route?.action === 'config') return json(res, 200, await sessions.setConfig(sessions.get(route.id), body.configId, body.value));
        if (route?.action === 'prompt') return json(res, 202, sessions.prompt(sessions.get(route.id), body.prompt, body.images, body.enqueue, body.steer));
        if (route?.action === 'cancel') return json(res, 200, sessions.cancel(sessions.get(route.id)));
        if (route?.action === 'permission') return json(res, 200, sessions.permission(sessions.get(route.id), body.requestId, body.optionId));
        if (route?.action === 'metadata') return json(res, 200, await sessions.setMetadata(route.id, body));
        if (route?.action === 'goal') return json(res, 200, await sessions.setGoalDraft(sessions.get(route.id), body));
        if (route?.action === 'fork') return json(res, 201, await sessions.fork(route.id));
        if (route?.action === 'edit-rerun') return json(res, 201, await sessions.editRerun(sessions.get(route.id), body), req);
        if (route?.action === 'side-chats') return json(res, 201, await sessions.createSideChat(route.id, body));
        if (route?.action === 'queue') return json(res, 200, sessions.updateQueue(sessions.get(route.id), body));
      }
      return json(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof HttpError) return json(res, err.status, { error: err.code ? { code: err.code } : err.message });
      if (err instanceof RpcError) {
        if (err.code === -32000) return json(res, 409, { error: 'Google authentication required', authRequired: true });
        return json(res, 502, { error: publicRpcError(err) });
      }
      return json(res, 500, { error: 'Antigravity Web service request failed' });
    }
  });
  server.on('close', () => { login.cancel(); acp.stop(); });
  server.shutdown = async () => {
    await sessions.pauseActiveGoals().catch(() => {});
    for (const state of sessions.states.values()) for (const stream of state.streams) stream.end();
    login.cancel();
    acp.stop();
    server.close();
  };
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const server = await makeServer({
    bin: process.env.AGY_BIN || 'agy',
    root: process.env.AGY_WORKSPACE_ROOT,
    gatewayFile: process.env.AGY_GATEWAY_TOKEN_FILE,
    expectedOrigin: process.env.AGY_EXPECTED_ORIGIN
  });
  const port = Number(process.env.AGY_PORT || 3999);
  server.listen(port, '127.0.0.1', () => console.log(`Antigravity Web service listening on loopback port ${port}`));
  process.once('SIGTERM', () => server.shutdown());
  process.once('SIGINT', () => server.shutdown());
}
