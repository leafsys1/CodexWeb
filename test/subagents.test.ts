import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SubagentDetail, SubagentsResponse } from '../shared/api.js';
import type { Thread, Turn } from '../shared/codex.js';
import { Client, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

function nativeThread(id: string, parent: string, cwd: string, status: string, createdAt: number): Thread {
  return {
    id, cwd, preview: '', model: 'gpt-6.2-astra', reasoningEffort: 'high', name: null,
    agentNickname: 'NativeNickname', parentThreadId: parent, createdAt, updatedAt: createdAt,
    source: { subAgent: { thread_spawn: { parent_thread_id: parent, agent_path: '/root/' + id } } },
    cliVersion: '0.171.0', status: { type: status }, turns: [],
  };
}

function nativeTurn(id: string, status: Turn['status'], time: number, text: string): Turn {
  return { id, status, startedAt: time, completedAt: status === 'inProgress' ? null : time + 1, durationMs: 1000, error: null,
    items: [{ id: id + '-message', type: 'agentMessage', text, delivery: 'async', questions: [{ title: 'read only', options: null }] }] };
}

describe('native subagent browser', () => {
  let h: Harness;
  let c: Client;
  beforeAll(async () => {
    h = await makeHarness();
    const key = issueConsoleKey(h, 'Subagent folder', { consoleAccess: 'folder' });
    c = await signIn(h, new Client(h.app), { key: key.secret, admin: false });
  });
  afterAll(async () => h?.close());

  it('requires authorized native ancestry and workspace, and returns only read-only child detail', async () => {
    const parent = (await c.post('/api/sessions', { title: 'Parent' })).json().session;
    h.runtime.sessions.setThread(parent.id, 'root');
    const side = (await c.post('/api/sessions', { title: 'Side' })).json().session;
    h.runtime.sessions.setThread(side.id, 'side-root');
    const outsiderKey = issueConsoleKey(h, 'Other folder', { consoleAccess: 'folder' });
    const outsider = await signIn(h, new Client(h.app), { key: outsiderKey.secret, admin: false });
    const work = parent.cwd;
    const now = Math.floor(Date.now() / 1000);
    const symlink = path.join(work, 'outside-link');
    await fs.symlink(h.workspace, symlink);
    const children = [
      nativeThread('running', 'root', work, 'active', now),
      nativeThread('finished', 'root', work, 'notLoaded', now),
      nativeThread('nested', 'finished', work, 'idle', now),
      nativeThread('unrelated', 'some-other-root', work, 'idle', now),
      nativeThread('side-agent', 'side-root', side.cwd, 'active', now),
      nativeThread('outside', 'root', h.workspace, 'idle', now),
      nativeThread('symlink', 'root', symlink, 'active', now),
      nativeThread('nested-outside-parent', 'outside', work, 'active', now),
      { ...nativeThread('mismatch', 'root', work, 'active', now), parentThreadId: 'side-root' },
    ];
    const inherited = nativeTurn('inherited', 'completed', now, 'inherited from parent only');
    const childTurn = nativeTurn('work', 'completed', now + 1, 'child final result');
    const nestedTurn = nativeTurn('nested-turn', 'inProgress', now + 1, 'partial child work');
    const records = new Map<string, Turn[]>([
      ['root', [inherited]], ['finished', [childTurn, inherited]], ['nested', [nestedTurn, childTurn]],
    ]);
    h.runtime.sessions.addTranscript(parent.id, { kind: 'subAgentActivity', requestId: null, turnId: 'root-turn', itemId: 'native-activity',
      data: { item: { id: 'native-activity', type: 'subAgentActivity', agentThreadId: 'finished', kind: 'completed' } } }, (now + 1) * 1000);
    const request = h.runtime.bridge.request.bind(h.runtime.bridge);
    const native = vi.spyOn(h.runtime.bridge, 'request').mockImplementation(async (method, parameters, timeout) => {
      const p = parameters as { ancestorThreadId: string; archived: boolean; threadId: string; limit: number; includedThreadIds?: string[] };
      if (method === 'thread/list' && p.ancestorThreadId) {
        // Intentionally ignore the ancestor filter: the console must still reject
        // unrelated, unverified, or outside-scope native metadata.
        return { data: p.archived ? [] : children.filter(t => !p.includedThreadIds || p.includedThreadIds.includes(t.id)), nextCursor: null } as never;
      }
      if (method === 'thread/turns/list') return { data: (records.get(p.threadId) ?? []).slice(0, p.limit), nextCursor: null } as never;
      return request(method, parameters, timeout) as never;
    });
    try {
      const base = `/api/sessions/${parent.id}/subagents`;
      expect((await c.get(base + '?summary=1')).json()).toEqual({ agents: [], count: 3, truncated: false });
      const list = (await c.get(base)).json() as SubagentsResponse;
      expect(list.agents.map(a => a.id).sort()).toEqual(['finished', 'nested', 'running']);
      expect(list.agents.find(a => a.id === 'finished')).toMatchObject({ name: 'finished', status: 'completed', model: 'gpt-6.2-astra', depth: 1 });
      expect(list.agents.find(a => a.id === 'running')).toMatchObject({ status: 'running', parentId: 'root' });
      expect(list.agents.find(a => a.id === 'nested')).toMatchObject({ status: 'idle', depth: 2 });
      expect(list.agents[0]?.workspacePath).toBe(parent.workspacePath);
      const nestedLookups = () => native.mock.calls.filter(([method, p]) => method === 'thread/turns/list' && (p as { threadId: string }).threadId === 'nested').length;
      const before = nestedLookups();
      await c.get(base);
      expect(nestedLookups()).toBe(before); // Cached statuses do not repeatedly scan native history.
      expect((await outsider.get(base)).statusCode).toBe(404);
      expect((await outsider.get(base + '/finished')).statusCode).toBe(404);
      for (const id of ['unrelated', 'side-agent', 'outside', 'symlink', 'mismatch', 'nested-outside-parent', 'root']) {
        expect((await c.get(base + '/' + id)).statusCode).toBe(404);
      }
      const sideList = (await c.get(`/api/sessions/${side.id}/subagents`)).json() as SubagentsResponse;
      expect(sideList.agents.map(a => a.id)).toEqual(['side-agent']);
      const response = await c.get(base + '/finished');
      expect(response.statusCode, response.body).toBe(200);
      const detail = response.json() as SubagentDetail;
      expect(detail.entries.map(e => e.kind)).toEqual(['agentMessage', 'turnEnd']);
      expect(detail.entries[0]?.data.item).toMatchObject({ text: 'child final result', delivery: null });
      expect(detail.entries[0]?.createdAt).toBe((now + 1) * 1000);
      expect(detail.entries[1]?.data.status).toBe('completed');
      expect((await c.get(base + '/finished')).json().entries.map((e: { id: number }) => e.id)).toEqual(detail.entries.map(e => e.id));
      const partial = (await c.get(base + '/nested')).json() as SubagentDetail;
      expect(partial.entries.map(e => e.kind)).toEqual(['agentMessage']);
      expect(partial.entries[0]?.data.item.text).toBe('partial child work');
      expect(native.mock.calls.filter(([method]) => method === 'thread/resume' || method === 'turn/start' || method === 'thread/fork')).toHaveLength(0);
    } finally { native.mockRestore(); }
  });
});
