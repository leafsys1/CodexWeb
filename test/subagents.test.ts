import { expect, it, vi } from 'vitest';
import type { SubagentsResponse } from '../shared/api.js';
import type { Thread, Turn } from '../shared/codex.js';
import { Client, issueConsoleKey, makeHarness, signIn } from './helpers.js';

it('lists authorized descendants, reports native status and exposes only bounded read-only child history', async () => {
  const h = await makeHarness();
  try {
    const c = await signIn(h);
    const session = (await c.post('/api/sessions', { title: 'Parent' })).json().session;
    const base = `/api/sessions/${session.id}`;
    expect((await c.post(base + '/goal', { objective: 'Prepare fixture parent' })).statusCode).toBe(200);
    const parentId = h.runtime.sessions.get(session.id)!.thread_id!;
    const now = Math.floor(Date.now() / 1000);
    const thread = (id: string, parentThreadId: string, status: string, cwd = session.cwd, overrides = {}): Thread => ({
      id, name: id, cwd, model: 'gpt-fake-mini', reasoningEffort: 'low', createdAt: now - 40, updatedAt: now,
      source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId } } },
      parentThreadId, status: { type: status }, turns: [], preview: '', cliVersion: '0.170.0', ...overrides,
    });
    const running = thread('running-child', parentId, 'active');
    const archived = thread('completed-child', parentId, 'notLoaded');
    const nested = thread('nested-child', running.id, 'notLoaded');
    const outside = thread('outside-child', parentId, 'idle', '/etc');
    const hiddenNested = thread('hidden-nested', outside.id, 'active');
    const unrelated = thread('unrelated-child', 'other-parent', 'active');
    const conflicting = thread('inconsistent-child', parentId, 'active', session.cwd, { parentThreadId: 'different-parent' });
    const done: Turn = {
      id: 'child-turn', startedAt: now - 25, completedAt: now - 2, durationMs: 23000, status: 'completed', error: null,
      items: [
        { type: 'agentMessage', id: 'answer', text: 'The child finished.', phase: 'final_answer', delivery: 'async', questions: [{ title: 'A question' }] },
        { type: 'commandExecution', id: 'cmd', status: 'completed', command: 'echo fixture', aggregatedOutput: 'a'.repeat(50000) },
      ],
    };
    const inherited: Turn = { ...done, id: 'parent-turn', startedAt: now, items: [{ type: 'agentMessage', id: 'private', text: 'PARENT_CONTEXT' }] };
    const original = h.runtime.bridge.request.bind(h.runtime.bridge);
    const rpc = vi.spyOn(h.runtime.bridge, 'request').mockImplementation(async (method, params, timeout) => {
      const args = params as { archived?: boolean; threadId?: string; ancestorThreadId?: string; itemsView?: string };
      if (method === 'thread/list' && args.ancestorThreadId === parentId) return {
        data: args.archived ? [archived] : [running, nested, outside, hiddenNested, unrelated, conflicting], nextCursor: null,
      };
      if (method === 'thread/turns/list') {
        if (args.threadId === archived.id) return { data: args.itemsView === 'full' ? [done, inherited] : [done], nextCursor: null };
        if (args.threadId === parentId) return { data: [inherited], nextCursor: null };
        if (args.threadId === nested.id) return { data: [{ ...done, status: 'inProgress' }], nextCursor: null };
      }
      return original(method, params, timeout);
    });
    const summary = (await c.get(base + '/subagents?summary=1')).json();
    expect(summary).toEqual({ agents: [], count: 3, truncated: false });
    expect(rpc.mock.calls.every(([method]) => method === 'thread/list')).toBe(true);
    const list = (await c.get(base + '/subagents')).json() as SubagentsResponse;
    expect(list.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: running.id, status: 'running' }),
      expect.objectContaining({ id: archived.id, status: 'completed', model: 'gpt-fake-mini', effort: 'low' }),
      expect.objectContaining({ id: nested.id, status: 'unknown', depth: 2 }),
    ]));
    const res = await c.get(base + '/subagents/completed-child');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain('PARENT_CONTEXT');
    const detail = res.json();
    expect(detail.entries.find((entry: { kind: string }) => entry.kind === 'agentMessage').data.item)
      .toMatchObject({ text: 'The child finished.', delivery: null, questions: null });
    expect(detail.entries.find((entry: { kind: string }) => entry.kind === 'commandExecution').data.item.aggregatedOutput.length).toBeLessThan(17000);
    for (const id of [parentId, unrelated.id, hiddenNested.id, conflicting.id]) {
      expect((await c.get(base + '/subagents/' + id)).statusCode).toBe(404);
    }
    expect(rpc.mock.calls.every(([method]) => method === 'thread/list' || method === 'thread/turns/list')).toBe(true);

    const other = await signIn(h, new Client(h.app), {
      key: issueConsoleKey(h, 'Isolated key', { consoleAccess: 'folder' }).secret, admin: false,
    });
    expect((await other.get(base + '/subagents')).statusCode).toBe(404);
  } finally {
    await h.close();
  }
});
