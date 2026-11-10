import { afterEach, expect, it } from 'vitest';
import type { ServerEvent } from '../shared/api.js';
import { Client, issueConsoleKey, makeHarness, waitForEvent, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

it('adopts a native Goal turn while the preceding turn is still finalizing media', async () => {
  h = await makeHarness();
  const client = new Client(h.app);
  const { secret } = issueConsoleKey(h);
  expect((await client.post('/api/auth/key', { key: secret })).statusCode).toBe(200);
  const session = (await client.post('/api/sessions', { title: 'Goal handoff regression' })).json().session;
  const events: ServerEvent[] = [];
  h.runtime.turns.on('event', (sid, event) => { if (sid === session.id) events.push(event); });

  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const finishing = new Promise<void>((resolve) => { entered = resolve; });
  const original = h.runtime.workspace.scanMedia.bind(h.runtime.workspace);
  let first = true;
  h.runtime.workspace.scanMedia = async (...args: Parameters<typeof original>) => {
    if (first) { first = false; entered(); await gate; }
    return original(...args);
  };
  const initialDone = waitForEvent(h, session.id, 'turn_completed');
  try {
    expect((await client.post(`/api/sessions/${session.id}/turns`, { text: 'hello' })).statusCode).toBe(200);
    await finishing;
    expect((await client.post(`/api/sessions/${session.id}/goal`, { objective: 'autostart a bounded test step' })).statusCode).toBe(200);
    const deadline = Date.now() + 5000;
    while (!events.some((event) => event.type === 'turn_completed' && event.end.kind === 'auto') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(events.some((event) => event.type === 'turn_started' && event.kind === 'auto')).toBe(true);
    expect(events.some((event) => event.type === 'turn_completed' && event.end.kind === 'auto')).toBe(true);
  } finally {
    release();
    await initialDone;
  }
});

it('maps /goal pause and resume to native status changes without replacing the objective', async () => {
  h = await makeHarness();
  const client = new Client(h.app);
  const { secret } = issueConsoleKey(h);
  await client.post('/api/auth/key', { key: secret });
  const session = (await client.post('/api/sessions', { title: 'Goal lifecycle regression' })).json().session;
  const goal = await client.post(`/api/sessions/${session.id}/goal`, { objective: 'Keep the original objective', tokenBudget: 12345 });
  expect(goal.statusCode).toBe(200);
  for (const [command, status] of [['/goal pause', 'paused'], ['/goal resume', 'active']] as const) {
    const response = await client.post(`/api/sessions/${session.id}/command`, { command });
    expect(response.statusCode).toBe(200);
    expect(response.json().goal).toMatchObject({ objective: 'Keep the original objective', tokenBudget: 12345, status });
  }
});
