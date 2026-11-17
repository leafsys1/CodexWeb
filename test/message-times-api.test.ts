import { afterEach, expect, it, vi } from 'vitest';
import { Client, issueConsoleKey, makeHarness, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { vi.restoreAllMocks(); await h?.close(); h = undefined; });

async function setup() {
  h = await makeHarness();
  const c = new Client(h.app);
  await c.post('/api/auth/key', {key: issueConsoleKey(h).secret});
  const s = (await c.post('/api/sessions', {title: 'Message timing'})).json().session;
  const active = (await c.post(`/api/sessions/${s.id}/turns`, {text: 'slow'})).json();
  const threadId = h.runtime.sessions.get(s.id)!.thread_id;
  return {c, s, active, threadId};
}

const item = (id: string) => ({type: 'agentMessage', id, text: 'Phase update', phase: 'commentary', delivery: null, questions: null});
const nativeAt = Date.UTC(2026, 10, 17, 1, 2, 3);

it('retains native times in events, snapshots and persisted messages without changing them on replay', async () => {
  const {c, s, active, threadId} = await setup();
  const bridge = h!.runtime.bridge;
  const source = item('timed-phase');
  const started = waitForEvent(h!, s.id, 'item_started');
  bridge.emit('notification', 'item/started', {threadId, turnId: active.turnId, item: source, startedAtMs: nativeAt});
  const event = (await started).event;
  expect(event.type === 'item_started' && event.timing?.startedAt).toBe(nativeAt);
  bridge.emit('notification', 'item/started', {threadId, turnId: active.turnId, item: source, startedAtMs: nativeAt + 1000});
  const completed = waitForEvent(h!, s.id, 'item_completed');
  bridge.emit('notification', 'item/completed', {threadId, turnId: active.turnId, item: source, completedAtMs: nativeAt + 5000});
  const done = (await completed).event;
  expect(done.type === 'item_completed' && done.timing).toMatchObject({startedAt: nativeAt, completedAt: nativeAt + 5000});
  const timing = h!.runtime.turns.snapshot(s.id)!.items.find(l => l.item.id === source.id)!.timing;
  expect(timing).toMatchObject({startedAt: nativeAt, completedAt: nativeAt + 5000, recordedAt: expect.any(Number)});
  const a = (await c.get(`/api/sessions/${s.id}/history`)).json().entries.find((e: any) => e.data.item?.id === source.id);
  const b = (await c.get(`/api/sessions/${s.id}/history`)).json().entries.find((e: any) => e.data.item?.id === source.id);
  expect(a.data.timing).toEqual(timing);
  expect(b.data.timing).toEqual(timing);
  expect(b.createdAt).toBe(a.createdAt);
});

it('does not fabricate a native start when completion is first or lifecycle fields are invalid', async () => {
  const {c, s, active, threadId} = await setup();
  const source = item('completion-first');
  const done = waitForEvent(h!, s.id, 'item_completed');
  h!.runtime.bridge.emit('notification', 'item/completed', {threadId, turnId: active.turnId, item: source, completedAtMs: nativeAt + 6000});
  await done;
  const first = h!.runtime.turns.snapshot(s.id)!.items.find(l => l.item.id === source.id)!.timing;
  expect(first).toMatchObject({startedAt: null, completedAt: nativeAt + 6000, recordedAt: expect.any(Number)});
  const invalid = item('invalid-times');
  h!.runtime.bridge.emit('notification', 'item/started', {threadId, turnId: active.turnId, item: invalid, startedAtMs: -1});
  const completed = waitForEvent(h!, s.id, 'item_completed');
  h!.runtime.bridge.emit('notification', 'item/completed', {threadId, turnId: active.turnId, item: invalid, completedAtMs: NaN});
  await completed;
  const entry = (await c.get(`/api/sessions/${s.id}/history`)).json().entries.find((e: any) => e.data.item?.id === invalid.id);
  expect(entry.data.timing).toMatchObject({startedAt: null, completedAt: null, recordedAt: expect.any(Number)});
});

it('keeps interrupted partial-message times and returns server-recorded steering time', async () => {
  const {c, s, active, threadId} = await setup();
  const source = item('partial-phase');
  h!.runtime.bridge.emit('notification', 'item/started', {threadId, turnId: active.turnId, item: source, startedAtMs: nativeAt});
  const reply = await c.post(`/api/sessions/${s.id}/steer`, {text: 'Keep going'});
  expect(reply.statusCode).toBe(200);
  expect(reply.json().recordedAt).toEqual(expect.any(Number));
  const done = waitForEvent(h!, s.id, 'turn_completed');
  await c.post(`/api/sessions/${s.id}/interrupt`);
  await done;
  const entries = (await c.get(`/api/sessions/${s.id}/history`)).json().entries;
  expect(entries.find((e: any) => e.data.item?.id === source.id).data).toMatchObject({partial: true, timing: {startedAt: nativeAt, completedAt: null}});
  expect(entries.find((e: any) => e.kind === 'steer').data.recordedAt).toBe(reply.json().recordedAt);
  const end = entries.find((e: any) => e.kind === 'turnEnd').data;
  expect(end.startedAt).toEqual(expect.any(Number));
  expect(end.completedAt).toBeGreaterThanOrEqual(end.startedAt);
});

it('preserves native imported turn boundaries without presenting import time as item time', async () => {
  const {s} = await setup();
  const row = h!.runtime.sessions.create({title: 'Imported', titleAuto: false, cwd: s.cwd, deviceId: null, threadId: 'imported-thread', imported: true});
  const request = h!.runtime.bridge.request.bind(h!.runtime.bridge);
  vi.spyOn(h!.runtime.bridge, 'request').mockImplementation((async (method: string, params: any, timeout?: number) => {
    if (method === 'thread/turns/list' && params.threadId === row.thread_id) return {nextCursor: null, data: [{id: 'imported-turn', status: 'completed',
      startedAt: nativeAt / 1000, completedAt: nativeAt / 1000 + 10, durationMs: 10000, error: null, items: [item('imported-message')]}]};
    return request(method, params, timeout);
  }) as typeof h.runtime.bridge.request);
  expect(await h!.runtime.turns.syncHistory(row)).toBe(1);
  const entries = h!.runtime.sessions.history(row.id, {limit: 50});
  expect(entries.entries.find(e => e.kind === 'agentMessage')!.data).toMatchObject({imported: true});
  expect(entries.entries.find(e => e.kind === 'turnEnd')!.data).toMatchObject({startedAt: nativeAt, completedAt: nativeAt + 10000});
});
