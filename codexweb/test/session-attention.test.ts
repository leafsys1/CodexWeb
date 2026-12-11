import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, signIn } from './helpers.js';

it('keeps attention labels on the selected session through organizing and archiving', async () => {
  const h = await makeHarness();
  try {
    const client = await signIn(h);
    const otherDevice = await signIn(h);
    const create = async () => (await client.post('/api/sessions', { title: 'Same title' })).json().session;
    const [session, other] = await Promise.all([create(), create()]);
    const url = `/api/sessions/${session.id}`;
    const label = (attentionLabel: unknown) => client.req('PATCH', url, { body: { attentionLabel } });
    expect((await label({ emoji: '🔥⭐' })).statusCode).toBe(400);
    expect((await label({ emoji: 'abc' })).statusCode).toBe(400);
    expect((await label({ emoji: ' 👩🏽‍💻 ', text: '  等待复核  ' })).json().session).toMatchObject({
      attentionLabel: { emoji: '👩🏽‍💻', text: '等待复核' },
      updatedAt: session.updatedAt,
    });
    const folder = await client.req('PUT', `/api/session-collections/${randomUUID()}/members`, {
      body: { name: 'Review', sessionIds: [session.id] },
    });
    expect(folder.json().collections[0].sessions[0].attentionLabel.emoji).toBe('👩🏽‍💻');
    await client.req('PATCH', url, { body: { archived: true } });
    const reread = await otherDevice.get(url);
    expect(reread.json().session).toMatchObject({
      archivedAt: expect.any(Number), attentionLabel: { emoji: '👩🏽‍💻', text: '等待复核' },
    });
    expect((await otherDevice.get(`/api/sessions/${other.id}`)).json().session).not.toHaveProperty('attentionLabel');

    const { secret } = issueConsoleKey(h, 'Scoped', { consoleAccess: 'folder' });
    const scoped = await signIn(h, new Client(h.app), { key: secret, admin: false });
    expect((await scoped.req('PATCH', url, { body: { attentionLabel: null } })).statusCode).toBe(404);
    expect((await label(null)).json().session).not.toHaveProperty('attentionLabel');
  } finally {
    await h.close();
  }
});
