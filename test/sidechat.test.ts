import { expect, it, vi } from 'vitest';
import { Client, issueConsoleKey, makeHarness, signIn, waitForEvent } from './helpers.js';

it('samples an active Goal without steering, replacing, or interrupting its turn', async () => {
  const h = await makeHarness();
  try {
    const c = await signIn(h);
    const { session } = (await c.post('/api/sessions', { title: 'Sidechat' })).json();
    const url = `/api/sessions/${session.id}`;
    const started = waitForEvent(h, session.id, 'turn_started');
    const completed = waitForEvent(h, session.id, 'turn_completed');
    expect((await c.post(url + '/goal', { objective: 'Autostart a test goal' })).statusCode).toBe(200);
    await started;
    const parent = h.runtime.turns.snapshot(session.id)!;
    const rpc = vi.spyOn(h.runtime.bridge, 'request');
    const response = await c.post(url + '/sidechat', { question: 'What is done?' });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ answer: 'Sidechat reply: What is done?', sourceTurnId: parent.turnId });
    expect(rpc.mock.calls).toEqual([['thread/sample', expect.objectContaining({
      expectedTurnId: parent.turnId, allowInProgressTurn: true, interruptOnCancel: false, disableMcp: true,
    }), expect.any(Number)]]);
    expect(h.runtime.turns.snapshot(session.id)?.turnId).toBe(parent.turnId);
    expect((await c.get(url + '/goal')).json().goal.status).toBe('active');
    expect((await completed).event).toMatchObject({ end: { status: 'completed', kind: 'auto' } });
    const history = (await c.get(url + '/history')).json().entries;
    expect(JSON.stringify(history)).not.toContain('What is done?');
    expect(history.filter((entry: { kind: string }) => entry.kind === 'turnEnd')).toHaveLength(1);
    expect((await c.post(url + '/sidechat', { question: 'EMPTY_SIDECHAT' })).statusCode).toBe(502);
    expect((await c.post(url + '/sidechat', { question: 'Try again' })).statusCode).toBe(200);

    const scoped = await signIn(h, new Client(h.app), {
      key: issueConsoleKey(h, 'Capped', { maxSandbox: 'read-only', allowNetwork: false }).secret,
      admin: false,
    });
    expect((await scoped.post(url + '/sidechat', { question: 'What is done?' })).statusCode).toBe(403);
  } finally {
    await h.close();
  }
});
