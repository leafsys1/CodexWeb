import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, type Harness } from './helpers.js';
let h: Harness;
let c: Client;
beforeAll(async () => { h = await makeHarness(); c = new Client(h.app); await c.post('/api/auth/key', { key: issueConsoleKey(h).secret }); });
afterAll(async () => { await h?.close(); });
const session = async (client = c) => (await client.post('/api/sessions', { title: 'Outline' })).json().session;
function entry(sid: string, turnId: string | null, kind: string, data: unknown, requestId: string | null = turnId) {
  return h.runtime.sessions.addTranscript(sid, { turnId, requestId, kind, itemId: null, data });
}
it('projects actual Q&A and auto-turn excerpts, never tool output or full large bodies', async () => {
  const s = await session();
  const u = entry(s.id, 'normal', 'userMessage', { item: { type: 'userMessage', content: [{ type: 'text', text: 'Question <img src=x onerror=alert(1)>' }, { type: 'text', text: 'Second block' }] } });
  entry(s.id, 'normal', 'agentMessage', { item: { type: 'agentMessage', text: 'intermediate' } });
  entry(s.id, 'normal', 'commandExecution', { item: { output: 'private-tool-output'.repeat(100000) } });
  entry(s.id, 'normal', 'agentMessage', { item: { type: 'agentMessage', text: 'final '.repeat(100000) } });
  entry(s.id, 'normal', 'turnEnd', { kind: 'prompt', status: 'completed' });
  const auto = entry(s.id, 'goal', 'agentMessage', { item: { type: 'agentMessage', text: 'Goal result' } });
  entry(s.id, 'goal', 'turnEnd', { kind: 'auto', status: 'completed', prompt: '' });
  const fallback = entry(s.id, 'legacy', 'turnEnd', { kind: 'prompt', prompt: 'Legacy prompt' });
  const r = await c.get(`/api/sessions/${s.id}/outline`);
  expect(r.statusCode).toBe(200);
  expect(r.body.length).toBeLessThan(1800);
  expect(r.body).not.toContain('private-tool-output');
  expect(r.json().items).toEqual([
    expect.objectContaining({ entryId: u, prompt: 'Question <img src=x onerror=alert(1)> Second block', response: 'final '.repeat(50), kind: 'prompt' }),
    expect.objectContaining({ entryId: auto, prompt: '', response: 'Goal result', kind: 'auto' }),
    expect.objectContaining({ entryId: fallback, prompt: 'Legacy prompt' }),
  ]);
});
it('paginates every turn in a long history and jumps to unloaded old turns with bounded context', async () => {
  const s = await session(); const ids: number[] = [];
  for (let i = 0; i < 1105; i++) {
    ids.push(entry(s.id, `turn${i}`, 'agentMessage', { item: { type: 'agentMessage', text: `Automatic result ${i}` } }));
    entry(s.id, `turn${i}`, 'turnEnd', { kind: 'auto', status: 'completed' });
  }
  const seen: number[] = []; let cursor = 0;
  do {
    const r = (await c.get(`/api/sessions/${s.id}/outline?limit=500&after=${cursor}`)).json();
    seen.push(...r.items.map((item: { entryId: number }) => item.entryId)); cursor = r.nextCursor;
  } while (cursor);
  expect(seen).toEqual(ids);
  expect((await c.get(`/api/sessions/${s.id}/history?limit=300`)).json().entries.some((e: { id: number }) => e.id === ids[6])).toBe(false);
  const around = (await c.get(`/api/sessions/${s.id}/history?around=${ids[6]}&limit=300`)).json();
  expect(around.entries).toHaveLength(300);
  expect(around.entries.some((e: { id: number }) => e.id === ids[6])).toBe(true);
  expect(around.hasNewer).toBe(true);
});
it('refreshes the latest response and excludes rewound or deleted turns', async () => {
  const s = await session();
  entry(s.id, 'old', 'agentMessage', { item: { text: 'original' } });
  entry(s.id, 'new', 'agentMessage', { item: { text: 'new response' } });
  expect((await c.get(`/api/sessions/${s.id}/outline`)).json().items).toHaveLength(2);
  h.runtime.sessions.deleteFromTurn(s.id, 'new');
  entry(s.id, 'old', 'agentMessage', { item: { text: 'later final' } });
  expect((await c.get(`/api/sessions/${s.id}/outline`)).json().items).toEqual([expect.objectContaining({ response: 'later final' })]);
});
it('enforces session scope, authentication and cursor limits', async () => {
  const foreign = await session();
  const restricted = new Client(h.app);
  await restricted.post('/api/auth/key', { key: issueConsoleKey(h, 'Outline folder', { consoleAccess: 'folder' }).secret });
  const own = await session(restricted);
  expect((await restricted.get(`/api/sessions/${foreign.id}/outline`)).statusCode).toBe(404);
  expect((await restricted.get(`/api/sessions/${own.id}/outline`)).statusCode).toBe(200);
  const anon = new Client(h.app);
  expect((await anon.get(`/api/sessions/${own.id}/outline`)).statusCode).toBe(401);
  for (const query of ['limit=501', 'after=-1', 'after=foo', 'after=9007199254740992']) expect((await c.get(`/api/sessions/${own.id}/outline?${query}`)).statusCode).toBe(400);
});
it('keeps request-only and ungrouped legacy entries independently reachable', async () => {
  const s = await session();
  const first = entry(s.id, null, 'agentMessage', { item: { text: 'first' } }, 'request1');
  entry(s.id, null, 'turnEnd', { kind: 'auto' }, 'request1');
  const second = entry(s.id, null, 'agentMessage', { item: { text: 'second' } });
  expect((await c.get(`/api/sessions/${s.id}/outline`)).json().items.map((i: { entryId: number }) => i.entryId)).toEqual([first, second]);
});

it('confirms ended turns even when the visible context window excludes turnEnd', async () => {
  const s = await session();
  const old = entry(s.id, 'deep-goal', 'agentMessage', { item: { type: 'agentMessage', text: 'old Goal stage' } });
  for (let i = 0; i < 350; i++) entry(s.id, 'deep-goal', 'commandExecution', { item: { type: 'commandExecution', command: 'check', status: 'completed' } });
  entry(s.id, 'deep-goal', 'turnEnd', { kind: 'auto', status: 'interrupted' });
  entry(s.id, 'running-goal', 'agentMessage', { item: { type: 'agentMessage', text: 'still running' } });
  const context = (await c.get(`/api/sessions/${s.id}/history?around=${old}&limit=20`)).json();
  expect(context.entries.some((e: {kind: string}) => e.kind === 'turnEnd')).toBe(false);
  const index = (await c.get(`/api/sessions/${s.id}/outline`)).json();
  expect(index.items).toEqual([
    expect.objectContaining({ key: 't:deep-goal', ended: true }),
    expect.objectContaining({ key: 't:running-goal', ended: false }),
  ]);
});
