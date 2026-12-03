import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { RpcError } from '../server/codex/rpc.js';
import { Client, issueConsoleKey, makeHarness, signIn, waitForEvent, type Harness } from './helpers.js';

let harness: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

it('dispatches through Web turns, reuses a batch receipt, and keeps approval visible after signing back in', async () => {
  const h = harness = await makeHarness();
  const { secret } = issueConsoleKey(h, 'Dispatcher', {
    limits: { perMinute: 600, promptsPerMinute: 2, concurrent: 1, uploadMbPerHour: 10 },
  });
  const client = await signIn(h, new Client(h.app), { key: secret, admin: false });
  const a = (await client.post('/api/sessions', { title: 'First task' })).json().session;
  const b = (await client.post('/api/sessions', { title: 'Second task' })).json().session;
  const approvalEvent = waitForEvent(h, a.id, 'approval_requested');
  const aDone = waitForEvent(h, a.id, 'turn_completed');
  const bDone = waitForEvent(h, b.id, 'turn_completed');
  const batch = { dispatchId: randomUUID(), items: [{ sessionId: a.id, text: 'approve' }, { sessionId: b.id, text: 'hello from dispatch' }] };
  const [first, retry] = await Promise.all([
    client.post('/api/sessions/dispatch', batch),
    client.post('/api/sessions/dispatch', batch),
  ]);
  expect(first.statusCode).toBe(202);
  expect(retry.statusCode).toBe(202);
  expect(retry.json()).toEqual(first.json());
  expect(first.json().queued.map((item: { sessionId: string }) => item.sessionId)).toEqual([a.id, b.id]);
  expect((await client.post('/api/sessions/dispatch', { ...batch, items: [{ sessionId: a.id, text: 'changed' }] })).statusCode).toBe(409);

  const { event } = await approvalEvent;
  expect(event.type).toBe('approval_requested');
  if (event.type !== 'approval_requested') throw new Error('Expected command approval');
  await client.post('/api/auth/logout');
  const reopened = await signIn(h, new Client(h.app), { key: secret, admin: false });
  expect((await reopened.get('/api/approvals')).json().approvals).toEqual([event.approval]);
  expect((await reopened.get(`/api/sessions/${b.id}/queue`)).json().queue).toHaveLength(1);
  expect((await reopened.post(`/api/approvals/${event.approval.id}`, { decision: 'accept' })).statusCode).toBe(200);
  await Promise.all([aDone, bDone]);

  for (const session of [a, b]) {
    const history = (await reopened.get(`/api/sessions/${session.id}/history`)).json().entries;
    expect(history.filter((item: { kind: string }) => item.kind === 'userMessage')).toHaveLength(1);
    expect(history.map((item: { kind: string }) => item.kind)).toContain('agentMessage');
    expect(history.at(-1)).toMatchObject({ kind: 'turnEnd', data: { status: 'completed' } });
    expect((await reopened.get(`/api/sessions/${session.id}/queue`)).json()).toEqual({ queue: [], paused: false });
  }
});

it('rejects the whole batch when a target cannot be used', async () => {
  const h = harness = await makeHarness();
  const { secret } = issueConsoleKey(h, 'Scoped dispatcher', { consoleAccess: 'folder' });
  const client = await signIn(h, new Client(h.app), { key: secret, admin: false });
  const a = (await client.post('/api/sessions', { title: 'Valid target' })).json().session;
  const response = await client.post('/api/sessions/dispatch', {
    dispatchId: randomUUID(),
    items: [{ sessionId: a.id, text: 'hello' }, { sessionId: 'missing', text: 'hello' }],
  });
  expect(response.statusCode).toBe(404);
  expect(h.runtime.queue.list(a.id)).toEqual({ queue: [], paused: false });
  expect((await client.get(`/api/sessions/${a.id}`)).json().session.threadId).toBeNull();
});

it('keeps an externally locked prompt queued and preserves history when an edit is rejected', async () => {
  const h = harness = await makeHarness();
  const client = await signIn(h);
  const s = (await client.post('/api/sessions', {})).json().session;
  const done = waitForEvent(h, s.id, 'turn_completed');
  const sent = (await client.post(`/api/sessions/${s.id}/turns`, { text: 'original' })).json();
  await done;
  const threadId = h.runtime.sessions.get(s.id)!.thread_id!;
  h.runtime.bridge.markThreadUnloaded(threadId);
  const originalRequest = h.runtime.bridge.request.bind(h.runtime.bridge);
  const native = vi.spyOn(h.runtime.bridge, 'request').mockImplementation((method, ...args) => {
    if (method === 'thread/resume') return Promise.reject(new RpcError(-32600, `thread ${threadId} already has an active writer`));
    return originalRequest(method, ...args);
  });
  const edit = await client.post(`/api/sessions/${s.id}/undo`, { turnId: sent.turnId });
  expect(edit.statusCode).toBe(409);
  expect(edit.json().error.code).toBe('thread_in_use');
  expect((await client.get(`/api/sessions/${s.id}/history`)).json().entries.some((item: { turnId: string }) => item.turnId === sent.turnId)).toBe(true);
  const batch = await client.post('/api/sessions/dispatch', {
    dispatchId: randomUUID(), items: [{ sessionId: s.id, text: 'resume later' }],
  });
  expect(batch.statusCode).toBe(202);
  await vi.waitFor(() => {
    expect(h.runtime.queue.list(s.id)).toMatchObject({
      queue: [{ id: batch.json().queued[0].queueId, text: 'resume later' }],
      paused: true, blocked: 'thread_in_use',
    });
  });
  native.mockRestore();
  const continued = waitForEvent(h, s.id, 'turn_completed');
  expect((await client.post(`/api/sessions/${s.id}/queue/resume`)).statusCode).toBe(200);
  const { event } = await continued;
  expect(event.type === 'turn_completed' && event.end.status).toBe('completed');
  expect(h.runtime.queue.list(s.id)).toEqual({ queue: [], paused: false });
});
