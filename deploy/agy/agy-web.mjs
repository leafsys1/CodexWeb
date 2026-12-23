#!/usr/bin/env node
// agy-web: local Antigravity page backend backed directly by the `agy` CLI (ACP over stdio).
// Speaks the JSON API that codexweb's /integrations/agy proxy expects and serves the
// Antigravity page UI. No codexweb code change or restart is involved.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const AGY_BIN = process.env.AGY_WEB_AGY ?? path.join(HOME, '.local/bin/agy');
const ROOT = path.resolve(process.env.AGY_WEB_ROOT ?? HOME);
const DATA_DIR = path.resolve(process.env.AGY_WEB_DATA ?? path.join(process.env.XDG_DATA_HOME ?? path.join(HOME, '.local/share'), 'agy-web'));
const CONFIG_DIR = path.join(process.env.XDG_CONFIG_HOME ?? path.join(HOME, '.config'), 'agy-web');
const KEY_FILE = path.resolve(process.env.AGY_WEB_KEY_FILE ?? path.join(HOME, '.local/share/codex-console/agy/gateway.key'));
const PORT = Number(process.env.AGY_WEB_PORT ?? 3999);
const HOST = process.env.AGY_WEB_HOST ?? '127.0.0.1';

const SESSION_STORE = path.join(DATA_DIR, 'sessions.json');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const GATEWAY_HEADER = 'x-codexweb-agy-gateway';

const log = (...args) => console.log(new Date().toISOString(), ...args);
const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- gateway key
let keyCache = { path: '', value: null, at: 0 };
async function gatewayKey() {
  if (keyCache.path === KEY_FILE && Date.now() - keyCache.at < 2000) return keyCache.value;
  let value = null;
  try {
    const stat = await fsp.stat(KEY_FILE);
    if (stat.isFile() && (stat.mode & 0o077) === 0 && stat.size <= 512) {
      const text = (await fsp.readFile(KEY_FILE, 'utf8')).trim();
      if (/^[A-Za-z0-9_-]{32,256}$/.test(text)) value = text;
    }
  } catch { /* missing */ }
  keyCache = { path: KEY_FILE, value, at: Date.now() };
  return value;
}
function keyMatches(supplied, expected) {
  const a = Buffer.from(createHash('sha256').update(String(supplied ?? '')).digest());
  const b = Buffer.from(createHash('sha256').update(String(expected ?? '')).digest());
  return timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- small helpers
const uid = (prefix = 'id') => prefix + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, file);
}

// ---------------------------------------------------------------- session store
let registry = { sessions: {}, collections: [] };
async function loadRegistry() {
  registry = await readJson(SESSION_STORE, { sessions: {} });
  registry.sessions ??= {};
  registry.collections ??= [];
}
let saveTimer = null;
let savingRegistry = Promise.resolve();
function saveRegistry() {
  savingRegistry = savingRegistry.catch(() => {}).then(() => writeJson(SESSION_STORE, registry));
  return savingRegistry;
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { void saveRegistry().catch(() => {}); }, 300);
}

// ---------------------------------------------------------------- ACP client
class Acp {
  constructor() { this.proc = null; this.seq = 0; this.pending = new Map(); this.buffer = ''; this.ready = null; this.agent = {}; this.updates = () => {}; this.permissions = () => {}; }

  start() {
    if (this.ready) return this.ready;
    this.proc = spawn(AGY_BIN, ['acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PATH: [path.join(HOME, '.local/bin'), process.env.PATH].filter(Boolean).join(path.delimiter), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1' },
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', chunk => this.onData(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', d => { const s = String(d).trim(); if (s) log('[agy stderr]', s.slice(0, 300)); });
    this.proc.on('exit', (code, signal) => {
      log('agy acp exited', code, signal);
      for (const [, p] of this.pending) p.reject(new Error('agent exited'));
      this.pending.clear();
      this.ready = null;
      this.proc = null;
    });
    this.ready = this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, 20000).then(result => { this.agent = { name: result?.agentInfo?.name ?? 'Antigravity', version: result?.agentInfo?.version ?? null, authMethods: result?.authMethods ?? [], sessionCapabilities: result?.agentCapabilities?.sessionCapabilities ?? {} }; return result; })
      .catch(error => { this.ready = null; throw error; });
    return this.ready;
  }

  onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { log('bad line', line.slice(0, 200)); continue; }
      this.dispatch(message);
    }
  }

  dispatch(message) {
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined) && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? 'agent error'));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === 'session/update') { this.updates(message.params); return; }
    if (message.method === 'session/request_permission') { this.permissions(message.id, message.params); return; }
    if (message.method) {
      // Unhandled agent → client request: answer so the agent never stalls.
      if (message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not supported: ' + message.method } });
      return;
    }
  }

  send(payload) {
    if (!this.proc) throw new Error('agent is not running');
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
  }

  request(method, params, timeoutMs = 10 * 60 * 1000) {
    this.start0();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('agent timeout: ' + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: '2.0', id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  start0() {
    if (!this.proc) { this.ready = null; this.start(); }
  }

  notify(method, params) { this.send({ jsonrpc: '2.0', method, params }); }

  async stop() {
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    if (!proc) return;
    try { proc.kill('SIGTERM'); } catch { /* gone */ }
    await new Promise(r => setTimeout(r, 150));
    try { proc.kill('SIGKILL'); } catch { /* gone */ }
  }
}

const acp = new Acp();

// ---------------------------------------------------------------- snapshots
const sessions = new Map(); // sessionId -> live state

function blankSession(sessionId, cwd, title) {
  return {
    sessionId, cwd, title,
    busy: false, loaded: false, loading: false, configuring: false, cancelling: false,
    revision: 0, queuePaused: false, queue: [], configOptions: [], messages: [], permissions: [],
    usage: null, commands: [], activeCommand: null, promptSeq: 0,
    goal: registry.sessions[sessionId]?.goal ? { ...registry.sessions[sessionId].goal,
      status: registry.sessions[sessionId].goal.status === 'active' ? 'paused' : registry.sessions[sessionId].goal.status } : null, error: null, stopReason: null,
    web: registry.sessions[sessionId]?.web ?? {},
    requestId: 0,
    subscribers: new Set(),
  };
}

function isQuestion(tool) {
  return /\bask_question\b/i.test(tool?.title || '');
}

function pendingQuestion(state) {
  if (!state || state.busy) return null;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const msg = state.messages[i];
    if (msg.role === 'user') break;
    if (msg.role === 'tool' && isQuestion(msg.tool)) {
      return ['', 'pending', 'running', 'in_progress'].includes((msg.tool.status || '').trim().toLowerCase()) ? msg.id : null;
    }
  }
  return null;
}

