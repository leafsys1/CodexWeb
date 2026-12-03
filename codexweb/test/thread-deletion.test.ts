import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { RpcError } from '../server/codex/rpc.js';
import type { Thread } from '../shared/codex.js';
import { makeHarness, signIn, type Harness } from './helpers.js';

let harness: Harness | undefined;
let index: DatabaseSync | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  index?.close();
  index = undefined;
  await harness?.close();
  harness = undefined;
});

it('confirms exactly the active and archived native branches before deleting children first', async () => {
  const h = harness = await makeHarness();
  const browser = await signIn(h);
  const title = { title: 'Parent', titleAuto: false, cwd: h.workspace, deviceId: null };
  const root = h.runtime.sessions.create({ ...title, threadId: 'root' });
  const child = h.runtime.sessions.create({ ...title, threadId: 'child', forkedFrom: root.id });
  const workfile = path.join(h.workspace, 'report.txt');
  fs.writeFileSync(workfile, 'kept');

  const nativeHome = h.runtime.bridge.codexHome;
  fs.mkdirSync(path.join(nativeHome, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(nativeHome, 'archived_sessions'), { recursive: true });
  index = new DatabaseSync(path.join(nativeHome, 'state_5.sqlite'));
  index.exec('CREATE TABLE threads(id TEXT, cwd TEXT, archived INTEGER, rollout_path TEXT, creator_account_id TEXT)');
  const threads = new Map<string, Pick<Thread, 'id' | 'cwd' | 'status'>>();
  const thread = (id: string, ancestry: object = {}, archived = false) => {
    const file = path.join(nativeHome, archived ? 'archived_sessions' : 'sessions', id + '.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id, ...ancestry } }) + '\n');
    index!.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)').run(id, h.workspace, Number(archived), file, 'owner');
    threads.set(id, { id, cwd: h.workspace, status: { type: 'idle' } });
  };
  thread('root');
  thread('child', { forked_from_id: 'root' });
  thread('unrelated');
  thread('archived-agent', { history_base: { thread_id: 'child' } }, true);
  const removed: string[] = [];
  const native = h.runtime.bridge.request.bind(h.runtime.bridge);
  vi.spyOn(h.runtime.bridge, 'request').mockImplementation((method, ...args) => {
    const params = args[0] as { threadId?: string };
    if (method === 'thread/read') return Promise.resolve({ thread: threads.get(params.threadId!) });
    if (method === 'thread/delete') {
      removed.push(params.threadId!);
      return Promise.resolve({});
    }
    return native(method, ...args);
  });

  const url = '/api/sessions/' + root.id;
  const preview = async () => (await browser.get(url + '/delete-plan')).json();
  const remove = (token: string) => browser.req('DELETE', url + '?deleteThread=1&deletePlan=' + token);
  const plan = await preview();
  expect(plan).toMatchObject({ branches: 2, archivedBranches: 1 });

  thread('new-fork', { forked_from_id: 'root' });
  const stale = await remove(plan.token);
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error.code).toBe('thread_delete_plan_changed');
  expect(removed).toEqual([]);

  const latest = await preview();
  expect(latest).toMatchObject({ branches: 3, archivedBranches: 1 });
  threads.get('archived-agent')!.status.type = 'active';
  const busy = await remove(latest.token);
  expect(busy.statusCode).toBe(409);
  expect(busy.json().error.code).toBe('turn_in_progress');
  expect(removed).toEqual([]);

  threads.get('archived-agent')!.status.type = 'idle';
  expect((await remove(latest.token)).statusCode).toBe(200);
  expect(removed).toEqual(['archived-agent', 'child', 'new-fork', 'root']);
  expect(h.runtime.sessions.get(root.id)).toBeFalsy();
  expect(h.runtime.sessions.get(child.id)).toBeFalsy();
  expect(fs.readFileSync(workfile, 'utf8')).toBe('kept');
});

it('keeps the conversation visible and preserves its archive state if Codex rejects the operation', async () => {
  const h = harness = await makeHarness();
  const browser = await signIn(h);
  const row = h.runtime.sessions.create({ title: 'Native conversation', titleAuto: false, cwd: h.workspace, deviceId: null, threadId: 'native' });
  const base = '/api/sessions/' + row.id;
  const native = h.runtime.bridge.request.bind(h.runtime.bridge);
  let rejects = true;
  vi.spyOn(h.runtime.bridge, 'request').mockImplementation((method, ...args) => {
    if (method === 'thread/archive' || method === 'thread/unarchive') {
      return rejects ? Promise.reject(new RpcError(-32603, 'Archive unavailable')) : Promise.resolve({});
    }
    return native(method, ...args);
  });

  const archive = (archived: boolean) => browser.req('PATCH', base, { body: { archived } });
  expect((await archive(true)).statusCode).toBe(502);
  expect((await browser.req('DELETE', base + '?archiveThread=1')).statusCode).toBe(502);
  expect(h.runtime.sessions.get(row.id)?.archived_at).toBeNull();
  rejects = false;
  expect((await archive(true)).json().session.archivedAt).toBeTypeOf('number');
  rejects = true;
  expect((await archive(false)).statusCode).toBe(502);
  expect(h.runtime.sessions.get(row.id)?.archived_at).toBeTypeOf('number');
  rejects = false;
  expect((await archive(false)).json().session.archivedAt).toBeNull();

  h.runtime.bridge.emit('notification', 'thread/archived', { threadId: 'native' });
  expect(h.runtime.sessions.get(row.id)?.archived_at).toBeTypeOf('number');
  h.runtime.bridge.emit('notification', 'thread/unarchived', { threadId: 'native' });
  expect(h.runtime.sessions.get(row.id)?.archived_at).toBeNull();
});
