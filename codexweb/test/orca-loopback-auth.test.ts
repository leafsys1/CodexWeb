import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { HOST, ORIGIN, makeHarness, signIn, type Harness } from './helpers.js';

const gatewaySecret = 'orca-loopback-secret-0123456789abcdef0123456789abcdef';
let h: Harness | undefined;
let root: string | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});

async function setup() {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-loopback-'));
  const keyFile = path.join(root, 'gateway.key');
  await fs.writeFile(keyFile, `${gatewaySecret}\n`, { mode: 0o600 });
  h = await makeHarness({ env: { CC_ORCA_GATEWAY_FILE: keyFile } });
  await signIn(h);
  return { keyFile };
}

it('authenticates local loopback requests with valid x-codexweb-orca-gateway without cookies or extra api keys', async () => {
  await setup();
  const keysBefore = h!.runtime.keys.list().length;

  // Without gateway header, /api/sessions requires login
  const unauth = await h!.app.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: { host: HOST },
    remoteAddress: '127.0.0.1',
  });
  expect(unauth.statusCode).toBe(401);

  // With valid loopback gateway header, /api/sessions succeeds
  const ok = await h!.app.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: { host: HOST, 'x-codexweb-orca-gateway': gatewaySecret },
    remoteAddress: '127.0.0.1',
  });
  expect(ok.statusCode).toBe(200);
  expect(Array.isArray(ok.json().sessions)).toBe(true);

  // Must NOT create any extra api_keys rows
  expect(h!.runtime.keys.list().length).toBe(keysBefore);

  // Admin routes remain forbidden (internal gateway is never admin)
  const adminRes = await h!.app.inject({
    method: 'GET',
    url: '/api/admin/overview',
    headers: { host: HOST, 'x-codexweb-orca-gateway': gatewaySecret },
    remoteAddress: '127.0.0.1',
  });
  expect(adminRes.statusCode).toBe(403);

  // Reject wrong gateway key
  const badKey = await h!.app.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: { host: HOST, 'x-codexweb-orca-gateway': 'wrong-key-' + '0'.repeat(40) },
    remoteAddress: '127.0.0.1',
  });
  expect(badKey.statusCode).toBe(401);

  // Reject requests with X-Forwarded-For (prevents proxy spoofing)
  const forwarded = await h!.app.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: { host: HOST, 'x-codexweb-orca-gateway': gatewaySecret, 'x-forwarded-for': '203.0.113.5' },
    remoteAddress: '127.0.0.1',
  });
  expect(forwarded.statusCode).toBe(401);

  // Reject non-loopback peer
  const nonLoopback = await h!.app.inject({
    method: 'GET',
    url: '/api/sessions',
    headers: { host: HOST, 'x-codexweb-orca-gateway': gatewaySecret },
    remoteAddress: '10.0.0.2',
  });
  expect(nonLoopback.statusCode).toBe(401);

  // State-changing route works with X-Codex-Console + Origin
  const created = await h!.app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: {
      host: HOST,
      origin: ORIGIN,
      'x-codex-console': '1',
      'x-codexweb-orca-gateway': gatewaySecret,
    },
    remoteAddress: '127.0.0.1',
    payload: {},
  });
  expect(created.statusCode).toBe(200);
  const sid = created.json().session?.id;
  expect(sid).toBeTruthy();

  // Can read session goal & history via loopback gateway
  const goalRes = await h!.app.inject({
    method: 'GET',
    url: `/api/sessions/${sid}/goal`,
    headers: { host: HOST, 'x-codexweb-orca-gateway': gatewaySecret },
    remoteAddress: '127.0.0.1',
  });
  expect(goalRes.statusCode).toBe(200);
  expect(goalRes.json().goal).toBeNull();
});