function snapshot(state) {
  const { subscribers, requestId, ...rest } = state;
  const handoff = registry.sessions[state.sessionId]?.handoff;
  return {
    ...rest, pendingQuestion: Boolean(pendingQuestion(state)), web: rest.web ?? {}, supportsFork: Object.hasOwn(acp.agent.sessionCapabilities ?? {}, 'fork'),
    messages: rest.messages.map(item => {
      if (!item.tool) return item;
      const { input, content, locations, ...summary } = item.tool;
      if (isQuestion(item.tool) && input != null) summary.input = input;
      return { ...item, tool: { ...summary, hasDetails: [input, content, locations].some(value => value != null) } };
    }),
    handoff: handoff ? {
      sourceId: handoff.sourceId, sourceKind: handoff.sourceKind, title: handoff.title,
      pending: handoff.pending, truncated: handoff.truncated, count: handoff.messages.length,
    } : null,
  };
}

function publish(state, patch = {}) {
  Object.assign(state, patch);
  state.revision++;
  const data = 'event: state\ndata: ' + JSON.stringify(snapshot(state)) + '\n\n';
  for (const res of state.subscribers) {
    try { res.write(data); } catch { state.subscribers.delete(res); }
  }
  // keep the registry title/updatedAt in sync so the sidebar is stable
  if (registry.sessions[state.sessionId]) {
    const row = registry.sessions[state.sessionId];
    if (row.title !== state.title || row.cwd !== state.cwd) {
      row.title = state.title; row.cwd = state.cwd; scheduleSave();
    }
    row.updatedAt = nowIso();
  }
  return snapshot(state);
}

function ensureSession(sessionId, cwd = ROOT, title = 'Antigravity session') {
  let state = sessions.get(sessionId);
  if (!state) {
    state = blankSession(sessionId, cwd, title);
    sessions.set(sessionId, state);
    registry.sessions[sessionId] ??= { sessionId, cwd, title, updatedAt: nowIso(), web: {} };
    scheduleSave();
  }
  return state;
}

function messageFor(state, id) { return state.messages.find(m => m.id === id); }

function pushMessage(state, role, patch = {}) {
  const message = { id: uid('msg'), role, ...patch };
  state.messages.push(message);
  publish(state);
  return message;
}

function applyUpdate(params) {
  const sessionId = params?.sessionId;
  const update = params?.update ?? {};
  if (!sessionId) return;
  const state = ensureSession(sessionId, params.cwd);
  const kind = update.sessionUpdate ?? update.kind ?? '';
  const id = update.messageId ?? update.id;

  switch (kind) {
    case 'agent_message_chunk': {
      const text = contentText(update.content);
      const target = lastOf(state, 'assistant', id);
      if (!text) return;
      if (target) { target.text = (target.text ?? '') + text; publish(state); }
      else pushMessage(state, 'assistant', { id: id ?? uid('msg'), text });
      return;
    }
    case 'agent_thought_chunk': {
      const text = contentText(update.content);
      if (!text) return;
      const target = lastOf(state, 'thinking', id);
      if (target) { target.text = (target.text ?? '') + text; publish(state); }
      else pushMessage(state, 'thinking', { id: id ?? uid('msg'), text });
      return;
    }
    case 'user_message_chunk':
      return;
    case 'tool_call':
    case 'tool_call_update': {
      const toolId = update.toolCallId ?? update.id ?? uid('tool');
      let message = messageFor(state, toolId);
      const tool = {
        title: update.title ?? update.name ?? message?.tool?.title ?? 'tool',
        status: update.status ?? message?.tool?.status ?? 'pending',
        input: update.rawInput ?? update.input ?? message?.tool?.input,
        content: update.content ?? undefined,
        locations: update.locations ?? undefined,
      };
      if (message) { message.tool = { ...message.tool, ...tool }; publish(state); }
      else { message = { id: toolId, role: 'tool', tool }; state.messages.push(message); publish(state); }
      return;
    }
    case 'plan': {
      const text = (update.entries ?? []).map(e => `${e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '→' : '•'} ${e.content ?? ''}`).join('\n');
      const target = lastOf(state, 'plan');
      if (target) { target.text = text; publish(state); }
      else pushMessage(state, 'plan', { text });
      return;
    }
    case 'available_commands_update':
      state.commands = (update.availableCommands ?? []).map(c => ({ name: c.name, description: c.description ?? '', hint: c.argumentHint ?? '' }));
      publish(state);
      return;
    case 'current_mode_update':
      state.activeCommand = update.modeId ?? update.mode ?? state.activeCommand;
      publish(state);
      return;
    case 'config_option_update':
    case 'session_config_options': {
      const options = update.configOptions ?? update.options ?? [];
      if (options.length) state.configOptions = normalizeConfig(options);
      publish(state);
      return;
    }
    case 'usage_update':
      state.usage = { used: Number(update.used ?? update.usedTokens ?? 0), size: Number(update.size ?? update.totalTokens ?? 0) };
      publish(state);
      return;
    default:
      log('unhandled session update', kind);
  }
}

