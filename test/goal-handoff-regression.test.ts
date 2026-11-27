import { afterEach, expect, it, vi } from 'vitest';
import type { ServerEvent } from '../shared/api.js';
import { Client, issueConsoleKey, makeHarness, signIn, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

it('adopts a native Goal turn while the preceding turn is still finalizing media', async () => {
  h = await makeHarness();
  const client = new Client(h.app);
  const { secret } = issueConsoleKey(h);
  expect((await client.post('/api/auth/key', { key: secret })).statusCode).toBe(200);
  const session = (await client.post('/api/sessions', { title: 'Goal handoff regression' })).json().session;
  const events: ServerEvent[] = [];
  h.runtime.turns.on('event', (sid, event) => { if (sid === session.id) events.push(event); });

  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const finishing = new Promise<void>((resolve) => { entered = resolve; });
  const original = h.runtime.media.fromPath.bind(h.runtime.media);
  const capture = vi.spyOn(h.runtime.media, 'fromPath').mockImplementationOnce(async (...args) => {
    entered();
    await gate;
    return original(...args);
  });
  const nativeDone = new Promise<void>((resolve) => {
    const finished = (method: string, params: { threadId?: string }) => {
      if (method !== 'turn/completed' || params?.threadId !== h!.runtime.sessions.get(session.id)?.thread_id) return;
      h!.runtime.bridge.off('notification', finished);
      resolve();
    };
    h!.runtime.bridge.on('notification', finished);
  });
  const initialDone = waitForEvent(h, session.id, 'turn_completed');
  try {
    expect((await client.post(`/api/sessions/${session.id}/turns`, { text: 'make an image and a video' })).statusCode).toBe(200);
    await Promise.all([finishing, nativeDone]);
    expect(events.some((event) => event.type === 'turn_completed')).toBe(false);
    expect((await client.post(`/api/sessions/${session.id}/goal`, { objective: 'autostart a bounded test step' })).statusCode).toBe(200);
    const deadline = Date.now() + 5000;
    while (!events.some((event) => event.type === 'turn_completed' && event.end.kind === 'auto') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(events.some((event) => event.type === 'turn_started' && event.kind === 'auto')).toBe(true);
    expect(events.some((event) => event.type === 'turn_completed' && event.end.kind === 'auto')).toBe(true);
  } finally {
    release();
    await initialDone;
    capture.mockRestore();
  }
});

it('maps /goal pause and resume to native status changes without replacing the objective', async () => {
  h = await makeHarness();
  const client = new Client(h.app);
  const { secret } = issueConsoleKey(h);
  await client.post('/api/auth/key', { key: secret });
  const session = (await client.post('/api/sessions', { title: 'Goal lifecycle regression' })).json().session;
  const goal = await client.post(`/api/sessions/${session.id}/goal`, { objective: 'Keep the original objective', tokenBudget: 12345 });
  expect(goal.statusCode).toBe(200);
  for (const [command, status] of [['/goal pause', 'paused'], ['/goal resume', 'active']] as const) {
    const response = await client.post(`/api/sessions/${session.id}/command`, { command });
    expect(response.statusCode).toBe(200);
    expect(response.json().goal).toMatchObject({ objective: 'Keep the original objective', tokenBudget: 12345, status });
  }
});

it('edits a paused Goal on an unloaded thread without activation, then resumes and deletes it', async () => {
  h = await makeHarness();
  const client = await signIn(h);
  const session = (await client.post('/api/sessions', {})).json().session;
  const url = '/api/sessions/' + session.id + '/goal';
  const update = (body: object) => client.req('PATCH', url, { body });
  expect((await update({ objective: 'A late edit' })).statusCode).toBe(404);
  expect((await client.post(url, { objective: 'First objective', tokenBudget: 1000 })).statusCode).toBe(200);
  expect((await update({ objective: 'Stale editor' })).json().error.code).toBe('goal_not_paused');
  const activeEdit = await update({ objective: 'Change an active objective', expectedStatus: 'active' });
  expect(activeEdit.json().goal).toMatchObject({ status: 'active', objective: 'Change an active objective' });
  const paused = (await update({ status: 'paused' })).json().goal;
  const staleActiveEdit = await update({ objective: 'Stale active editor', expectedStatus: 'active' });
  expect(staleActiveEdit.statusCode).toBe(409);
  expect(staleActiveEdit.json().error.code).toBe('goal_status_changed');
  const threadId = h.runtime.sessions.get(session.id)!.thread_id!;
  await h.runtime.bridge.request('thread/unsubscribe', { threadId });
  h.runtime.bridge.markThreadUnloaded(threadId);
  const native = vi.spyOn(h.runtime.bridge, 'request');

  expect((await client.get(url)).json()).toMatchObject({ goal: paused, supportsGoalUpdate: true });
  const objective = 'Rewritten paused objective';
  expect((await update({ objective })).json().goal).toEqual({ ...paused, objective });
  expect(native.mock.calls.filter(([name]) => name === 'thread/goal/set').map(([, params]) => params)).toEqual([
    { threadId, objective, origin: 'user' },
  ]);
  expect(h.runtime.bridge.isThreadLoaded(threadId)).toBe(false);
  expect((await update({ objective, tokenBudget: null })).json().goal.tokenBudget).toBeNull();
  expect((await update({ objective, status: 'active' })).statusCode).toBe(400);
  expect((await update({ objective: '  ' })).statusCode).toBe(400);
  expect((await update({ status: 'active' })).json().goal).toMatchObject({ objective, tokenBudget: null, status: 'active' });
  expect(h.runtime.bridge.isThreadLoaded(threadId)).toBe(true);
  expect((await update({ objective: 'Stale paused editor', expectedStatus: 'paused' })).json().error.code).toBe('goal_status_changed');
  expect((await update({ status: 'paused' })).json().goal.status).toBe('paused');
  expect((await client.req('DELETE', url)).json().goal).toBeNull();
  expect((await update({ status: 'active' })).statusCode).toBe(404);
  expect((await update({ objective })).statusCode).toBe(404);
  expect((await client.get(url)).json().goal).toBeNull();
});

it('stopping active Goal work pauses the native objective and queued prompts before interrupt', async () => {
  h = await makeHarness({ fakeEnv: { FAKE_CODEX_DELAY_MS: '150' } });
  const client = await signIn(h, new Client(h.app));
  const session = (await client.post('/api/sessions', { title: 'Stop active Goal' })).json().session;
  const base = '/api/sessions/' + session.id;
  expect((await client.post(base + '/goal', { objective: 'Finish the bounded work' })).statusCode).toBe(200);
  const started = waitForEvent(h, session.id, 'turn_started');
  expect((await client.post(base + '/turns', { text: 'steady work' })).statusCode).toBe(200);
  await started;
  expect((await client.post(base + '/queue', { text: 'queued followup' })).statusCode).toBe(200);
  const finished = waitForEvent(h, session.id, 'turn_completed');
  const result = await client.post(base + '/interrupt');
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().goalPaused).toBe(true);
  const end = (await finished).event;
  expect(end.type === 'turn_completed' && end.end.status).toBe('interrupted');
  expect((await client.get(base + '/goal')).json().goal.status).toBe('paused');
  const queue = (await client.get(base + '/queue')).json();
  expect(queue.paused).toBe(true);
  expect(queue.queue.map((item: {text:string}) => item.text)).toEqual(['queued followup']);
});
