import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RpcError } from '../server/codex/rpc.js';
import type { SessionInfo } from '../shared/api.js';
import { Client, issueConsoleKey, makeHarness, signIn, waitForEvent, type Harness } from './helpers.js';

describe('side chats', () => {
  let h: Harness;
  let c: Client;
  beforeAll(async () => {
    h = await makeHarness();
    c = await signIn(h);
  });
  afterAll(async () => { await h?.close(); });

  async function open(parent: string, body = {}, client = c): Promise<SessionInfo> {
    const res = await client.post(`/api/sessions/${parent}/side-chat`, body);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().session;
  }

  async function send(id: string, text: string) {
    const completed = waitForEvent(h, id, 'turn_completed');
    const res = await c.post(`/api/sessions/${id}/turns`, { text });
    expect(res.statusCode, res.body).toBe(200);
    await completed;
  }

  it('snapshots a busy conversation and keeps the side transcript separate, including after a sync', async () => {
    const parent = (await c.post('/api/sessions', { title: 'main' })).json().session;
    await send(parent.id, 'context before opening');
    await send(parent.id, 'another context message');
    const ask = waitForEvent(h, parent.id, 'approval_requested');
    await c.post(`/api/sessions/${parent.id}/turns`, { text: 'please approve this' });
    const [side, repeated] = await Promise.all([open(parent.id), open(parent.id)]);
    await ask;
    expect(side.id).toBe(repeated.id);
    expect(side).toMatchObject({ sideChatParentId: parent.id, cwd: parent.cwd });
    const childThread = await h.runtime.bridge.request<{ thread: { turns: unknown[] } }>('thread/read', {
      threadId: side.threadId, includeTurns: true,
    });
    expect(JSON.stringify(childThread.thread.turns)).toContain('another context message');
    expect(JSON.stringify(childThread.thread.turns)).toContain('please approve this');
    expect((await c.post(`/api/sessions/${side.id}/sync`)).json().imported).toBe(0);
    expect((await c.get(`/api/sessions/${side.id}/history`)).json().entries).toEqual([]);
    const sideAsk = waitForEvent(h, side.id, 'approval_requested');
    const sideDone = waitForEvent(h, side.id, 'turn_completed');
    const started = await c.post(`/api/sessions/${side.id}/turns`, { text: 'please approve this side-only response' });
    expect(started.statusCode).toBe(200);
    const { event } = await sideAsk;
    if (event.type !== 'approval_requested') throw new Error('Expected a side-chat approval');
    const correction = 'use the alternate side calculation';
    const steered = await c.post(`/api/sessions/${side.id}/steer`, { text: correction });
    expect(steered.statusCode).toBe(200);
    expect(steered.json().turnId).toBe(started.json().turnId);
    expect((await c.get(`/api/sessions/${side.id}/queue`)).json().queue).toEqual([]);
    await c.post(`/api/approvals/${event.approval.id}`, { decision: 'accept' });
    await sideDone;
    expect((await c.get(`/api/sessions/${parent.id}`)).json().session.running).toBe(true);
    const parentHistory = (await c.get(`/api/sessions/${parent.id}/history`)).body;
    expect(parentHistory).not.toContain('side-only response');
    expect(parentHistory).not.toContain(correction);
    const childHistory = (await c.get(`/api/sessions/${side.id}/history`)).body;
    expect(childHistory).toContain('side-only response');
    expect(childHistory).toContain(`Steered with: ${correction}`);
    expect(childHistory).not.toContain('context before opening');
    expect((await c.get('/api/sessions?q=side-only')).json().sessions).toEqual([]);
    expect((await c.get('/api/sessions/search?q=side-only')).json().matches).toEqual([]);
    expect((await c.post(`/api/sessions/${side.id}/side-chat`)).statusCode).toBe(400);
    const stopped = waitForEvent(h, parent.id, 'turn_completed');
    await c.post(`/api/sessions/${parent.id}/interrupt`);
    await stopped;
    await send(parent.id, 'later context');
    const body = { newChatId: randomUUID() };
    const [fresh, retry] = await Promise.all([open(parent.id, body), open(parent.id, body)]);
    expect(fresh.id).not.toBe(side.id);
    expect(retry.id).toBe(fresh.id);
    expect((await open(parent.id)).id).toBe(fresh.id);
    expect((await c.get(`/api/sessions/${parent.id}/side-chats`)).json().sessions.map((s: SessionInfo) => s.id)).toEqual([fresh.id, side.id]);
    const snapshot = await h.runtime.bridge.request('thread/read', { threadId: fresh.threadId, includeTurns: true });
    expect(JSON.stringify(snapshot)).toContain('later context');
    expect(JSON.stringify(snapshot)).not.toContain('side-only response');
  });

  it('deletes only the selected side thread and keeps the tab on a native failure', async () => {
    const parent = (await c.post('/api/sessions', { title: 'close a tab' })).json().session;
    await send(parent.id, 'parent history');
    const tab = await open(parent.id);
    const sibling = await open(parent.id, { newChatId: randomUUID() });
    const url = `/api/sessions/${tab.id}`;
    const close = `${url}?deleteThread=1&sideChatParentId=${parent.id}`;
    const other = await signIn(h, new Client(h.app), { admin: false });
    expect((await other.req('DELETE', close)).statusCode).toBe(404);
    expect((await c.req('DELETE', `${url}?deleteThread=1&sideChatParentId=${sibling.id}`)).statusCode).toBe(404);

    const waiting = waitForEvent(h, tab.id, 'approval_requested');
    await c.post(url + '/turns', { text: 'please approve this' });
    const { event } = await waiting;
    expect((await c.req('DELETE', close)).statusCode).toBe(409);
    if (event.type !== 'approval_requested') throw new Error('Expected approval');
    const done = waitForEvent(h, tab.id, 'turn_completed');
    await c.post(`/api/approvals/${event.approval.id}`, { decision: 'accept' });
    await done;

    const native = vi.spyOn(h.runtime.bridge, 'request');
    try {
      native.mockRejectedValueOnce(new RpcError(-32099, 'connection lost'));
      expect((await c.req('DELETE', close)).statusCode).toBe(502);
      expect((await c.get(url)).statusCode).toBe(200);
      // A lost response can also mean the first deletion succeeded in Codex.
      await h.runtime.bridge.request('thread/delete', { threadId: tab.threadId });
      native.mockRejectedValueOnce(new RpcError(-32600, `no rollout found for thread id ${tab.threadId}`));
      expect((await c.req('DELETE', close)).statusCode).toBe(200);
      expect(native.mock.calls.filter(([method]) => method === 'thread/delete').every(([, params]) => params.threadId === tab.threadId)).toBe(true);
    } finally { native.mockRestore(); }
    expect((await c.get(url)).statusCode).toBe(404);
    expect((await c.get(`/api/sessions/${parent.id}/side-chats`)).json().sessions.map((child: SessionInfo) => child.id)).toEqual([sibling.id]);
    await send(sibling.id, 'sibling continues');
    expect((await c.get(`/api/sessions/${parent.id}/history`)).body).toContain('parent history');
  });

  it('cannot start a prompt prepared before its empty tab was deleted', async () => {
    const parent = (await c.post('/api/sessions', { title: 'close during preparation' })).json().session;
    const tab = await open(parent.id);
    const preparing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const warm = vi.spyOn(h.runtime.ops, 'warm').mockImplementationOnce(async () => { preparing.resolve(); await resume.promise; });
    const native = vi.spyOn(h.runtime.bridge, 'request');
    const prompt = c.post(`/api/sessions/${tab.id}/turns`, { text: 'late preparation' });
    try {
      await preparing.promise;
      expect((await c.req('DELETE', `/api/sessions/${tab.id}?deleteThread=1&sideChatParentId=${parent.id}`)).statusCode).toBe(200);
      resume.resolve();
      expect((await prompt).statusCode).toBe(404);
      expect(native.mock.calls.some(([method]) => method === 'thread/start')).toBe(false);
    } finally { resume.resolve(); warm.mockRestore(); native.mockRestore(); }
  });

  it('keeps side chats for separate keys distinct and honors workspace access', async () => {
    const main = (await c.post('/api/sessions', { title: 'empty parent' })).json().session;
    const first = await open(main.id);
    expect(first.threadId).toBeNull();
    const otherKey = issueConsoleKey(h, 'Other device');
    const other = await signIn(h, new Client(h.app), { key: otherKey.secret, admin: false });
    const second = await open(main.id, {}, other);
    expect(second.id).not.toBe(first.id);
    expect(second.apiKey?.id).toBe(otherKey.key.id);
    expect((await other.get(`/api/sessions/${main.id}/side-chats`)).json().sessions.map((s: SessionInfo) => s.id)).toEqual([second.id]);
    const folderKey = issueConsoleKey(h, 'Folder', { consoleAccess: 'folder' });
    const folder = await signIn(h, new Client(h.app), { key: folderKey.secret, admin: false });
    expect((await folder.post(`/api/sessions/${main.id}/side-chat`)).statusCode).toBe(404);
    expect((await folder.get(`/api/sessions/${main.id}/side-chats`)).statusCode).toBe(404);
    expect((await folder.get(`/api/sessions/${second.id}/history`)).statusCode).toBe(404);
    // Removing only the parent keeps existing side chats accessible to their owners.
    expect((await c.req('DELETE', `/api/sessions/${main.id}`)).statusCode).toBe(200);
    expect((await other.get(`/api/sessions/${second.id}`)).json().session.sideChatParentId).toBeNull();
    expect((await other.get('/api/sessions')).json().sessions.map((s: SessionInfo) => s.id)).toContain(second.id);
  });
});