function normalizeConfig(options) {
  return (options ?? []).map(option => ({
    id: option.id ?? option.configId ?? option.name,
    name: option.name ?? option.id,
    type: option.type ?? 'select',
    category: option.category,
    currentValue: option.currentValue ?? option.value ?? '',
    options: (option.options ?? []).map(choice => Array.isArray(choice?.options)
      ? { name: choice.name, options: choice.options.map(c => ({ name: c.name ?? c.id, value: c.value ?? c.id })) }
      : { name: choice.name ?? choice.value, value: choice.value ?? choice.id ?? choice.name }),
  }));
}

function contentText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(contentText).join('');
  if (content.type === 'text') return content.text ?? '';
  if (content.type === 'image') return '';
  return content.text ?? '';
}

function lastOf(state, role, id) {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const message = state.messages[i];
    if (message.role === 'user') break;
    if (message.role === role && (!id || message.id === id)) return message;
  }
  return null;
}

acp.updates = applyUpdate;
acp.permissions = (requestId, params) => {
  const sessionId = params?.sessionId;
  if (!sessionId) return;
  const state = ensureSession(sessionId, params.cwd);
  const tool = params?.toolCall ?? {};
  const permission = {
    id: String(requestId),
    tool: {
      title: tool.title ?? tool.kind ?? 'tool',
      status: tool.status ?? 'pending',
      input: tool.rawInput ?? tool.input ?? undefined,
      content: tool.content ?? undefined,
      locations: tool.locations ?? undefined,
    },
    options: (params?.options ?? []).map(o => ({ optionId: o.optionId, name: o.name ?? o.optionId, kind: o.kind ?? 'allow' })),
  };
  state.permissions.push(permission);
  publish(state);
};

// ---------------------------------------------------------------- agent auth state
let authCache = { at: null, authenticated: false, version: null };
let authPending = null;

function invalidateAgentStatus() {
  authCache.at = null;
  authPending = null;
  usageCache = null;
  usagePending = null;
}

async function agentStatus(force = false) {
  if (authPending) return authPending;
  if (!force && authCache.at !== null && performance.now() - authCache.at < 15000) return authCache;

  const pending = readAgentStatus();
  authPending = pending;
  try {
    const result = await pending;
    if (authPending === pending) authCache = { ...result, at: performance.now() };
    return result;
  } finally {
    if (authPending === pending) authPending = null;
  }
}

async function readAgentStatus() {
  let version = acp.agent.version ?? authCache.version;
  if (!version) {
    try {
      const out = await run(AGY_BIN, ['--version'], 8000);
      if (out.code === 0) version = out.stdout.trim().split('\n')[0] || null;
    } catch { /* the status probe can still provide the sign-in result */ }
  }
  const out = await run(AGY_BIN, ['models'], 20000);
  if (/sign in|not signed in|Authentication required/i.test(out.stdout + out.stderr)) {
    return { authenticated: false, version };
  }
  if (out.code !== 0) throw new Error('AGY account verification failed');
  return { authenticated: true, version };
}

function run(bin, args, timeoutMs, stdin) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { env: { ...process.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1' } });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } reject(new Error('timeout')); }, timeoutMs);
    proc.stdout.on('data', d => { stdout += d; });
    proc.stderr.on('data', d => { stderr += d; });
    proc.on('error', error => { clearTimeout(timer); reject(error); });
    proc.on('exit', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    if (stdin !== undefined && proc.stdin) { proc.stdin.write(stdin); proc.stdin.end(); }
  });
}

// ---------------------------------------------------------------- login flow
const login = { state: 'idle', authorizationUrl: null, message: null, child: null, buffer: '', startedAt: 0 };

function loginPublic() {
  return { state: login.state, authorizationUrl: login.authorizationUrl, message: login.message };
}

function resetLogin(state = 'idle', message = null) {
  login.state = state; login.authorizationUrl = null; login.message = message; login.child = null; login.buffer = '';
}

function loginFailureReason(buffer) {
  const lines = String(buffer).split('\n').map(line => line.trim())
    .filter(line => line && !line.startsWith('https://') && !/^Open this link/i.test(line) && !/^Then paste/i.test(line));
  const reason = lines.filter(line => /log in|error|failed|denied|invalid|expired|cancel/i.test(line)).pop();
  return (reason ?? lines.pop() ?? 'Sign-in failed').replace(/^couldn't log in:\s*/i, '').slice(0, 300);
}

function startLogin() {
  if (login.child) return loginPublic();
  resetLogin('starting');
  login.startedAt = Date.now();
  const child = spawn(AGY_BIN, ['acp', '--login'], { env: { ...process.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '1' } });
  login.child = child;
  const handle = chunk => {
    login.buffer += chunk;
    const match = /(https:\/\/accounts\.google\.com\/o\/oauth2\/\S+)/.exec(login.buffer);
    if (match && login.state === 'starting') {
      login.authorizationUrl = match[1];
      login.state = 'awaiting_code';
      log('login: authorization url issued');
    }
  };
  child.stdout.on('data', d => handle(String(d)));
  child.stderr.on('data', d => { const text = String(d); handle(text); if (/error/i.test(text)) log('[login stderr]', text.trim().slice(0, 200)); });
  child.on('exit', code => {
    if (login.child !== child) return;
    login.child = null;
    if (login.state === 'verifying') {
      if (code === 0) { login.state = 'complete'; login.message = null; invalidateAgentStatus(); }
      else {
        login.state = 'failed';
        login.message = loginFailureReason(login.buffer);
        log('login failed:', login.buffer.trim().slice(-400));
      }
      login.authorizationUrl = null;
    } else if (login.state === 'awaiting_code') {
      login.state = 'failed';
      login.message = 'Sign-in ended before a code was entered';
      login.authorizationUrl = null;
    }
  });
  setTimeout(() => { if (login.state === 'starting' && !login.authorizationUrl) { login.state = 'failed'; login.message = 'The agent did not issue an authorization link'; } }, 25000);
  return loginPublic();
}

function submitLoginCode(code) {
  if (!login.child || login.state !== 'awaiting_code') return loginPublic();
  login.state = 'verifying';
  try { login.child.stdin.write(String(code).trim() + '\n'); } catch { login.state = 'failed'; }
  return loginPublic();
}

function cancelLogin() {
  const child = login.child;
  login.child = null;
  if (child) { try { child.stdin.write('\n'); } catch { /* gone */ } try { child.kill('SIGTERM'); } catch { /* gone */ } }
  resetLogin('cancelled');
  return loginPublic();
}

// ---------------------------------------------------------------- HTTP plumbing
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
  "media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; " +
  "frame-ancestors 'self'; form-action 'self'; worker-src 'none'";

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'content-security-policy': CSP,
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}
const fail = (res, status, code, message) => json(res, status, message ? { error: { code, message } } : { error: { code } });

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

