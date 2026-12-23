import { afterEach, expect, it, vi } from 'vitest';
import { supportsExtendedContext } from '../shared/api.js';
import { makeHarness, signIn, waitForEvent, type Harness } from './helpers.js';

let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

async function setup() {
  const h = harness = await makeHarness();
  const c = await signIn(h);
  const row = (await c.post('/api/sessions', {})).json().session;
  const url = '/api/sessions/' + row.id;
  const patch = (body: object) => c.req('PATCH', url + '/settings', { body });
  const turn = async () => {
    const done = waitForEvent(h, row.id, 'turn_completed');
    const response = await c.post(url + '/turns', { text: 'hello' });
    expect(response.statusCode, response.body).toBe(200);
    await done;
  };
  return { h, c, row, url, patch, turn };
}

it('sends the selected window on start, idle reload, fork, side chat and cold resume', async () => {
  const { h, c, row, url, patch, turn } = await setup();
  const calls = vi.spyOn(h.runtime.bridge, 'request');
  const params = (method: string) => calls.mock.calls.filter(([m]) => m === method).at(-1)?.[1] as { model?: string; config: Record<string, unknown> };
  expect(row.settings.extendedContext).toBeNull();
  const selected = await patch({ model: 'gpt-6.2-astra' });
  expect(selected.json().effective.extendedContext).toBe(true);
  await turn();
  expect(params('thread/start')).toMatchObject({ model: 'gpt-6.2-astra', config: { model_context_window: 1_000_000 } });
  const id = h.runtime.sessions.get(row.id)!.thread_id!;
  const side = await c.post(url + '/side-chat');
  expect(side.statusCode, side.body).toBe(200);
  expect(params('thread/fork')).toMatchObject({ model: 'gpt-6.2-astra', config: { model_context_window: 1_000_000 } });
  expect((await c.get('/api/sessions/' + side.json().session.id)).json().effective.extendedContext).toBe(true);

  calls.mockClear();
  const ordinary = await patch({ extendedContext: false });
  expect(ordinary.json()).toMatchObject({ effective: { extendedContext: false }, session: { settings: { extendedContext: false } } });
  const methods = calls.mock.calls.map(([method]) => method);
  expect(methods).toContain('thread/unsubscribe');
  expect(methods.indexOf('thread/resume')).toBeGreaterThan(methods.indexOf('thread/unsubscribe'));
  expect(params('thread/resume').config).not.toHaveProperty('model_context_window');
  expect((await c.get(url)).json().contextUsage).toBeNull();
  expect(h.runtime.sessions.get(row.id)!.thread_id).toBe(id);
  const fork = await c.post(url + '/fork');
  expect(fork.statusCode, fork.body).toBe(200);
  expect(fork.json().session.settings.extendedContext).toBe(false);
  expect(params('thread/fork').config).not.toHaveProperty('model_context_window');

  await h.runtime.bridge.request('thread/unsubscribe', { threadId: id });
  h.runtime.bridge.markThreadUnloaded(id);
  calls.mockClear();
  await turn();
  expect(params('thread/resume').config).not.toHaveProperty('model_context_window');
  expect((await patch({ model: 'gpt-6.2-sol', extendedContext: null })).json().effective.extendedContext).toBe(true);
  expect(params('thread/resume')).toMatchObject({ model: 'gpt-6.2-sol', config: { model_context_window: 1_000_000 } });
  expect((await patch({ model: 'gpt-fake-1', extendedContext: true })).json().effective.extendedContext).toBe(false);
  expect(params('thread/resume').config).not.toHaveProperty('model_context_window');
  expect(supportsExtendedContext('gpt-6.2-astra-custom')).toBe(false);
});

it('keeps the previous native thread and preference during an active turn or Goal', async () => {
  const { h, c, row, url, patch } = await setup();
  expect((await patch({ model: 'gpt-6.2-sol' })).statusCode).toBe(200);
  const pending = waitForEvent(h, row.id, 'approval_requested');
  await c.post(url + '/turns', { text: 'please approve this' });
  await pending;
  const calls = vi.spyOn(h.runtime.bridge, 'request');
  expect((await patch({ extendedContext: false })).statusCode).toBe(409);
  const done = waitForEvent(h, row.id, 'turn_completed');
  await c.post(url + '/interrupt');
  await done;
  expect((await c.post(url + '/goal', { objective: 'await further input' })).statusCode).toBe(200);
  const denied = await patch({ model: 'gpt-fake-1' });
  expect(denied.statusCode).toBe(409);
  expect(denied.json().error.code).toBe('active_goal_settings_change');
  expect(calls.mock.calls.some(([method]) => method === 'thread/unsubscribe')).toBe(false);
  expect((await c.get(url)).json().session.settings).toMatchObject({ model: 'gpt-6.2-sol', extendedContext: null });
  expect((await c.post(url + '/command', { command: '/goal pause' })).statusCode).toBe(200);
  expect((await patch({ extendedContext: false })).statusCode).toBe(200);
});

it('permits a next-turn switch to GPT-6.3 Astra on an active extended-context thread', async () => {
  const { h, c, row, url, patch } = await setup();
  expect((await patch({ model: 'gpt-6.2-sol' })).statusCode).toBe(200);
  const approval = waitForEvent(h, row.id, 'approval_requested');
  expect((await c.post(url + '/turns', { text: 'please approve this' })).statusCode).toBe(200);
  await approval;
  const originalTurn = h.runtime.turns.snapshot(row.id)!;
  const calls = vi.spyOn(h.runtime.bridge, 'request');
  try {
    const result = await patch({ model: 'gpt-6.3-astra' });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({
      effective: { model: 'gpt-6.3-astra', extendedContext: true },
      session: { settings: { model: 'gpt-6.3-astra', extendedContext: null } },
    });
    expect(h.runtime.turns.snapshot(row.id)?.requestId).toBe(originalTurn.requestId);
    expect(h.runtime.db.get('SELECT model, status FROM requests WHERE id = ?', originalTurn.requestId))
      .toMatchObject({ model: 'gpt-6.2-sol', status: 'running' });
    expect(calls.mock.calls.some(([method]) => method === 'thread/unsubscribe' || method === 'thread/resume')).toBe(false);
  } finally {
    const completed = waitForEvent(h, row.id, 'turn_completed');
    await c.post(url + '/interrupt');
    await completed;
  }
});

it('keeps a queued prompt until a concurrent native window change finishes', async () => {
  const { h, c, row, url, patch, turn } = await setup();
  await patch({ model: 'gpt-6.2-astra' });
  await turn();
  const original = h.runtime.bridge.request.bind(h.runtime.bridge);
  const unloading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(h.runtime.bridge, 'request').mockImplementation(async (method, params, timeout) => {
    if (method === 'thread/unsubscribe') {
      unloading.resolve();
      await release.promise;
    }
    return original(method, params, timeout);
  });
  const save = patch({ extendedContext: false });
  await unloading.promise;
  const completed = waitForEvent(h, row.id, 'turn_completed');
  try {
    expect((await c.post(url + '/queue', { text: 'queued during window change' })).statusCode).toBe(200);
    expect((await c.get(url + '/queue')).json().queue[0].text).toBe('queued during window change');
  } finally {
    release.resolve();
  }
  expect((await save).statusCode).toBe(200);
  await completed;
  expect((await c.get(url + '/history')).body).toContain('queued during window change');
  expect((await c.get(url)).json().effective.extendedContext).toBe(false);
});
