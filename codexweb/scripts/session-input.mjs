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
  console.log('Create: { "operationId": "unique-id", "items": [{ "action": "create", "title": "New session", "folder": "projects/example", "text": "First message" }] }');
  console.log('For create, omit sessionId and use at most one of folder (workspace-relative) or projectId (registered project UUID). title and text are optional.');
  console.log('Actions: create (returns sessionId and optionally queues the first message), status (read only), send (queue), steer (current turn), edit (requires turnId or message entryId and replaces the conversation from that turn).');
  console.log('Create receipts use create:1, create:2, etc. by input position, with sessionId and, when queued, queueId.');
  console.log('Repeat the same input with the same operationId to resume a confirmed creation without creating another session. If a result is unconfirmed, check CodexWeb before retrying.');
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
if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 20) throw new Error('Provide 1–20 items');
const sessionIdPattern = /^ses_[A-Za-z0-9_-]{1,90}$/;
const items = input.items.map(({ sessionId, action, turnId, entryId, text, title, folder, projectId }) => {
  if (action === 'create') {
    if (sessionId !== undefined || turnId !== undefined || entryId !== undefined) throw new Error('Create does not take an existing sessionId, turnId, or entryId');
    if (title !== undefined && (typeof title !== 'string' || title.length > 200)) throw new Error('title must be a string of at most 200 characters');
    if (folder !== undefined && (typeof folder !== 'string' || !folder.trim() || folder.length > 1000 || folder.trim().startsWith('~') || path.isAbsolute(folder.trim()))) {
      throw new Error('folder must be a workspace-relative path of at most 1000 characters');
    }
    if (projectId !== undefined && (typeof projectId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(projectId))) {
      throw new Error('projectId must be the UUID of a registered CodexWeb project');
    }
    if (folder !== undefined && projectId !== undefined) throw new Error('Use folder or projectId, not both');
    if (text !== undefined && (typeof text !== 'string' || !text.trim())) throw new Error('When provided, text must contain a message');
    return { action, title: title?.trim(), folder: folder?.trim(), projectId, text };
  }
  if (!['status', 'send', 'steer', 'edit'].includes(action)) throw new Error('Unknown action: ' + action);
  if (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId)) throw new Error('Use exact CodexWeb session IDs');
  if (action !== 'status' && (typeof text !== 'string' || !text.trim())) throw new Error('A message is required for ' + action);
  if (action === 'edit' && (!/^[A-Za-z0-9_-]{1,100}$/.test(turnId ?? '') && !(Number.isSafeInteger(entryId) && entryId > 0))) {
    throw new Error('Edit requires the original turnId or message entryId');
  }
  return { sessionId, action, turnId, entryId, text };
});
const existingIds = items.filter(item => item.action !== 'create').map(item => item.sessionId);
if (new Set(existingIds).size !== existingIds.length) throw new Error('Use one action per existing session per operation');
const mutates = items.some(item => item.action !== 'status');
if (mutates && (typeof input.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.operationId))) throw new Error('A new, unique operationId is required');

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
function mark(key, value) {
  receipt.items[key] = value;
  save();
}

async function createSession(key, item) {
  const previous = receipt.items[key];
  if (previous?.state === 'creating' || previous?.state === 'sending' || previous?.state === 'unconfirmed') {
    process.exitCode = 1;
    return; // This POST may have succeeded. The receipt identifies the uncertain phase.
  }
  let sessionId = previous?.sessionId;
  let workspacePath = previous?.workspacePath;
  let phase = 'create';
  try {
    if (!sessionId) {
      mark(key, { state: 'creating', phase });
      const { session } = await request('POST', '/api/sessions', { title: item.title, folder: item.folder, projectId: item.projectId });
      if (typeof session?.id !== 'string' || !sessionIdPattern.test(session.id)) throw new Error('CodexWeb did not return a session ID');
      sessionId = session.id;
      workspacePath = session.workspacePath;
      mark(key, { state: 'created', sessionId, workspacePath });
    }
    if (item.text === undefined) return;
    phase = 'queue';
    mark(key, { state: 'sending', phase, sessionId, workspacePath });
    const { queued } = await request('POST', sessionRoute(sessionId) + '/queue', { text: item.text });
    if (typeof queued?.id !== 'string' || !queued.id) throw new Error('CodexWeb did not confirm that the first message was queued');
    mark(key, { state: 'queued', sessionId, workspacePath, queueId: queued.id });
  } catch (err) {
    const rejected = err.status >= 400 && err.status < 500 && err.status !== 408;
    const state = rejected ? (sessionId ? 'created' : 'rejected') : 'unconfirmed';
    mark(key, { state, phase, sessionId, workspacePath, error: err.message });
    process.exitCode = 1;
  }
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
  const pending = items.map((item, index) => [item.action === 'create' ? 'create:' + (index + 1) : item.sessionId, item])
    .filter(([key, item]) => {
      const state = receipt.items[key]?.state;
      return !['queued', 'sent', 'read'].includes(state) && !(state === 'created' && item.text === undefined);
    });
  const sessions = new Map();
  for (const [key, item] of pending) {
    if (item.action === 'create') continue;
    if (['sending', 'rewinding', 'rewound', 'unconfirmed'].includes(receipt.items[key]?.state)) {
      throw new Error('Reconcile the earlier operation before retrying ' + item.sessionId);
    }
    const { session, turn } = await request('GET', sessionRoute(item.sessionId));
    sessions.set(item.sessionId, { session, turn });
    if (item.action !== 'status' && session.archivedAt !== null) throw new Error('Restore the archived session first: ' + item.sessionId);
  }

  for (const [key, item] of pending) {
    if (item.action === 'create') {
      await createSession(key, item);
      continue;
    }
    const base = sessionRoute(item.sessionId);
    const { session, turn } = sessions.get(item.sessionId);
    let editHasRewound = false;
    let editedTurnId = item.turnId;
    try {
      if (item.action === 'status') {
        const { queue, paused } = await request('GET', base + '/queue');
        const { goal } = await request('GET', base + '/goal');
        const { approvals } = await request('GET', '/api/approvals');
        mark(key, { state: 'read', title: session.title, threadId: session.threadId, running: session.running,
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
        mark(key, { state: 'rewinding', turnId: editedTurnId });
        await request('POST', base + '/undo', { turnId: editedTurnId });
        editHasRewound = true;
        mark(key, { state: 'rewound', turnId: editedTurnId });
      }
      const suffix = item.action === 'steer' ? '/steer' : '/queue';
      if (!editHasRewound) mark(key, { state: 'sending' });
      const result = await request('POST', base + suffix, { text: item.text });
      mark(key, result.queued
        ? { state: 'queued', queueId: result.queued.id, ...(editHasRewound ? { replacedTurnId: editedTurnId } : {}) }
        : { state: 'sent', turnId: result.turnId, recordedAt: result.recordedAt });
    } catch (err) {
      const phase = receipt.items[key]?.state;
      let state = 'rejected';
      if (editHasRewound) state = 'rewound';
      else if ((phase === 'sending' || phase === 'rewinding') && !(err.status >= 400 && err.status < 500)) state = 'unconfirmed';
      mark(key, { state, error: err.message });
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