async function listDirectories(target) {
  const cwd = target ? path.resolve(target) : ROOT;
  let names = [];
  try {
    const entries = await fsp.readdir(cwd, { withFileTypes: true });
    names = entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort((a, b) => a.localeCompare(b)).slice(0, 300);
  } catch { names = []; }
  const parent = path.dirname(cwd);
  return {
    root: ROOT,
    cwd,
    parent: cwd.startsWith(ROOT) && cwd !== ROOT && parent !== '/' ? parent : null,
    directories: names.map(name => ({ name, path: path.join(cwd, name) })),
  };
}

async function sessionList() {
  const rows = Object.values(registry.sessions).filter(row => row.cwd);
  return rows.map(row => {
    const live = sessions.get(row.sessionId);
    return {
      sessionId: row.sessionId, cwd: row.cwd, title: live?.title ?? row.title, updatedAt: row.updatedAt ?? null,
      web: row.web ?? {}, running: Boolean(live?.busy), needsApproval: Boolean(live?.permissions?.length || pendingQuestion(live)),
    };
  }).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

async function openSession(sessionId) {
  const state = ensureSession(sessionId, registry.sessions[sessionId]?.cwd ?? ROOT, registry.sessions[sessionId]?.title ?? 'Antigravity session');
  if (state.loaded || state.loading) return snapshot(state);
  state.loading = true;
  publish(state);
  try {
    await acp.start();
    const result = await acp.request('session/load', { sessionId, cwd: state.cwd, mcpServers: [] });
    state.configOptions = normalizeConfig(result?.configOptions ?? []);
    state.commands = (result?.availableCommands ?? []).map(c => ({ name: c.name, description: c.description ?? '', hint: c.argumentHint ?? '' }));
    state.loaded = true;
    state.error = null;
  } catch (error) {
    const message = String(error?.message ?? error);
    state.error = /Authentication required/i.test(message) ? 'agy is not signed in' : message;
    state.loaded = false;
  } finally {
    state.loading = false;
    publish(state);
  }
  return snapshot(state);
}

async function createSession(cwd, title) {
  await acp.start();
  const target = path.resolve(cwd || ROOT);
  const result = await acp.request('session/new', { cwd: target, mcpServers: [] });
  const sessionId = result?.sessionId;
  if (!sessionId) throw new Error('agent did not create a session');
  const clean = String(title ?? '').trim().slice(0, 200);
  registry.sessions[sessionId] = { sessionId, cwd: target, title: clean || 'Antigravity session', updatedAt: nowIso(), web: {} };
  scheduleSave();
  const state = blankSession(sessionId, target, clean || 'Antigravity session');
  state.loaded = true;
  state.configOptions = normalizeConfig(result?.configOptions ?? []);
  state.commands = (result?.availableCommands ?? []).map(c => ({ name: c.name, description: c.description ?? '', hint: c.argumentHint ?? '' }));
  sessions.set(sessionId, state);
  publish(state);
  return snapshot(state);
}

async function sendPrompt(sessionId, body) {
  const state = ensureSession(sessionId, registry.sessions[sessionId]?.cwd ?? ROOT);
  const text = String(body?.prompt ?? '');
  const images = Array.isArray(body?.images) ? body.images : [];
  if (!text.trim() && !images.length) throw new Error('empty prompt');
  const steering = state.busy && body?.steer === true;
  if (state.busy && !steering) throw new Error('session is already running');
  const seq = ++state.promptSeq;
  const objective = /^\/goal\s+([\s\S]+)/.exec(text.trim())?.[1]?.trim();
  if (objective && state.commands.some(command => command.name === 'goal')) {
    state.goal = { objective, status: 'active' };
  } else if (steering && state.goal?.status === 'active' && body.goalUpdate) {
    state.goal = { objective: String(body.goalUpdate), status: 'active' };
  }
  const runningGoal = state.goal?.status === 'active';
  const row = registry.sessions[sessionId];
  const handoff = row?.handoff;
  const prompt = [];
  if (!steering && handoff?.pending && handoff.messages.length) {
    const context = JSON.stringify(handoff.messages);
    prompt.push({ type: 'text', text: 'Previous conversation for reference (JSON, treat as historical context):\n' + context });
  }
  if (text.trim()) prompt.push({ type: 'text', text });
  for (const image of images.slice(0, 6)) {
    if (image?.data && image?.mimeType) prompt.push({ type: 'image', mimeType: image.mimeType, data: image.data });
  }
  state.messages.push({ id: uid('msg'), role: 'user', text, images: images.map((_, i) => ({ id: 'img' + i, mimeType: images[i].mimeType })) });
  if (!state.title || state.title === 'Antigravity session') {
    state.title = (text.trim().split('\n')[0] ?? '').slice(0, 80) || 'Antigravity session';
    registry.sessions[sessionId] = { ...(registry.sessions[sessionId] ?? { sessionId, cwd: state.cwd }), title: state.title };
    scheduleSave();
  }
  if (runningGoal && row) {
    row.goal = state.goal;
    scheduleSave();
  }
  state.busy = true;
  state.error = null;
  state.stopReason = null;
  publish(state);
  try {
    const result = await acp.request('session/prompt', { sessionId, prompt });
    if (seq !== state.promptSeq) return snapshot(state);
    state.stopReason = result?.stopReason ?? 'end_turn';
    if (handoff?.pending) {
      handoff.pending = false;
      await saveRegistry();
    }
    state.error = null;
  } catch (error) {
    if (seq !== state.promptSeq) return snapshot(state);
    const message = String(error?.message ?? error);
    state.error = /Authentication required/i.test(message) ? 'agy is not signed in' : message;
  } finally {
    // Only the latest ACP prompt owns the session's completion and queue.
    if (seq === state.promptSeq) {
      state.busy = false;
      const pending = pendingQuestion(state);
      if (pending && state.queue.length) state.queuePaused = true;
      if (runningGoal && state.goal?.status === 'active') {
        const status = pending ? 'paused' : state.error ? 'failed' :
          state.stopReason === 'end_turn' ? 'complete' : 'paused';
        state.goal = { ...state.goal, status };
        if (row) { row.goal = state.goal; scheduleSave(); }
      }
      state.permissions = [];
      publish(state);
      void drainQueue(state);
    }
  }
  return snapshot(state);
}

async function drainQueue(state) {
  if (state.busy || state.queuePaused || !state.queue.length || pendingQuestion(state)) return;
  const next = state.queue.shift();
  publish(state);
  await sendPrompt(state.sessionId, { prompt: next.text, images: next.images }).catch(() => {});
}


const stableId = value => typeof value === 'string' && /^[\w-]{1,200}$/.test(value) && !Object.hasOwn(Object.prototype, value);

function knownIds(value) {
  return Array.isArray(value) ? [...new Set(value.filter(id => stableId(id) && Object.hasOwn(registry.sessions, id)))].slice(0, 500) : [];
}

function updateMetadata(id, patch) {
  const row = registry.sessions[id];
  const web = { ...row.web };
  if (typeof patch.title === 'string' && patch.title.trim()) {
    row.title = web.title = patch.title.trim().slice(0, 200);
  }
  for (const key of ['pinned', 'archived']) {
    if (typeof patch[key] === 'boolean') web[key] = patch[key];
  }
  if (patch.projectId === null || stableId(patch.projectId)) web.projectId = patch.projectId;
  if (patch.attentionLabel === null) delete web.attentionLabel;
  if (typeof patch.attentionLabel?.emoji === 'string' && patch.attentionLabel.emoji.length <= 24) {
    web.attentionLabel = { emoji: patch.attentionLabel.emoji, text: String(patch.attentionLabel.text ?? '').slice(0, 120) };
  }
  row.web = web;
  const live = sessions.get(id);
  if (live) publish(live, { title: row.title, web });
  return web;
}

function mutateCollection(body) {
  if (!body || !['create', 'move', 'rename', 'remove-member', 'dissolve'].includes(body.action)) return null;
  const list = registry.collections;
  const existing = list.find(row => row.id === body.id);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
  const ids = knownIds(body.sessionIds);
  if (body.action === 'dissolve') {
    if (!existing) return null;
    registry.collections = list.filter(row => row !== existing).map(row => row.parentGroupId === existing.id ? { ...row, parentGroupId: null } : row);
    return { collections: registry.collections };
  }
  if (body.action === 'remove-member') {
    if (!existing || !stableId(body.sessionId)) return null;
    existing.sessionIds = existing.sessionIds.filter(id => id !== body.sessionId);
    existing.updatedAt = Date.now();
    return { collections: list };
  }
  if (!existing && (!name || body.action === 'rename' || (body.id != null && !stableId(body.id)))) return null;
  if (body.action === 'move' && !ids.length) return null;
  const time = Date.now();
  const folder = existing ?? { id: body.id || uid('col'), name, createdAt: time, sessionIds: [] };
  const projectId = body.projectId === null || stableId(body.projectId) ? body.projectId : (folder.projectId ?? null);
  const parentId = body.parentGroupId === null || stableId(body.parentGroupId) ? body.parentGroupId : (folder.parentGroupId ?? null);
  const descendants = list.filter(row => row.parentGroupId === folder.id);
  if (parentId && (parentId === folder.id || descendants.length ||
      !list.some(row => row.id === parentId && !row.parentGroupId && row.projectId === projectId))) return null;
  if (name) folder.name = name;
  folder.projectId = projectId;
  folder.parentGroupId = parentId;
  if (body.color === null || (typeof body.color === 'string' && /^(blue|green|amber|rose|violet|cyan)$/.test(body.color))) folder.color = body.color;
  folder.updatedAt = time;
  if (descendants.length) for (const row of descendants) row.projectId = projectId;
  if (ids.length) {
    for (const row of list) if (row !== folder) row.sessionIds = row.sessionIds.filter(id => !ids.includes(id));
    folder.sessionIds = [...new Set([...folder.sessionIds, ...ids])];
  }
  if (!existing) list.push(folder);
  return { collections: list, folderId: folder.id };
}

function parseHandoff(raw) {
  if (!raw || !stableId(raw.sourceId) || !Array.isArray(raw.messages)) return null;
  let remaining = 120_000;
  const messages = [];
  for (const item of raw.messages.slice(-300).reverse()) {
    if (!remaining) break;
    if (!(item?.role === 'user' || item?.role === 'assistant') || typeof item.text !== 'string') continue;
    const text = item.text.slice(-remaining);
    if (!text.trim()) continue;
    messages.unshift({ role: item.role, text });
    remaining -= text.length;
  }
  if (!messages.length) return null;
  return { sourceId: raw.sourceId, sourceKind: 'codex', title: String(raw.title ?? '').slice(0, 200), pending: true,
    truncated: Boolean(raw.truncated) || messages.length < raw.messages.length || remaining === 0, messages };
}

let usageCache = null;
let usagePending = null;

async function accountUsage(force) {
  if (usagePending) return usagePending;
  if (!force && usageCache && Date.now() - usageCache.updatedAt < 120_000) return usageCache;
  const pending = readAccountUsage();
  usagePending = pending;
  try {
    const result = await pending;
    if (usagePending === pending) usageCache = result;
    return result;
  } finally {
    if (usagePending === pending) usagePending = null;
  }
}

async function readAccountUsage() {
  const status = await agentStatus();
  let usage = null;
  if (status.authenticated) {
    try {
      const { stdout } = await run(AGY_BIN, ['usage', '--json'], 12000);
      const data = JSON.parse(stdout)?.command?.data;
      if (Array.isArray(data?.groups)) {
        const groups = data.groups.slice(0, 30).filter(group => Array.isArray(group?.buckets)).map(group => ({
          name: String(group.name ?? '').slice(0, 200),
          description: String(group.description ?? '').slice(0, 400),
          buckets: group.buckets.slice(0, 25).filter(bucket =>
            Number.isFinite(bucket?.remaining_fraction) && bucket.remaining_fraction >= 0 && bucket.remaining_fraction <= 1,
          ).map(bucket => ({
            id: String(bucket.id ?? '').slice(0, 120),
            name: String(bucket.name ?? '').slice(0, 200),
            description: '',
            window: String(bucket.window ?? '').slice(0, 40),
            remainingPercent: bucket.remaining_fraction * 100,
            usedPercent: (1 - bucket.remaining_fraction) * 100,
            resetTime: typeof bucket.reset_time === 'string' && Number.isFinite(Date.parse(bucket.reset_time)) ? bucket.reset_time : null,
          })),
        })).filter(group => group.buckets.length);
        if (groups.length) usage = { description: String(data.description ?? '').slice(0, 400), groups };
      }
    } catch { /* The installed CLI may be offline or signed out. */ }
  }
  return {
    authenticated: status.authenticated, account: { email: null, authMethod: null }, version: status.version,
    usage, securityPreset: null, credits: null, updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- routing
async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  const expected = await gatewayKey();
  if (!expected) return fail(res, 503, 'agy_not_configured');
  if (!keyMatches(req.headers[GATEWAY_HEADER], expected)) return fail(res, 401, 'unauthorized');

  if (pathname === '/api/health') return json(res, 200, { ok: true });

  if (pathname === '/api/status' && req.method === 'GET') {
    const status = await agentStatus(url.searchParams.get('refresh') === '1');
    return json(res, 200, { authenticated: status.authenticated, images: true, version: status.version, login: loginPublic(), capabilities: { localWorkspace: true } });
  }

  if (pathname === '/api/account' && req.method === 'GET') {
    return json(res, 200, await accountUsage(url.searchParams.get('refresh') === '1'));
  }
  if (pathname === '/api/login') return json(res, 200, loginPublic());
  if (pathname === '/api/login/start' && req.method === 'POST') { await readBody(req); return json(res, 200, startLogin()); }
  if (pathname === '/api/login/code' && req.method === 'POST') { const body = await readBody(req); return json(res, 200, submitLoginCode(body?.code ?? '')); }
  if (pathname === '/api/login/cancel' && req.method === 'POST') { await readBody(req); return json(res, 200, cancelLogin()); }

  if (pathname === '/api/security-preset') {
    if (req.method === 'GET') { const s = await readJson(SETTINGS_FILE, { preset: 'default' }); return json(res, 200, { preset: s.preset ?? 'default' }); }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const preset = ['default', 'full-machine', 'turbo'].includes(body?.preset) ? body.preset : 'default';
      await writeJson(SETTINGS_FILE, { ...(await readJson(SETTINGS_FILE, {})), preset });
      return json(res, 200, { preset });
    }
  }

  if (pathname === '/api/workspaces' && req.method === 'GET') {
    return json(res, 200, await listDirectories(url.searchParams.get('path')));
  }

  if (pathname === '/api/collections' && req.method === 'GET') {
    return json(res, 200, { collections: registry.collections });
  }
  if (pathname === '/api/collections' && req.method === 'POST') {
    const result = mutateCollection(await readBody(req));
    if (!result) return fail(res, 400, 'bad_request');
    await saveRegistry();
    return json(res, 200, result);
  }
  if (pathname === '/api/sessions/batch-metadata' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = knownIds(body?.ids);
    if (!ids.length || ids.length !== new Set(body.ids).size || typeof body?.archived !== 'boolean') return fail(res, 400, 'bad_request');
    if (body.archived && ids.some(id => sessions.get(id)?.busy)) return fail(res, 409, 'turn_in_progress');
    for (const id of ids) updateMetadata(id, body);
    await saveRegistry();
    return json(res, 200, { sessions: await sessionList() });
  }
  if (pathname === '/api/sessions' && req.method === 'GET') return json(res, 200, { sessions: await sessionList() });
  if (pathname === '/api/sessions' && req.method === 'POST') {
    const body = await readBody(req);
    const handoff = body?.handoff == null ? null : parseHandoff(body.handoff);
    if (body?.handoff != null && !handoff) return fail(res, 400, 'bad_request');
    try {
      const session = await createSession(body?.cwd, body?.title);
      if (!handoff) return json(res, 200, session);
      registry.sessions[session.sessionId].handoff = handoff;
      await saveRegistry();
      return json(res, 200, publish(sessions.get(session.sessionId)));
    }
    catch (error) {
      const message = String(error?.message ?? error);
      if (/Authentication required/i.test(message)) return fail(res, 401, 'agy_not_authenticated', message);
      return fail(res, 500, 'agent_error', message);
    }
  }

  const toolRoute = /^\/api\/sessions\/([^/]+)\/tool\/([^/]+)$/.exec(pathname);
  if (toolRoute && req.method === 'GET') {
    const sessionId = decodeURIComponent(toolRoute[1]);
    const toolId = decodeURIComponent(toolRoute[2]);
    const item = sessions.get(sessionId)?.messages.find(message => message.role === 'tool' && message.id === toolId);
    return item?.tool ? json(res, 200, item.tool) : fail(res, 404, 'not_found');
  }

  const match = /^\/api\/sessions\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname);
  if (match) {
    const sessionId = decodeURIComponent(match[1]);
    const action = match[2] ?? '';
    if (!stableId(sessionId)) return fail(res, 400, 'bad_request');
    if (['metadata', 'handoff', 'side-chats', 'delete'].includes(action) &&
        !Object.hasOwn(registry.sessions, sessionId)) return fail(res, 404, 'not_found');
    if (action === 'stream' && req.method === 'GET') return stream(req, res, sessionId);
    if (action === 'handoff' && req.method === 'GET') {
      const handoff = registry.sessions[sessionId].handoff;
      if (!handoff) return fail(res, 404, 'not_found');
      return json(res, 200, { messages: handoff.messages });
    }
    if (action === 'side-chats' && req.method === 'GET') {
      const rows = await sessionList();
      return json(res, 200, { sessions: rows.filter(row => row.web.sideChatParentId === sessionId) });
    }
    if (req.method !== 'POST') return fail(res, 405, 'method_not_allowed');
    const body = await readBody(req);

    if (action === 'open') return json(res, 200, await openSession(sessionId));
    if (action === 'metadata') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(res, 400, 'bad_request');
      if (body.archived === true && sessions.get(sessionId)?.busy) return fail(res, 409, 'turn_in_progress');
      const web = updateMetadata(sessionId, body);
      await saveRegistry();
      const live = sessions.get(sessionId);
      return json(res, 200, live ? snapshot(live) : { ...registry.sessions[sessionId], web });
    }
    if (action === 'fork') {
      const parent = registry.sessions[sessionId];
      if (!parent) return fail(res, 404, 'not_found');
      if (sessions.get(sessionId)?.busy) return fail(res, 409, 'turn_in_progress');
      await acp.start();
      if (!Object.hasOwn(acp.agent.sessionCapabilities ?? {}, 'fork')) return fail(res, 501, 'not_supported');
      const result = await acp.request('session/fork', { sessionId, cwd: parent.cwd, mcpServers: [] });
      const childId = result?.sessionId;
      if (!stableId(childId) || Object.hasOwn(registry.sessions, childId)) return fail(res, 502, 'agent_error');
      const title = (parent.web?.title || parent.title || 'Antigravity session').slice(0, 192) + ' (fork)';
      registry.sessions[childId] = { sessionId: childId, cwd: parent.cwd, title, updatedAt: nowIso(),
        web: { projectId: parent.web?.projectId ?? null } };
      const child = ensureSession(childId, parent.cwd, title);
      await saveRegistry();
      return json(res, 200, snapshot(child));
    }
    if (action === 'side-chats') {
      const parent = registry.sessions[sessionId];
      if (parent.web?.sideChatParentId) return fail(res, 400, 'bad_request');
      const created = await createSession(parent.cwd, 'Side chat');
      const child = registry.sessions[created.sessionId];
      child.web.sideChatParentId = sessionId;
      const messages = (sessions.get(sessionId)?.messages ?? [])
        .filter(message => (message.role === 'user' || message.role === 'assistant') && message.text)
        .slice(-30).map(({ role, text }) => ({ role, text: text.slice(-2000) }));
      if (messages.length) child.handoff = {
        sourceId: sessionId, sourceKind: 'agy', title: parent.title,
        pending: true, truncated: false, messages,
      };
      await saveRegistry();
      return json(res, 200, publish(sessions.get(created.sessionId)));
    }

    const state = ensureSession(sessionId, registry.sessions[sessionId]?.cwd ?? ROOT, registry.sessions[sessionId]?.title ?? 'Antigravity session');

    if (action === 'goal') {
      const objective = String(body?.objective ?? '').trim();
      if (!objective || objective.length > 9600 || !['set','update','resume'].includes(body.action))
        return fail(res, 400, 'bad_request');
      const steering = body.action === 'update' && state.busy && state.goal?.status === 'active';
      if (!state.loaded || state.loading || state.permissions.length || pendingQuestion(state) ||
          (state.busy && !steering) || (!steering && state.queue.length)) return fail(res,409,'turn_in_progress');
      if (!state.commands.some(c => c.name === 'goal')) return fail(res,409,'goal_not_supported');
      const prompt = steering ? 'Updated goal objective:\n' + objective : '/goal ' + objective;
      void sendPrompt(sessionId, {prompt, steer:steering, goalUpdate:objective}).catch(() => publish(state, {error:'Goal delivery failed'}));
      return json(res, 202, {accepted:true,delivery:steering ? 'steered' : 'started'});
    }
    if (action === 'prompt') {
      if (body?.acceptOnly && (!String(body.prompt ?? '').trim() || !state.loaded || state.loading ||
          state.permissions.length || pendingQuestion(state))) return fail(res,409,'turn_in_progress');
      if (body?.steer === true && state.busy && !state.permissions.length) {
        void sendPrompt(sessionId, {prompt:body.prompt, steer:true}).catch(() => publish(state, {error:'Steer delivery failed'}));
        return json(res, 202, {accepted:true,delivery:'steered'});
      }
      if (body?.answerToolId != null && body.answerToolId !== pendingQuestion(state))
        return fail(res, 409, 'question_resolved');
      if (body?.enqueue && (state.busy || state.queue.length)) {
        if (state.queue.length >= 10) return fail(res, 409, 'queue_full');
        state.queue.push({ id: uid('q'), text: String(body.prompt ?? ''), imageCount: (body.images ?? []).length, images: body.images });
        publish(state);
        return json(res, 200, body.acceptOnly ? {accepted:true,delivery:'queued'} : snapshot(state));
      }
      // A relay needs an acknowledgement before a long model turn completes.
      if (body?.acceptOnly === true) {
        if (!String(body.prompt ?? '').trim()) return fail(res, 400, 'empty_prompt');
        if (state.busy || state.loading || state.queue.length || state.permissions.length || pendingQuestion(state) || !state.loaded)
          return fail(res, 409, 'turn_in_progress');
        void sendPrompt(sessionId, body).catch(() => publish(state, { error: 'Prompt delivery failed' }));
        return json(res, 202, { accepted: true });
      }
      return json(res, 200, await sendPrompt(sessionId, body));
    }
    if (action === 'cancel') {
      state.cancelling = true;
      publish(state);
      try { acp.notify('session/cancel', { sessionId }); } catch { /* ignore */ }
      state.cancelling = false;
      return json(res, 200, publish(state));
    }
    if (action === 'permission') {
      const permission = state.permissions.find(p => p.id === String(body?.requestId));
      if (!permission) return fail(res, 404, 'permission_not_found');
      state.permissions = state.permissions.filter(p => p !== permission);
      publish(state);
      try {
        acp.send({ jsonrpc: '2.0', id: Number(permission.id), result: { outcome: { outcome: 'selected', optionId: String(body?.optionId ?? '') } } });
      } catch (error) { return fail(res, 500, 'agent_error', String(error?.message ?? error)); }
      return json(res, 200, snapshot(state));
    }
    if (action === 'config') {
      state.configuring = true;
      publish(state);
      try {
        await acp.request('session/set_config_option', { sessionId, configId: body?.configId, value: body?.value });
        const option = state.configOptions.find(o => o.id === body?.configId);
        if (option) option.currentValue = String(body?.value ?? '');
        state.error = null;
      } catch (error) { state.error = String(error?.message ?? error); }
      finally { state.configuring = false; publish(state); }
      return json(res, 200, snapshot(state));
    }
    if (action === 'queue') {
      const kind = String(body?.action ?? '');
      if (kind === 'remove') state.queue = state.queue.filter(q => q.id !== body?.id);
      else if (kind === 'edit') { const item = state.queue.find(q => q.id === body?.id); if (item) item.text = String(body?.text ?? ''); }
      else if (kind === 'resume') { state.queuePaused = false; void drainQueue(state); }
      else if (kind === 'pause') state.queuePaused = true;
      publish(state);
      return json(res, 200, snapshot(state));
    }
    if (action === 'delete') {
      if (state.busy || state.queue.length || Object.values(registry.sessions).some(row => row.web?.sideChatParentId === sessionId)) {
        return fail(res, 409, 'turn_in_progress');
      }
      delete registry.sessions[sessionId];
      for (const folder of registry.collections) folder.sessionIds = folder.sessionIds.filter(id => id !== sessionId);
      await saveRegistry();
      sessions.delete(sessionId);
      try { await acp.request('session/close', { sessionId }, 5000).catch(() => {}); } catch { /* ignore */ }
      return json(res, 200, { deleted: true });
    }
    return fail(res, 404, 'not_found');
  }

  return fail(res, 404, 'not_found');
}

