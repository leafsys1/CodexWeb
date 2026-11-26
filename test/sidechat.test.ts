import { expect, it, vi } from 'vitest';
import { Client, issueConsoleKey, makeHarness, multipart, signIn, waitForEvent } from './helpers.js';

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

it('sends an uploaded report and image to the selected model on an isolated child thread', async () => {
  const h = await makeHarness();
  try {
    const c = await signIn(h);
    const { session } = (await c.post('/api/sessions', { title: 'Sidechat attachments' })).json();
    const url = `/api/sessions/${session.id}`;
    const waiting = waitForEvent(h, session.id, 'approval_requested');
    expect((await c.post(url + '/turns', { text: 'please approve our parent work', model: 'gpt-fake-mini' })).statusCode).toBe(200);
    await waiting;
    const parent = h.runtime.sessions.get(session.id)!;
    const parentTurn = h.runtime.turns.snapshot(session.id)!.turnId;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vj0AAAAASUVORK5CYII=', 'base64');
    const upload = multipart([
      { name: 'report.txt', content: Buffer.from('REPORT_EVIDENCE_42') },
      { name: 'snapshot.png', content: png, type: 'image/png' },
    ]);
    const uploaded = await c.req('POST', `/api/files/upload?path=${encodeURIComponent(session.workspacePath + '/uploads/sidechat/' + session.id)}&session=${session.id}`, upload);
    expect(uploaded.statusCode, uploaded.body).toBe(200);
    const attachments = uploaded.json().files.map((file: { path: string }) => file.path);
    expect((await c.post(url + '/sidechat', { question: 'Analyze the files', model: 'gpt-fake-mini', attachments })).statusCode).toBe(400);
    expect((await c.post(url + '/sidechat', { question: 'Invalid model', model: 'gpt-fake-hidden' })).statusCode).toBe(400);

    const rpc = vi.spyOn(h.runtime.bridge, 'request');
    const response = await c.post(url + '/sidechat', { question: '', model: 'gpt-fake-1', attachments });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().answer).toContain('REPORT_EVIDENCE_42');
    expect(response.json().sourceTurnId).toBe(parentTurn);
    const calls = rpc.mock.calls as [string, any][];
    const fork = calls.find(([method]) => method === 'thread/fork')?.[1];
    const start = calls.find(([method]) => method === 'turn/start')?.[1];
    expect(fork).toMatchObject({ threadId: parent.thread_id, ephemeral: true, model: 'gpt-fake-1', sandbox: 'read-only' });
    expect(start).toMatchObject({
      model: 'gpt-fake-1', environments: [],
      input: [
        expect.objectContaining({ type: 'text', text: expect.stringContaining('Summarize the attached material') }),
        expect.objectContaining({ type: 'text', text: expect.stringContaining('REPORT_EVIDENCE_42') }),
        { type: 'image', url: 'data:image/png;base64,' + png.toString('base64') },
      ],
    });
    expect(start.threadId).not.toBe(parent.thread_id);
    expect(calls.find(([method]) => method === 'thread/unsubscribe')?.[1]).toEqual({ threadId: start.threadId });
    expect(calls.some(([method]) => method === 'turn/steer' || method === 'turn/interrupt')).toBe(false);
    expect(h.runtime.turns.snapshot(session.id)?.turnId).toBe(parentTurn);
    expect(h.runtime.sessions.get(session.id)?.model).toBe('gpt-fake-mini');
    expect((await c.get(url + '/history')).body).not.toContain('REPORT_EVIDENCE_42');
    expect((await c.get('/api/sessions')).json().sessions).toHaveLength(1);
  } finally {
    await h.close();
  }
});
