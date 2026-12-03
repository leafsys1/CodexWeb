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

const createSession = async (owner = client) => (await owner.post('/api/sessions', { title: 'Prompt recall' })).json().session;
function entry(sessionId: string, turnId: string, kind: string, data: unknown, requestId: string | null = turnId) {
  return h.runtime.sessions.addTranscript(sessionId, { turnId, requestId, kind, itemId: null, data });
}

it('pages submitted text in order, keeps original prompt text and skips automatic turns and duplicate echoes', async () => {
  const { id } = await createSession();
  const url = `/api/sessions/${id}/prompt-history`;
  const imported = entry(id, 'imported', 'userMessage', { item: { content: [
    { type: 'text', text: 'From an import' },
    { type: 'text', text: 'Second line\n\n[Attached files in the workspace: /fixture/download.txt]' },
    { type: 'localImage', path: '/fixture/picture.png' },
  ] } }, null);
  entry(id, 'imported', 'turnEnd', { status: 'completed' }, null);
  const ordinary = entry(id, 'normal', 'userMessage', { item: { content: [
    { type: 'text', text: 'Echo differs from the original prompt' },
  ] } });
  entry(id, 'normal', 'commandExecution', { item: { output: 'Tool result only' } });
  const steer = entry(id, 'normal', 'steer', { text: 'An additional instruction' });
  entry(id, 'normal', 'userMessage', { item: { content: [{ type: 'text', text: 'Duplicate steer echo' }] } });
  entry(id, 'normal', 'turnEnd', { kind: 'prompt', prompt: 'Original prompt\nSecond line' });
  entry(id, 'goal', 'userMessage', { item: { content: [{ type: 'text', text: 'Generated goal continuation' }] } });
  entry(id, 'goal', 'turnEnd', { kind: 'auto', prompt: 'Generated objective' });
  entry(id, 'compact', 'turnEnd', { kind: 'compact', prompt: 'Generated compaction label' });
  entry(id, 'legacy', 'turnEnd', { kind: 'prompt', prompt: 'Prompt without an echo' });

  expect((await client.get(url + '?limit=2')).json()).toEqual({
    prompts: ['Prompt without an echo', 'An additional instruction'], nextBefore: steer,
  });
  expect((await client.get(url + '?limit=1&before=' + steer)).json()).toEqual({
    prompts: ['Original prompt\nSecond line'], nextBefore: ordinary,
  });
  expect((await client.get(url + '?before=' + ordinary)).json()).toEqual({
    prompts: ['From an import\nSecond line'], nextBefore: null,
  });
  expect((await client.get(url + '?before=' + imported)).json()).toEqual({
    prompts: [], nextBefore: null,
  });
  h.runtime.sessions.deleteFromTurn(id, 'normal');
  expect((await client.get(url)).json()).toEqual({ prompts: ['From an import\nSecond line'], nextBefore: null });
});

it('enforces console authentication, session scope and valid pagination', async () => {
  const foreign = await createSession();
  const restricted = new Client(h.app);
  await restricted.post('/api/auth/key', { key: issueConsoleKey(h, 'Recall folder', { consoleAccess: 'folder' }).secret });
  const owner = await createSession(restricted);
  const url = `/api/sessions/${owner.id}/prompt-history`;
  expect((await restricted.get(`/api/sessions/${foreign.id}/prompt-history`)).statusCode).toBe(404);
  expect((await restricted.get(url)).json()).toEqual({ prompts: [], nextBefore: null });
  expect((await new Client(h.app).get(url)).statusCode).toBe(401);
  expect((await client.get(url + '?limit=101')).statusCode).toBe(400);
  expect((await client.get(url + '?before=0')).statusCode).toBe(400);
});
