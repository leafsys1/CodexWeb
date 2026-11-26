import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { Client, HOST, issueConsoleKey, makeHarness } from './helpers.js';

async function shutdownWithStreams(count: number) {
  const h = await makeHarness();
  const streams: http.IncomingMessage[] = [];
  try {
    const c = new Client(h.app);
    const key = issueConsoleKey(h);
    await c.post('/api/auth/key', { key: key.secret });
    const s = (await c.post('/api/sessions', {})).json().session;
    const cookie = [...c.cookies].map(([k,v]) => `${k}=${v}`).join('; ');
    const listeners = h.runtime.turns.listenerCount('event');
    const loginListeners = h.runtime.logins.changes.listenerCount('changed');
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const port = (h.app.server.address() as AddressInfo).port;
    const ends: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      const res = await new Promise<http.IncomingMessage>((resolve,reject) => {
        const req = http.get({ host:'127.0.0.1', port, path:`/api/sessions/${s.id}/events`, headers:{host:HOST,cookie} }, resolve);
        req.on('error',reject);
      });
      streams.push(res);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      ends.push(new Promise<void>(resolve => res.once('end',resolve)));
      res.resume();
    }
    expect(h.runtime.turns.listenerCount('event')).toBe(listeners+count);
    expect(h.runtime.logins.changes.listenerCount('changed')).toBe(loginListeners+count);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([h.app.close(), ...ends]),
        new Promise((_,reject) => { timer=setTimeout(() => reject(new Error('Shutdown waited on open SSE streams')),2000); }),
      ]);
    } finally { clearTimeout(timer); }
    expect(h.runtime.turns.listenerCount('event')).toBe(listeners);
    expect(h.runtime.logins.changes.listenerCount('changed')).toBe(0);
    expect(h.runtime.keys.status(h.runtime.keys.get(key.key.id)!)).toBe('active');
    expect(h.runtime.bridge.ready).toBe(true); // This hook closes streams, not the Codex process or Goals.
  } finally {
    for (const res of streams) res.destroy();
    await h.close();
  }
}
it('ends an authenticated stream before HTTP shutdown without revoking its key', async () => { await shutdownWithStreams(1); });
it('ends multiple streams and removes their timers/listeners during shutdown', async () => { await shutdownWithStreams(3); });
