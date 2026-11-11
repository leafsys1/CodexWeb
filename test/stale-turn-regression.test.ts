import { afterEach, expect, it, vi } from 'vitest';
import { RpcError } from '../server/codex/rpc.js';
import { Client, issueConsoleKey, makeHarness, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { vi.restoreAllMocks(); await h?.close(); h = undefined; });

async function setup(fakeEnv: Record<string, string> = {}) {
  h = await makeHarness({ fakeEnv });
  const client = new Client(h.app);
  await client.post('/api/auth/key', { key: issueConsoleKey(h).secret });
  const session = (await client.post('/api/sessions', { title: 'Stale turn regression' })).json().session;
  return { client, session };
}

it('does not bind a new prompt to the previous turn from a token usage notification', async () => {
  const { client, session } = await setup({ FAKE_CODEX_STALE_USAGE_ON_START: '1' });
  let done = waitForEvent(h!, session.id, 'turn_completed');
  const first = (await client.post(`/api/sessions/${session.id}/turns`, { text: 'first' })).json();
  await done;
  done = waitForEvent(h!, session.id, 'turn_completed');
  const second = (await client.post(`/api/sessions/${session.id}/turns`, { text: 'second' })).json();
  expect(second.turnId).not.toBe(first.turnId);
  const { event } = await done;
  expect(event.type === 'turn_completed' && event.end.status).toBe('completed');
  expect(h!.runtime.turns.isRunning(session.id)).toBe(false);
});

it('recovers a missing completion when Codex reports no active turn on Stop', async () => {
  const { client, session } = await setup();
  const bridge = h!.runtime.bridge;
  // Drop just the completion notification, leaving Codex idle and the console busy.
  let completed!: () => void;
  const idle = new Promise<void>((resolve) => { completed = resolve; });
  const emit = bridge.emit.bind(bridge);
  vi.spyOn(bridge, 'emit').mockImplementation(((name: string, ...args: any[]) => {
    if (name === 'notification' && args[0] === 'turn/completed') { completed(); return false; }
    return (emit as any)(name, ...args);
  }) as typeof bridge.emit);
  const request = bridge.request.bind(bridge);
  vi.spyOn(bridge, 'request').mockImplementation((async (method: string, params?: unknown, timeout?: number) => {
    if (method === 'turn/interrupt') throw new RpcError(-32600, 'no active turn to interrupt');
    return request(method, params, timeout);
  }) as typeof bridge.request);
  await client.post(`/api/sessions/${session.id}/turns`, { text: 'hello' });
  await idle;
  expect(h!.runtime.turns.isRunning(session.id)).toBe(true);
  expect((await client.post(`/api/sessions/${session.id}/interrupt`)).statusCode).toBe(200);
  expect(h!.runtime.turns.isRunning(session.id)).toBe(false);
  const history = (await client.get(`/api/sessions/${session.id}/history`)).json();
  expect(JSON.stringify(history)).toContain('agentMessage');
  expect(JSON.stringify(history)).toContain('interrupted');
});

it('keeps a turn active and reports a Codex error when Stop fails for another reason', async () => {
  const { client, session } = await setup();
  await client.post(`/api/sessions/${session.id}/turns`, { text: 'slow' });
  const bridge = h!.runtime.bridge;
  const request = bridge.request.bind(bridge);
  vi.spyOn(bridge, 'request').mockImplementation((async (method: string, params?: unknown, timeout?: number) => {
    if (method === 'turn/interrupt') throw new RpcError(-32600, 'thread not loaded');
    return request(method, params, timeout);
  }) as typeof bridge.request);
  const response = await client.post(`/api/sessions/${session.id}/interrupt`);
  expect(response.statusCode).toBe(502);
  expect(response.json().error).toMatchObject({ code: 'codex_error', detail: 'thread not loaded' });
  expect(h!.runtime.turns.isRunning(session.id)).toBe(true);
});
