import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, type Harness } from './helpers.js';

let h: Harness;
let client: Client;
beforeAll(async () => {
  h = await makeHarness();
  client = new Client(h.app);
  await client.post('/api/auth/key', { key: issueConsoleKey(h).secret });
});
afterAll(async () => { await h?.close(); });

async function session(title: string, c = client) {
  return (await c.post('/api/sessions', { title })).json().session;
}
function message(sid: string, text: string, user = false) {
  return h.runtime.sessions.addTranscript(sid, { requestId: null, turnId: null, itemId: null,
    kind: user ? 'userMessage' : 'agentMessage', data: { item: user ? { type: 'userMessage', content: [{ type: 'text', text }] } : { type: 'agentMessage', text } } });
}

it('finds literal case-insensitive message text and bounded context snippets, excluding metadata-only hits', async () => {
  const s = await session('Search examples');
  const a = message(s.id, 'prefix '.repeat(80) + 'ENGram sample <script>alert(1)</script> ' + 'suffix '.repeat(80));
  const u = message(s.id, 'a user asks about engram', true);
  h.runtime.sessions.addTranscript(s.id, { requestId: null, turnId: null, itemId: null, kind: 'agentMessage',
    data: { item: { type: 'agentMessage', id: 'engram-only-in-metadata', text: 'unrelated message' } } });
  const response = await client.get('/api/sessions/search?q=engram');
  expect(response.statusCode).toBe(200);
  const result = response.json();
  expect(result.matches.map((m: { entryId: number }) => m.entryId)).toEqual([u, a]);
  expect(result.matches[0]).toMatchObject({ sessionId: s.id, sessionTitle: s.title, role: 'user' });
  expect(result.matches[1].snippet).toContain('ENGram');
  expect(result.matches[1].snippet.length).toBeLessThan(200);
  expect(result.matches[1].snippet).toContain('<script>'); // Text, never trusted HTML.
  const literal = message(s.id, 'literal %_\\ marker');
  expect((await client.get('/api/sessions/search?q=%25_%5C')).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([literal]);
});

it('paginates message results without duplicates and separates active and archived sessions', async () => {
  const active = await session('Active search');
  const archived = await session('Archived search');
  const old = message(active.id, 'pagination-probe oldest');
  const newer = message(active.id, 'pagination-probe newest');
  const hidden = message(archived.id, 'pagination-probe archived');
  h.runtime.sessions.setArchived(archived.id, true);
  const first = (await client.get('/api/sessions/search?q=pagination-probe&limit=1')).json();
  expect(first.matches[0].entryId).toBe(newer);
  const second = (await client.get(`/api/sessions/search?q=pagination-probe&limit=1&before=${first.nextCursor}`)).json();
  expect(second.matches[0].entryId).toBe(old);
  expect(second.nextCursor).toBeNull();
  expect((await client.get('/api/sessions/search?q=pagination-probe&archived=1')).json().matches[0].entryId).toBe(hidden);
});

it('loads a bounded window around an old hit and continues in both directions', async () => {
  const s = await session('Long transcript');
  const ids = Array.from({ length: 1001 }, (_, i) => message(s.id, `long-message-${i}`));
  expect((await client.get(`/api/sessions/${s.id}/history?limit=20`)).json().entries.some((e: { id: number }) => e.id === ids[30])).toBe(false);
  const around = (await client.get(`/api/sessions/${s.id}/history?around=${ids[30]}&limit=20`)).json();
  expect(around.entries).toHaveLength(20);
  expect(around.entries.some((e: { id: number }) => e.id === ids[30])).toBe(true);
  expect(around).toMatchObject({ hasMore: true, hasNewer: true });
  expect(around.latestId).toBe(ids[1000]);
  const before = (await client.get(`/api/sessions/${s.id}/history?before=${around.entries[0].id}&limit=20`)).json();
  expect(before.entries.at(-1).id).toBeLessThan(around.entries[0].id);
  const after = (await client.get(`/api/sessions/${s.id}/history?after=${around.entries.at(-1).id}&limit=20`)).json();
  expect(after.entries[0].id).toBeGreaterThan(around.entries.at(-1).id);
  expect((await client.get(`/api/sessions/${s.id}/history?around=${ids[1000]}&limit=20`)).json().hasNewer).toBe(false);
  expect((await client.get(`/api/sessions/${s.id}/history?around=${ids[0]}&limit=20`)).json().hasMore).toBe(false);
  const added = message(s.id, 'new completion while reading old context');
  expect((await client.get(`/api/sessions/${s.id}/history?around=${ids[30]}&limit=20`)).json().latestId).toBe(added);
});

it('enforces folder-key visibility and refuses cross-session anchors and mixed cursors', async () => {
  const foreign = await session('Owner search');
  const foreignId = message(foreign.id, 'private-visibility-probe');
  const key = issueConsoleKey(h, 'Folder search', { consoleAccess: 'folder' });
  const restricted = new Client(h.app);
  expect((await restricted.post('/api/auth/key', { key: key.secret })).statusCode).toBe(200);
  const own = await session('Own search', restricted);
  const ownId = message(own.id, 'private-visibility-probe');
  expect((await restricted.get('/api/sessions/search?q=private-visibility-probe')).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([ownId]);
  expect((await restricted.get(`/api/sessions/${foreign.id}/history?around=${foreignId}`)).statusCode).toBe(404);
  expect((await restricted.get(`/api/sessions/${own.id}/history?around=${foreignId}`)).statusCode).toBe(404);
  expect((await client.get(`/api/sessions/${own.id}/history?around=${ownId}&before=${ownId}`)).statusCode).toBe(400);
  expect((await client.get('/api/sessions/search?q=%20')).statusCode).toBe(400);
  expect((await client.get('/api/sessions/search?q=a&limit=999')).statusCode).toBe(400);
});

it('handles CJK, 1-2 char substrings, FTS operators, updates, deletes, rewind, and legacy backfill cleanly', async () => {
  const s = await session('中文与索引测试');
  const cnId = message(s.id, '我们开启了双核协作任务并验证 KV 缓存与 "quoted" OR NOT (语法)');
  const toolId = h.runtime.sessions.addTranscript(s.id, {
    requestId: null,
    turnId: 'turn-1',
    itemId: 'tool-1',
    kind: 'commandExecution',
    data: { item: { type: 'commandExecution', aggregatedOutput: 'should-not-match-tool-noise-token-999' } },
  });
  expect(toolId).toBeGreaterThan(0);

  expect((await client.get(`/api/sessions/search?q=${encodeURIComponent('双核协作')}`)).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([cnId]);
  expect((await client.get(`/api/sessions/search?q=${encodeURIComponent('"quoted" OR NOT')}`)).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([cnId]);
  expect((await client.get(`/api/sessions/search?q=${encodeURIComponent('双核')}`)).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([cnId]);
  expect((await client.get(`/api/sessions/search?q=${encodeURIComponent('KV')}`)).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([cnId]);
  expect((await client.get(`/api/sessions?q=${encodeURIComponent('双核协作')}`)).json().sessions.map((r: { id: string }) => r.id)).toContain(s.id);
  expect((await client.get('/api/sessions?q=should-not-match-tool-noise-token-999')).json().sessions).toHaveLength(0);

  h.runtime.sessions.updateTranscriptData(cnId, { item: { type: 'agentMessage', text: '更新后的唯一新词 refreshed_fts_marker' } });
  expect((await client.get(`/api/sessions/search?q=${encodeURIComponent('双核协作')}`)).json().matches).toHaveLength(0);
  expect((await client.get('/api/sessions/search?q=refreshed_fts_marker')).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([cnId]);

  const rewindId = h.runtime.sessions.addTranscript(s.id, {
    requestId: null,
    turnId: 'turn-rewind',
    itemId: 'msg-rewind',
    kind: 'agentMessage',
    data: { item: { type: 'agentMessage', text: 'rewind_target_token_abc' } },
  });
  expect((await client.get('/api/sessions/search?q=rewind_target_token_abc')).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([rewindId]);
  h.runtime.sessions.deleteFromTurn(s.id, 'turn-rewind');
  expect((await client.get('/api/sessions/search?q=rewind_target_token_abc')).json().matches).toHaveLength(0);

  const legacySession = await session('Legacy backfill');
  const legacyId = h.runtime.db.run(
    'INSERT INTO transcript (session_id, request_id, turn_id, item_id, kind, data, created_at) VALUES (?, NULL, NULL, NULL, ?, ?, ?)',
    legacySession.id,
    'userMessage',
    JSON.stringify({ item: { type: 'userMessage', content: [{ type: 'text', text: '历史老库回填验证 legacy_backfill_needle' }] } }),
    Date.now(),
  ).lastInsertRowid;
  expect((await client.get('/api/sessions/search?q=legacy_backfill_needle')).json().matches).toHaveLength(0);
  h.runtime.db.run("DELETE FROM settings WHERE key = 'search_index_v1_cursor'");
  const { SearchService } = await import('../server/services/searchService.js');
  const backfiller = new SearchService(h.runtime.db, h.runtime.sessions, { backfillChunkSize: 50, backfillYieldMs: 0 });
  backfiller.startBackfill(0);
  await backfiller.waitForBackfill();
  expect(backfiller.backfillComplete).toBe(true);
  await backfiller.close();
  expect((await client.get('/api/sessions/search?q=legacy_backfill_needle')).json().matches.map((m: { entryId: number }) => m.entryId)).toEqual([legacyId]);

  expect(h.runtime.sessions.delete(s.id)).toBe(true);
  expect(h.runtime.sessions.delete(legacySession.id)).toBe(true);
  expect(() => h.runtime.db.raw.exec("INSERT INTO transcript_messages_fts(transcript_messages_fts) VALUES('integrity-check')")).not.toThrow();
});
