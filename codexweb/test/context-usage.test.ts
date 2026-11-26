import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readRolloutContextUsage } from '../server/codex/contextUsage.js';
import { makeHarness, signIn, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

function tokenRecord(used: number, max: number | null) {
  return JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { total_tokens: 9_000_000 }, last_token_usage: { total_tokens: used }, model_context_window: max,
  } } }) + '\n';
}

it('uses the most recent model step, including decreases, with capacity from that same measurement', async () => {
  h = await makeHarness();
  const c = await signIn(h);
  const session = (await c.post('/api/sessions', {})).json().session;
  const url = `/api/sessions/${session.id}`;
  expect((await c.get(url)).json().contextUsage).toBeNull();
  const done = waitForEvent(h, session.id, 'turn_completed');
  const { turnId } = (await c.post(url + '/turns', { text: 'hello' })).json();
  await done;
  const threadId = (await c.get(url)).json().session.threadId;
  const emit = (usedTokens: number, maxTokens: number | null) => h!.runtime.bridge.emit('notification', 'thread/tokenUsage/updated', {
    threadId, turnId, tokenUsage: { last: { totalTokens: usedTokens }, total: { totalTokens: 9_000_000 }, modelContextWindow: maxTokens },
  });
  const changed = waitForEvent(h, session.id, 'context_usage');
  emit(763000, 828000);
  expect((await changed).event).toEqual({ type: 'context_usage', contextUsage: { usedTokens: 763000, maxTokens: 828000 } });
  emit(7500, null);
  expect((await c.get(url)).json().contextUsage).toEqual({ usedTokens: 7500, maxTokens: null });
  const row = h.runtime.sessions.get(session.id)!;
  expect(h.runtime.turns.snapshotEvent(row)).toMatchObject({ turn: null, contextUsage: { usedTokens: 7500, maxTokens: null } });
  expect((await c.get(url + '/status')).json().contextWindow).toBeNull();
  const other = (await c.post('/api/sessions', {})).json().session;
  expect((await c.get(`/api/sessions/${other.id}`)).json().contextUsage).toBeNull();
});

it('backfills a legacy session from its native rollout and keeps live measurements ahead of concurrent recovery', async () => {
  h = await makeHarness();
  const c = await signIn(h);
  const session = (await c.post('/api/sessions', {})).json().session;
  const url = `/api/sessions/${session.id}`;
  const done = waitForEvent(h, session.id, 'turn_completed');
  const { turnId } = (await c.post(url + '/turns', { text: 'hello' })).json();
  await done;
  const threadId = h.runtime.sessions.get(session.id)!.thread_id;
  const { thread } = await h.runtime.bridge.request<{ thread: { path: string } }>('thread/read', { threadId, includeTurns: false });
  await fs.appendFile(thread.path, tokenRecord(2500, 50000));
  h.runtime.db.run('UPDATE sessions SET context_usage = NULL WHERE id = ?', session.id);
  expect((await c.get(url)).json().contextUsage).toEqual({ usedTokens: 2500, maxTokens: 50000 });
  expect((await c.get(url + '/status')).json().contextWindow).toBe(50000);
  h.runtime.db.run('UPDATE sessions SET context_usage = NULL WHERE id = ?', session.id);
  const hydration = h.runtime.turns.contextUsage(h.runtime.sessions.get(session.id)!);
  h.runtime.bridge.emit('notification', 'thread/tokenUsage/updated', {
    threadId, turnId, tokenUsage: { last: { totalTokens: 3000 }, total: { totalTokens: 500000 }, modelContextWindow: 100000 },
  });
  expect(await hydration).toEqual({ usedTokens: 3000, maxTokens: 100000 });
  await c.post(url + '/undo', { turnId });
  expect((await c.get(url)).json().contextUsage).toBeNull();
});

it('reads across large rollout rows and stops at compaction when there is no newer measurement', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-context-'));
  const file = path.join(root, 'rollout.jsonl');
  try {
    const result = JSON.stringify({ type: 'response_item', payload: { output: 'x'.repeat(500_000) } }) + '\n';
    await fs.writeFile(file, tokenRecord(92, 100) + result + '{"type":"event_msg","payload":{"type":"token_count","info":null}}\n');
    expect(await readRolloutContextUsage(file)).toEqual({ usedTokens: 92, maxTokens: 100 });
    await fs.appendFile(file, JSON.stringify({ type: 'compacted', payload: { message: 'c'.repeat(350_000) } }) + '\n');
    expect(await readRolloutContextUsage(file)).toBeNull();
    await fs.appendFile(file, tokenRecord(3, 100) + '{"partial":');
    expect(await readRolloutContextUsage(file)).toEqual({ usedTokens: 3, maxTokens: 100 });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