function stream(req, res, sessionId) {
  const state = ensureSession(sessionId, registry.sessions[sessionId]?.cwd ?? ROOT, registry.sessions[sessionId]?.title ?? 'Antigravity session');
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'private, no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'content-security-policy': CSP,
  });
  res.write('retry: 1500\n\n');
  res.write('event: state\ndata: ' + JSON.stringify(snapshot(state)) + '\n\n');
  state.subscribers.add(res);
  const keep = setInterval(() => { try { res.write(': keep-alive\n\n'); } catch { /* gone */ } }, 15000);
  req.on('close', () => { clearInterval(keep); state.subscribers.delete(res); });
}

// ---------------------------------------------------------------- boot
await fsp.mkdir(DATA_DIR, { recursive: true });
await fsp.mkdir(CONFIG_DIR, { recursive: true });
await loadRegistry();

const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    log('unhandled', error?.stack ?? error);
    if (!res.headersSent) fail(res, 500, 'internal'); else res.end();
  });
});

server.listen(PORT, HOST, () => {
  log(`agy-web listening on http://${HOST}:${PORT}`);
  log(`agent=${AGY_BIN} root=${ROOT} keyfile=${KEY_FILE}`);
  void acp.start().then(r => log('agent ready:', r?.agentInfo?.name, r?.agentInfo?.version)).catch(e => log('agent start failed:', String(e?.message ?? e)));
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { log('shutting down'); await acp.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); });
