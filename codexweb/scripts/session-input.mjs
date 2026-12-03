#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const [, , configFile] = process.argv;
if (!configFile || configFile === '--help') {
  console.log('Usage: session-input.mjs CONFIG.json < operation.json');
  console.log('Input: { "operationId": "unique-id", "items": [{ "sessionId": "ses_...", "action": "send", "text": "..." }] }');
  console.log('Actions: status (read only), send (queue), steer (current turn), edit (requires turnId or message entryId and replaces the conversation from that turn).');
  process.exit(configFile ? 0 : 2);
}

process.umask(0o077);
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const origin = new URL(config.origin);
const localhost = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && localhost)) throw new Error('HTTPS is required outside localhost');
if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Expected the CodexWeb origin');
const keyStat = fs.statSync(config.keyFile);
if (!keyStat.isFile() || (keyStat.mode & 0o077) || keyStat.uid !== process.getuid?.()) throw new Error('Use a private key file owned by the current user');
const secret = fs.readFileSync(config.keyFile, 'utf8').trim();
const ca = config.caFile ? fs.readFileSync(config.caFile) : undefined;
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 20) throw new Error('Provide 1–20 target sessions');
const items = input.items.map(({ sessionId, action, turnId, entryId, text }) => {
  if (!/^ses_[A-Za-z0-9_-]{1,90}$/.test(sessionId ?? '')) throw new Error('Use exact CodexWeb session IDs');
  if (!['status', 'send', 'steer', 'edit'].includes(action)) throw new Error('Unknown action: ' + action);
  if (action !== 'status' && (typeof text !== 'string' || !text.trim())) throw new Error('A message is required for ' + action);
  if (action === 'edit' && (!/^[A-Za-z0-9_-]{1,100}$/.test(turnId ?? '') && !(Number.isSafeInteger(entryId) && entryId > 0))) {
    throw new Error('Edit requires the original turnId or message entryId');
  }
  return { sessionId, action, turnId, entryId, text };
});
if (new Set(items.map(item => item.sessionId)).size !== items.length) throw new Error('Use one action per session per operation');
const mutates = items.some(item => item.action !== 'status');
if (mutates && !/^[A-Za-z0-9_-]{1,80}$/.test(input.operationId ?? '')) throw new Error('A new, unique operationId is required');

let cookie;
const transport = origin.protocol === 'https:' ? https : http;
async function request(method, route, body) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const result = await new Promise((resolve, reject) => {
    const req = transport.request(new URL(route, origin), {
      method, ca,
      headers: {
        Origin: origin.origin, 'X-Codex-Console': '1', 'User-Agent': 'codexweb-session',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw }));
    });
    req.on('error', reject);
    req.setTimeout(90000, () => req.destroy(new Error('Request timed out')));
    req.end(payload);
  });
  const data = JSON.parse(result.raw || '{}');
  if (result.status < 200 || result.status >= 300) {
    const { code, detail } = data.error ?? {};
    throw Object.assign(new Error([result.status, code, detail].filter(Boolean).join(' ')), { status: result.status });
  }
  if (route === '/api/auth/key') {
    cookie = (result.headers['set-cookie'] ?? []).find(s => /^(?:__Host-)?ccsess=/.test(s))?.split(';')[0];
    if (!cookie) throw new Error('CodexWeb did not return a console login cookie');
  }
  return data;
}

const sessionRoute = (id) => '/api/sessions/' + id;
async function outline(id, test) {
  const base = sessionRoute(id);
  let after = 0;
  do {
    const page = await request('GET', base + '/outline?limit=500&after=' + after);
    const match = page.items.find(test);
    if (match) return match;
    if (page.nextCursor === null || page.nextCursor <= after) return null;
    after = page.nextCursor;
  } while (true);
}

