import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

it('moves conversations across named folders without changing workspace or archive status', async () => {
  const h = harness = await makeHarness();
  const client = await signIn(h);
  const project = (await client.post('/api/projects', { name: 'One', path: 'one', mode: 'new' })).json().project;
  const main = (await client.post('/api/sessions', { title: 'First', projectId: project.id })).json().session;
  const archived = (await client.post('/api/sessions', { title: 'Second' })).json().session;
  await client.req('PATCH', `/api/sessions/${archived.id}`, { body: { archived: true } });
  const { secret } = issueConsoleKey(h, 'Scoped', { consoleAccess: 'folder' });
  const scoped = await signIn(h, new Client(h.app), { key: secret, admin: false });
  const otherOwner = await signIn(h);
  const first = randomUUID();
  const second = randomUUID();
  const move = (id: string, sessionIds: string[], name?: string) => client.req('PUT', `/api/session-collections/${id}/members`, {
    body: { sessionIds, name },
  });

  const rejected = await move(first, [main.id, 'missing'], 'Reading');
  expect(rejected.statusCode).toBe(404);
  expect((await client.get('/api/session-collections')).json().collections).toEqual([]);
  expect((await move(first, [main.id, archived.id], 'Reading')).statusCode).toBe(200);
  expect((await move(first, [main.id, archived.id], 'Reading')).statusCode).toBe(200);
  expect((await move(second, [main.id], 'Reading')).json().error.code).toBe('collection_name_exists');
  expect((await move(second, [main.id], 'Later')).statusCode).toBe(200);
  const folders = (await otherOwner.get('/api/session-collections')).json().collections;
  expect(folders.find((folder: { id: string }) => folder.id === first).sessions).toMatchObject([{ id: archived.id, archivedAt: expect.any(Number) }]);
  expect(folders.find((folder: { id: string }) => folder.id === second).sessions).toMatchObject([
    { id: main.id, cwd: main.cwd, workspacePath: 'one', archivedAt: null },
  ]);
  expect((await scoped.get('/api/session-collections')).json().collections).toEqual([]);
  expect((await scoped.req('PUT', `/api/session-collections/${first}/members`, { body: { name: 'Hidden', sessionIds: [main.id] } })).statusCode).toBe(404);
  await client.req('DELETE', `/api/session-collections/${second}`);
  expect((await client.get(`/api/sessions/${main.id}`)).json().session).toMatchObject({ id: main.id, workspacePath: 'one', archivedAt: null });
  await client.req('DELETE', `/api/session-collections/${first}/members/${archived.id}`);
  expect((await client.get('/api/session-collections')).json().collections).toEqual([{ id: first, name: 'Reading', sessions: [] }]);
  expect((await client.get(`/api/sessions/${archived.id}`)).json().session.archivedAt).toEqual(expect.any(Number));
});

it('archives and restores only explicit IDs while reporting a running selection', async () => {
  const h = harness = await makeHarness();
  const client = await signIn(h);
  const create = async () => (await client.post('/api/sessions', { title: 'Same title' })).json().session;
  const [first, second, running, untouched] = await Promise.all([create(), create(), create(), create()]);
  expect((await client.post(`/api/sessions/${running.id}/turns`, { text: 'approve' })).statusCode).toBe(200);
  const batch = (sessionIds: string[], archived: boolean) => client.post('/api/sessions/archive-batch', { sessionIds, archived });
  expect((await batch([first.id, 'missing'], true)).statusCode).toBe(404);
  const result = (await batch([first.id, second.id, first.id, running.id], true)).json();
  expect(result.sessions).toMatchObject([{ id: first.id, archivedAt: expect.any(Number) }, { id: second.id, archivedAt: expect.any(Number) }]);
  expect(result.failed).toEqual([{ id: running.id, code: 'turn_in_progress' }]);
  expect((await batch([second.id], false)).json().sessions).toMatchObject([{ id: second.id, archivedAt: null }]);
  expect(h.runtime.sessions.get(first.id)?.archived_at).not.toBeNull();
  expect(h.runtime.sessions.get(untouched.id)?.archived_at).toBeNull();
  expect(h.runtime.turns.isRunning(running.id)).toBe(true);
});
