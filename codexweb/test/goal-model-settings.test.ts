import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Db } from '../server/db/db.js';
import { MIGRATIONS } from '../server/db/migrations.js';
import { afterEach, expect, it } from 'vitest';
import type { ServerEvent } from '../shared/api.js';
import { readTurnModel } from '../server/codex/turnModel.js';
import { Client, issueConsoleKey, makeHarness, markAdmin, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
async function setup(fakeEnv: Record<string, string> = {}) {
  h = await makeHarness({ fakeEnv });
  const client = new Client(h.app);
  await client.post('/api/auth/key', { key: issueConsoleKey(h).secret });
  const session = (await client.post('/api/sessions', { title: 'Goal model regression' })).json().session;
  return { client, session };
}
function patch(client: Client, url: string, body: unknown) { return client.req('PATCH', url, { body }); }
async function start(client: Client, sid: string) {
  const done = waitForEvent(h!, sid, 'turn_completed');
  expect((await client.post(`/api/sessions/${sid}/turns`, { text: 'hello' })).statusCode).toBe(200);
  return (await done).event as Extract<ServerEvent, { type: 'turn_completed' }>;
}
async function auto(client: Client, sid: string) {
  const done = waitForEvent(h!, sid, 'turn_completed');
  expect((await client.post(`/api/sessions/${sid}/goal`, { objective: 'autostart one bounded fake turn', tokenBudget: 1000 })).statusCode).toBe(200);
  return (await done).event as Extract<ServerEvent, { type: 'turn_completed' }>;
}
function lastRequest(sid: string) {
  return h!.runtime.db.get<{ model: string | null; effort: string | null }>('SELECT model, effort FROM requests WHERE session_id = ? ORDER BY rowid DESC LIMIT 1', sid);
}

it('changes an already-loaded thread before Goal continuation without a priming prompt, including default resets', async () => {
  const { client, session } = await setup();
  await start(client, session.id);
  expect((await patch(client, `/api/sessions/${session.id}/settings`, { model: 'gpt-fake-mini', effort: 'low' })).statusCode).toBe(200);
  const first = await auto(client, session.id);
  expect(first.end).toMatchObject({ model: 'gpt-fake-mini', effort: 'low', modelSource: 'turn_context', requestedModel: 'gpt-fake-mini' });
  expect(lastRequest(session.id)).toEqual({ model: 'gpt-fake-mini', effort: 'low' });
  expect((await patch(client, `/api/sessions/${session.id}/settings`, { model: null, effort: null, mode: 'plan' })).statusCode).toBe(200);
  const second = await auto(client, session.id);
  expect(second.end).toMatchObject({ model: 'gpt-fake-1', effort: 'medium' });
});

it('applies selected settings when resuming an unloaded thread and preserves the Goal lifecycle', async () => {
  const { client, session } = await setup();
  await start(client, session.id);
  await client.post(`/api/sessions/${session.id}/goal`, { objective: 'Original objective', tokenBudget: 12345 });
  await client.post(`/api/sessions/${session.id}/command`, { command: '/goal pause' });
  const row = h!.runtime.sessions.get(session.id)!;
  h!.runtime.sessions.setSettings(session.id, { ...h!.runtime.sessions.settingsOf(row), model: 'gpt-fake-mini', effort: 'low' });
  h!.runtime.bridge.markThreadUnloaded(row.thread_id!);
  const resumed = await client.post(`/api/sessions/${session.id}/command`, { command: '/goal resume' });
  expect(resumed.json().goal).toMatchObject({ status: 'active', objective: 'Original objective', tokenBudget: 12345 });
  const native = await h!.runtime.bridge.request<{ thread: { model: string; reasoningEffort: string } }>('thread/read', { threadId: row.thread_id });
  expect(native.thread).toMatchObject({ model: 'gpt-fake-mini', reasoningEffort: 'low' });
});

it.each(['FAKE_CODEX_REJECT_SETTINGS', 'FAKE_CODEX_MISMATCH_SETTINGS'])('rejects an unconfirmed settings save without changing the UI selection (%s)', async (flag) => {
  const { client, session } = await setup({ [flag]: '1' });
  // Attach a native thread without requiring the very settings operation under test.
  const native = await h!.runtime.bridge.request<{ thread: { id: string } }>('thread/start', { cwd: h!.workspace });
  h!.runtime.sessions.setThread(session.id, native.thread.id);
  const result = await patch(client, `/api/sessions/${session.id}/settings`, { model: 'gpt-fake-mini', effort: 'low' });
  expect(result.statusCode).toBe(502);
  expect(h!.runtime.sessions.get(session.id)).toMatchObject({ model: null, effort: null });
});

it('serializes concurrent model and effort saves against the latest confirmed selection', async () => {
  const { client, session } = await setup({ FAKE_CODEX_DELAY_SETTINGS: '1' });
  await start(client, session.id);
  const row = h!.runtime.sessions.get(session.id)!;
  const first = h!.runtime.ops.updateSettings(row, { model: 'gpt-fake-mini' });
  const second = h!.runtime.ops.updateSettings(row, { effort: 'medium' });
  await Promise.all([first, second]);
  expect(h!.runtime.sessions.get(session.id)).toMatchObject({ model: 'gpt-fake-mini', effort: 'medium' });
  const next = await auto(client, session.id);
  expect(next.end).toMatchObject({ model: 'gpt-fake-mini', effort: 'medium' });
});

it('does not relabel a running turn when future model settings change', async () => {
  const { client, session } = await setup();
  const done = waitForEvent(h!, session.id, 'turn_completed');
  const nativeStarted = new Promise<void>((resolve) => {
    const listener = (method: string) => { if (method === 'turn/started') { h!.runtime.bridge.off('notification', listener); resolve(); } };
    h!.runtime.bridge.on('notification', listener);
  });
  await client.post(`/api/sessions/${session.id}/turns`, { text: 'steady' });
  await nativeStarted;
  expect((await patch(client, `/api/sessions/${session.id}/settings`, { model: 'gpt-fake-mini', effort: 'low' })).statusCode).toBe(200);
  const current = (await done).event as Extract<ServerEvent, { type: 'turn_completed' }>;
  expect(current.end).toMatchObject({ model: 'gpt-fake-1', effort: 'medium' });
  const next = await auto(client, session.id);
  expect(next.end).toMatchObject({ model: 'gpt-fake-mini', effort: 'low' });
});

it('records actual per-turn context when it differs from the desired selection', async () => {
  const { client, session } = await setup({ FAKE_CODEX_CONTEXT_MODEL: 'gpt-runtime-different', FAKE_CODEX_CONTEXT_EFFORT: 'high' });
  await start(client, session.id);
  const result = await auto(client, session.id);
  expect(result.end).toMatchObject({ model: 'gpt-runtime-different', effort: 'high', requestedModel: 'gpt-fake-1' });
  expect(lastRequest(session.id)).toEqual({ model: 'gpt-runtime-different', effort: 'high' });
});

it('leaves model and effort unconfirmed when this turn has no runtime evidence', async () => {
  const { client, session } = await setup({ FAKE_CODEX_NO_TURN_CONTEXT: '1' });
  await start(client, session.id);
  const result = await auto(client, session.id);
  expect(result.end).toMatchObject({ model: null, effort: null, modelSource: 'unknown', requestedModel: 'gpt-fake-1' });
  expect(lastRequest(session.id)).toEqual({ model: null, effort: null });
});

it('reads late-written context at completion for prompts and automatic Goal turns', async () => {
  const { client, session } = await setup({ FAKE_CODEX_CONTEXT_AT_FINISH: '1', FAKE_CODEX_CONTEXT_MODEL: 'gpt-runtime-late', FAKE_CODEX_CONTEXT_EFFORT: 'high' });
  const prompt = await start(client, session.id);
  expect(prompt.end).toMatchObject({ model: 'gpt-runtime-late', effort: 'high', modelSource: 'turn_context' });
  const continuation = await auto(client, session.id);
  expect(continuation.end).toMatchObject({ model: 'gpt-runtime-late', effort: 'high', modelSource: 'turn_context', requestedModel: 'gpt-fake-1' });
  expect(lastRequest(session.id)).toEqual({ model: 'gpt-runtime-late', effort: 'high' });
});

it('keeps an explicit reroute instead of overwriting it with the original context', async () => {
  const { client, session } = await setup();
  const listener = (sid: string, event: ServerEvent) => {
    if (sid === session.id && event.type === 'turn_started') {
      h!.runtime.bridge.emit('notification', 'model/rerouted', { threadId: h!.runtime.sessions.get(sid)!.thread_id, turnId: event.turnId, fromModel: 'gpt-fake-1', toModel: 'gpt-rerouted' });
    }
  };
  h!.runtime.turns.on('event', listener);
  const result = await start(client, session.id);
  expect(result.end).toMatchObject({ model: 'gpt-rerouted', effort: null, modelSource: 'rerouted' });
  expect(lastRequest(session.id)).toEqual({ model: 'gpt-rerouted', effort: null });
});

it('ignores contexts belonging to other turns and incomplete or malformed rollout records', async () => {
  await setup();
  const file = path.join(h!.root, 'context-reader.jsonl');
  await fs.writeFile(file, [JSON.stringify({ type: 'turn_context', payload: { turn_id: 'old', model: 'wrong', effort: 'high' } }), '{broken', JSON.stringify({ type: 'turn_context', payload: { turn_id: 'current', model: 'correct', effort: 'low' } }), '{partial'].join('\n'));
  expect(await readTurnModel(file, 'missing')).toBeNull();
  expect(await readTurnModel(file, 'current')).toEqual({ model: 'correct', effort: 'low' });
});

it('waits for turn finalization before closing the database during shutdown', async () => {
  const { client, session } = await setup({ FAKE_CODEX_NO_TURN_CONTEXT: '1' });
  await client.post(`/api/sessions/${session.id}/turns`, { text: 'steady' });
  const current = h!;
  h = undefined;
  await current.close();
});

it('accepts a successful settings update without a change notification', async () => {
  const { client, session } = await setup({ FAKE_CODEX_SILENT_SETTINGS: '1' });
  const native = await h!.runtime.bridge.request<{ thread: { id: string } }>('thread/start', { cwd: h!.workspace });
  h!.runtime.sessions.setThread(session.id, native.thread.id);
  const result = await patch(client, `/api/sessions/${session.id}/settings`, { model: 'gpt-fake-mini' });
  expect(result.statusCode).toBe(200);
  expect(h!.runtime.sessions.get(session.id)!.model).toBe('gpt-fake-mini');
  const state = await h!.runtime.bridge.request<{ thread: { model: string } }>('thread/read', { threadId: native.thread.id });
  expect(state.thread.model).toBe('gpt-fake-mini');
});

it('allows a second prompt when unchanged native settings do not emit a notification', async () => {
  const { client, session } = await setup();
  await start(client, session.id);
  const next = await start(client, session.id);
  expect(next.end).toMatchObject({ model: 'gpt-fake-1', effort: 'medium', modelSource: 'turn_context' });
});

it('never uses a partial first record when the bounded tail begins in the middle of a context', async () => {
  await setup();
  const file = path.join(h!.root, 'bounded-context.jsonl');
  await fs.writeFile(file, JSON.stringify({ type: 'turn_context', payload: { turn_id: 'old', model: 'wrong', effort: 'high' } }) + '\n' + 'x'.repeat(8 * 1024 * 1024) + '\n');
  expect(await readTurnModel(file, 'old')).toBeNull();
  await fs.appendFile(file, JSON.stringify({ type: 'turn_context', payload: { turn_id: 'new', model: 'correct', effort: 'low' } }) + '\n');
  expect(await readTurnModel(file, 'new')).toEqual({ model: 'correct', effort: 'low' });
});

it('keeps historical model labels unverified during migration and exposes new runtime provenance in requests and CSV', async () => {
  const { client, session } = await setup();
  const file = path.join(h!.root, 'old-log.sqlite');
  const old = new DatabaseSync(file);
  old.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; BEGIN IMMEDIATE');
  for (const migration of MIGRATIONS.slice(0, 5)) old.exec(migration);
  old.exec("PRAGMA user_version = 5; INSERT INTO requests (id, session_id, started_at, status, prompt_chars, prompt_bytes, model, effort) VALUES ('old', 'old-session', 1, 'completed', 0, 0, 'historical-label', 'high'); COMMIT");
  old.close();
  const upgraded = new Db(file);
  try { expect(upgraded.get('SELECT model, effort, model_source FROM requests WHERE id = ?', 'old')).toEqual({ model: 'historical-label', effort: 'high', model_source: 'legacy' }); }
  finally { upgraded.close(); }
  await start(client, session.id);
  markAdmin(h!, client);
  const rows = (await client.get('/api/admin/requests')).json().rows;
  expect(rows.find((row: { sessionId: string }) => row.sessionId === session.id)).toMatchObject({ model: 'gpt-fake-1', effort: 'medium', modelSource: 'turn_context' });
  expect((await client.get('/api/admin/requests.csv')).body.split('\n')[0]).toContain('model,effort,modelSource');
});

it('allows pausing an existing Goal even when model settings cannot be confirmed', async () => {
  const { client, session } = await setup({ FAKE_CODEX_REJECT_SETTINGS: '1' });
  const native = await h!.runtime.bridge.request<{ thread: { id: string } }>('thread/start', { cwd: h!.workspace });
  h!.runtime.sessions.setThread(session.id, native.thread.id);
  h!.runtime.bridge.markThreadLoaded(native.thread.id);
  await h!.runtime.bridge.request('thread/goal/set', { threadId: native.thread.id, objective: 'Existing objective', status: 'active' });
  const paused = await client.post(`/api/sessions/${session.id}/command`, { command: '/goal pause' });
  expect(paused.statusCode).toBe(200);
  expect(paused.json().goal).toMatchObject({ objective: 'Existing objective', status: 'paused' });
  const resumed = await client.post(`/api/sessions/${session.id}/command`, { command: '/goal resume' });
  expect(resumed.statusCode).toBe(502);
});