let receiptPath;
let lock;
const fingerprint = createHash('sha256').update(JSON.stringify(items)).digest('hex');
let receipt = { fingerprint, operationId: input.operationId, items: {} };
function save() {
  if (!receiptPath) return;
  fs.writeFileSync(receiptPath + '.tmp', JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(receiptPath + '.tmp', receiptPath);
}
function mark(item, value) {
  receipt.items[item.sessionId] = value;
  save();
}

try {
  if (mutates) {
    fs.mkdirSync(config.receiptsDir, { recursive: true, mode: 0o700 });
    receiptPath = path.join(config.receiptsDir, input.operationId + '.json');
    const lockPath = receiptPath + '.lock';
    fs.mkdirSync(lockPath, { mode: 0o700 });
    lock = lockPath;
    if (fs.existsSync(receiptPath)) {
      receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      if (receipt.fingerprint !== fingerprint) throw new Error('This operationId already belongs to different input');
    }
    save();
  }
  await request('POST', '/api/auth/key', { key: secret });
  const pending = items.filter(item => !['queued', 'sent', 'read'].includes(receipt.items[item.sessionId]?.state));
  const sessions = new Map();
  for (const item of pending) {
    if (['sending', 'rewinding', 'rewound', 'unconfirmed'].includes(receipt.items[item.sessionId]?.state)) {
      throw new Error('Reconcile the earlier operation before retrying ' + item.sessionId);
    }
    const { session, turn } = await request('GET', sessionRoute(item.sessionId));
    sessions.set(item.sessionId, { session, turn });
    if (item.action !== 'status' && session.archivedAt !== null) throw new Error('Restore the archived session first: ' + item.sessionId);
  }

  for (const item of pending) {
    const base = sessionRoute(item.sessionId);
    const { session, turn } = sessions.get(item.sessionId);
    let editHasRewound = false;
    let editedTurnId = item.turnId;
    try {
      if (item.action === 'status') {
        const { queue, paused } = await request('GET', base + '/queue');
        const { goal } = await request('GET', base + '/goal');
        const { approvals } = await request('GET', '/api/approvals');
        mark(item, { state: 'read', title: session.title, threadId: session.threadId, running: session.running,
          turnId: turn?.turnId ?? null, goal: goal?.status ?? null, queue: queue.length, paused,
          approvals: approvals.filter(approval => approval.sessionId === item.sessionId).length });
        continue;
      }
      if (item.action === 'edit') {
        if (item.entryId !== undefined) {
          const { entries } = await request('GET', base + '/history?around=' + encodeURIComponent(item.entryId));
          const source = entries.find(entry => entry.id === item.entryId && entry.kind === 'userMessage' && entry.turnId);
          if (!source || (editedTurnId && editedTurnId !== source.turnId)) throw new Error('The entry does not match the original prompt');
          editedTurnId = source.turnId;
        }
        const target = await outline(item.sessionId, entry => entry.key === 't:' + editedTurnId);
        if (!target?.ended || !target.prompt) throw new Error('The specified prompt has no finished turn');
        if (item.entryId !== undefined && target.entryId !== item.entryId) throw new Error('Edit requires the first user prompt in that turn');
        const [{ session: current }, { queue }, { goal }] = await Promise.all([
          request('GET', base), request('GET', base + '/queue'), request('GET', base + '/goal'),
        ]);
        if (current.running || queue.length || goal?.status === 'active') throw new Error('Let the current turn finish and pause the Goal/queue before editing');
        mark(item, { state: 'rewinding', turnId: editedTurnId });
        await request('POST', base + '/undo', { turnId: editedTurnId });
        editHasRewound = true;
        mark(item, { state: 'rewound', turnId: editedTurnId });
      }
      const suffix = item.action === 'steer' ? '/steer' : '/queue';
      if (!editHasRewound) mark(item, { state: 'sending' });
      const result = await request('POST', base + suffix, { text: item.text });
      mark(item, result.queued
        ? { state: 'queued', queueId: result.queued.id, ...(editHasRewound ? { replacedTurnId: editedTurnId } : {}) }
        : { state: 'sent', turnId: result.turnId, recordedAt: result.recordedAt });
    } catch (err) {
      const phase = receipt.items[item.sessionId]?.state;
      let state = 'rejected';
      if (editHasRewound) state = 'rewound';
      else if ((phase === 'sending' || phase === 'rewinding') && !(err.status >= 400 && err.status < 500)) state = 'unconfirmed';
      mark(item, { state, error: err.message });
      process.exitCode = 1;
    }
  }
  console.log(JSON.stringify({ operationId: input.operationId, items: receipt.items }, null, 2));
} finally {
  if (cookie) {
    await request('POST', '/api/auth/logout').catch(() => undefined);
  }
  if (lock) fs.rmdirSync(lock);
}
