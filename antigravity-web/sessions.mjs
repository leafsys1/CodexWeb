import path from 'node:path';
import { realpath, stat, readdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { availableValues, configOptions, RpcError } from './acp.mjs';

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const REALPATH_CACHE = new Map();
const REALPATH_TTL_MS = 60_000;

export async function workspacePath(root, requested = '.') {
  if (typeof requested !== 'string' || requested.length > 4096)
    throw new HttpError(400, 'Invalid workspace path');
  const resolvedInput = path.resolve(root, requested);
  const cacheKey = `${root}\0${resolvedInput}`;
  const cached = REALPATH_CACHE.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.at < REALPATH_TTL_MS) {
    if (cached.error) throw cached.error;
    return cached.value;
  }
  let resolved;
  try { resolved = await realpath(resolvedInput); }
  catch {
    const err = new HttpError(400, 'Workspace directory not found');
    rememberRealpath(cacheKey, null, err, now);
    throw err;
  }
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    const err = new HttpError(403, 'Workspace outside configured root');
    rememberRealpath(cacheKey, null, err, now);
    throw err;
  }
  if (!(await stat(resolved)).isDirectory()) {
    const err = new HttpError(400, 'Workspace must be a directory');
    rememberRealpath(cacheKey, null, err, now);
    throw err;
  }
  rememberRealpath(cacheKey, resolved, null, now);
  return resolved;
}

function rememberRealpath(key, value, error, at) {
  if (REALPATH_CACHE.size >= 512) {
    const first = REALPATH_CACHE.keys().next().value;
    if (first !== undefined) REALPATH_CACHE.delete(first);
  }
  REALPATH_CACHE.set(key, { value, error, at });
}

function decodeNativeWorkspacePath(value) {
  try {
    if (value.startsWith('file:')) return fileURLToPath(value);
    if (!path.isAbsolute(value) || !value.includes('%')) return null;
    const parts = value.split('/');
    const decoded = parts.map(part => decodeURIComponent(part));
    if (decoded.some((part, i) => /[/\\\0]/.test(part) ||
        (part !== parts[i] && (part === '.' || part === '..')))) return null;
    return decoded.join('/');
  } catch {
    return null;
  }
}

/** Older ACP releases return URI pathnames for some saved workspace folders. */
export async function nativeWorkspacePath(root, reported, createdCwd) {
  if (typeof reported !== 'string' || reported.length > 4096) throw new HttpError(400, 'Invalid workspace path');
  const decoded = decodeNativeWorkspacePath(reported);
  const candidates = reported.startsWith('file:') ? [decoded] : [reported, decoded];
  if (createdCwd === decoded && decoded !== reported) candidates.reverse();
  for (const candidate of new Set(candidates)) {
    if (candidate === null) continue;
    try { return await workspacePath(root, candidate); }
    catch (error) { if (!(error instanceof HttpError)) throw error; }
  }
  throw new HttpError(400, 'Conversation workspace directory unavailable');
}

export async function workspaceChildren(root, requested) {
  const cwd = await workspacePath(root, requested);
  const directories = [];
  for (const entry of await readdir(cwd, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
    const child = path.join(cwd, entry.name);
    try { await workspacePath(root, child); }
    catch { continue; }
    directories.push({ name: entry.name, path: child });
  }
  directories.sort((a, b) => a.name.localeCompare(b.name));
  return { root, cwd, parent: cwd === root ? null : path.dirname(cwd), directories };
}

function shortText(value, max = 256_000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}
function messageText(content) {
  if (content?.type === 'text') return shortText(content.text);
  if (content?.type === 'image') return '[Image]';
  if (content?.type === 'resource_link') return shortText(content.title || content.name || 'Resource');
  return '';
}
export function publicRpcError(err) {
  if (err?.code === -32000) return 'Google authentication required';
  if (/quota|rate.limit|resource_exhausted/i.test(String(err?.message || '')))
    return 'Antigravity model quota or rate limit reached.';
  if (/timed out/i.test(String(err?.message || ''))) return 'Antigravity request timed out.';
  return 'Antigravity CLI request failed. Retry or reopen the session.';
}
function bounded(value) {
  if (value === undefined || value === null) return null;
  try {
    const size = JSON.stringify(value).length;
    return size <= 64_000 ? value : '[Tool details exceed display limit]';
  } catch { return null; }
}
function publicTool(tool) {
  return {
    id: tool.toolCallId,
    title: shortText(tool.title || 'Agent tool', 4000),
    kind: shortText(tool.kind, 100),
    status: shortText(tool.status, 100),
    // ACP operation descriptions and diffs are rendered as plain text in browser.
    input: bounded(tool.rawInput),
    content: bounded(tool.content),
    locations: bounded(tool.locations)
  };
}
function newState(sessionId, cwd, title = '') {
  return {
    sessionId, cwd, title: title || '新对话', messages: [],
    configOptions: [], permissions: [], busy: false, loaded: false, loading: false, configuring: false,
    error: null, stopReason: null, activeCommand: null, streams: new Set(), streamSlim: new WeakMap(), timer: null, deltaTimer: null,
    pendingDeltas: [], lastMessage: null, promptSeq: 0, goalPausing: false, goalTurns: 0,
    commands: [], usage: null, queue: [], queuePaused: false, cancelling: false, revision: 0, web: {},
    goal: null, questionCount: 0, turnTimes: {}, activeAnswers: null,
    images: new Map(), imageBytes: 0
  };
}

function isAskQuestionTool(tool) {
  if (!tool) return false;
  const title = String(tool.title || '').trim();
  return title === 'Run ask_question' || /\bask_question\b/i.test(title);
}

function hasPendingAskQuestion(state) {
  if (!state || state.busy || !Array.isArray(state.messages) || !state.messages.length) return false;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const item = state.messages[i];
    if (!item) continue;
    if (item.role === 'user') return false;
    if (item.role === 'tool' && item.tool && isAskQuestionTool(item.tool)) {
      const st = String(item.tool.status || '').trim().toLowerCase();
      return !st || st === 'pending' || st === 'in_progress' || st === 'running';
    }
  }
  return false;
}

function slimTool(tool) {
  if (!tool) return tool;
  const hasDetails = tool.input != null || tool.content != null || tool.locations != null;
  const out = { id: tool.id, title: tool.title, kind: tool.kind, status: tool.status };
  if (isAskQuestionTool(tool) && tool.input != null) out.input = tool.input;
  if (hasDetails) out.hasDetails = true;
  return out;
}

function slimMessage(item) {
  if (!item || item.role !== 'tool' || !item.tool) return item;
  return { ...item, tool: slimTool(item.tool) };
}

function publicMetadata(value) {
  const { title, pinned, archived, attentionLabel, sideChatParentId, projectId } = value || {};
  const out = {};
  if (title !== undefined) out.title = title;
  if (pinned !== undefined) out.pinned = pinned;
  if (archived !== undefined) out.archived = archived;
  if (attentionLabel && typeof attentionLabel === 'object' && typeof attentionLabel.emoji === 'string') {
    out.attentionLabel = { emoji: attentionLabel.emoji, text: typeof attentionLabel.text === 'string' ? attentionLabel.text : '' };
  }
  if (typeof sideChatParentId === 'string' && sideChatParentId) out.sideChatParentId = sideChatParentId;
  if (typeof projectId === 'string' && projectId) out.projectId = projectId;
  return out;
}

function sanitizeAttentionLabel(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || typeof value.emoji !== 'string') {
    throw new HttpError(400, 'Invalid attention label');
  }
  const emoji = value.emoji.trim();
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  if (!emoji || emoji.length > 16 || text.length > 80) throw new HttpError(400, 'Invalid attention label');
  return { emoji, text };
}

function sideChatContextAttachment(parentId, messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const trimmed = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0 && trimmed.length < 200; i--) {
    const item = messages[i];
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.text !== 'string' || !item.text.trim()) continue;
    const text = item.text.slice(0, 16_000);
    if (chars + text.length > 90_000) break;
    chars += text.length;
    trimmed.push({ role: item.role, text });
  }
  if (!trimmed.length) return null;
  trimmed.reverse();
  return {
    type: 'resource',
    resource: {
      uri: `codexweb://agy-side-chat/${encodeURIComponent(parentId)}/context.txt`,
      mimeType: 'text/plain',
      text: 'Reference only. This is the parent Antigravity conversation history for context. ' +
        'Answer the user’s side-chat question concisely without claiming to mutate the parent session state.\n' +
        JSON.stringify(trimmed),
    },
  };
}

function codexHandoff(value) {
  if (value === undefined) return null;
  const { sourceId, title, messages, truncated } = value || {};
  if (typeof sourceId !== 'string' || !/^ses_[\w-]{1,40}$/.test(sourceId) || typeof title !== 'string' || title.length > 200 ||
      !Array.isArray(messages) || !messages.length || messages.length > 300 ||
      messages.some(entry => !entry || !['user', 'assistant'].includes(entry.role) ||
        typeof entry.text !== 'string' || !entry.text.trim()) ||
      messages.reduce((size, entry) => size + entry.text.length, 0) > 120_000) {
    throw new HttpError(400, 'Invalid Codex conversation history');
  }
  return { sourceId, title, truncated: truncated === true, pending: true,
    messages: messages.map(({ role, text }) => ({ role, text })) };
}

function handoffContext(handoff) {
  const isAgy = handoff.sourceKind === 'agy';
  return { type: 'resource', resource: {
    uri: isAgy
      ? `codexweb://agy-branch/${encodeURIComponent(handoff.sourceId)}/history.txt`
      : `codexweb://session/${handoff.sourceId}/history.txt`,
    mimeType: 'text/plain',
    text: (isAgy
      ? 'Reference only. These are the prior messages from the earlier Antigravity conversation before the user edited and reran their next turn. ' +
        'Continue seamlessly from this history and respond to the user’s revised prompt.\n'
      : 'Reference only. These are messages from a previous Codex conversation. ' +
        'Continue according to the current user request below or above this attachment.\n') +
      JSON.stringify(handoff.messages),
  } };
}

function collectPriorMessages(messages, beforeIndex) {
  const collected = [];
  let chars = 0;
  let truncated = false;
  for (let i = Math.min(beforeIndex, messages.length) - 1; i >= 0; i--) {
    const item = messages[i];
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.text !== 'string' || !item.text.trim()) continue;
    if (collected.length >= 200 || chars >= 100_000) { truncated = true; break; }
    let text = item.text;
    const remaining = 100_000 - chars;
    if (text.length > remaining) {
      text = text.slice(-remaining);
      truncated = true;
    }
    chars += text.length;
    collected.push({ role: item.role, text });
  }
  collected.reverse();
  return { messages: collected, truncated };
}

function sessionTitle(value) {
  if (typeof value !== 'string' || value.length > 200) throw new HttpError(400, 'Invalid session title');
  return value.trim();
}

const IMAGE_TYPES = new Map([
  ['image/png', bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))],
  ['image/jpeg', bytes => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))],
  ['image/webp', bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'],
  ['image/gif', bytes => /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))],
]);

function verifiedImageBytes(image) {
  const signature = IMAGE_TYPES.get(image?.mimeType);
  if (!signature || typeof image.data !== 'string' || image.data.length > 8 * 1024 * 1024 ||
      image.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) return null;
  const bytes = Buffer.from(image.data, 'base64');
  return signature(bytes) ? bytes : null;
}

function promptPayload(content, images, supportsImages) {
  if (typeof content !== 'string' || content.length > 200_000 || !Array.isArray(images) || images.length > 4)
    throw new HttpError(400, 'Invalid prompt');
  if (images.length && !supportsImages) throw new HttpError(400, 'This agent does not accept image prompts');
  const attachments = [];
  let imageBytes = 0;
  for (const image of images) {
    const bytes = verifiedImageBytes(image);
    if (!bytes) throw new HttpError(400, 'Invalid image attachment');
    imageBytes += bytes.length;
    if (imageBytes > 6 * 1024 * 1024) throw new HttpError(413, 'Image attachments exceed 6 MiB');
    attachments.push({ type: 'image', mimeType: image.mimeType, data: image.data });
  }
  if (!content.trim() && !attachments.length) throw new HttpError(400, 'Invalid prompt');
  return { content, attachments };
}
function message(state, role, text, id, attachment) {
  if (!text && !attachment) return;
  const last = state.messages.at(-1);
  let item = last;
  // Agent chunks with no message id still belong to the current same-role message.
  if (last?.role === role && state.lastMessage === last
      && (id ? last.id === id : !last.originalId)) {
    last.text = (last.text + text).slice(0, 1_000_000);
  } else {
    item = { role, text, id: id || randomUUID(), originalId: !!id };
    if (role === 'user') state.questionCount++;
    if (role === 'assistant' && state.activeAnswers) {
      item.timestamp = null;
      state.activeAnswers.add(item);
    }
    state.messages.push(item);
    if (state.messages.length > 1500) state.messages.shift();
    state.lastMessage = item;
  }
  if (attachment) item.images = [...(item.images || []), attachment];
  return item;
}

function textHash(text) {
  return createHash('sha256').update(text).digest('hex');
}

function answerHash(messages) {
  return textHash(Array.from(messages, item => item.text).join(''));
}

function restoreTimes(state) {
  let questionNumber = state.questionCount - state.messages.filter(item => item.role === 'user').length;
  let question, answers = [];
  const restore = () => {
    const time = state.turnTimes[questionNumber];
    // ACP v1 replays message content without timestamps or stable IDs on AGY.
    // Match both sides of the recorded turn before assigning its time.
    if (!time || !question || time.question !== textHash(question.text.trim()) || time.answer !== answerHash(answers)) return;
    question.timestamp = time.sentAt;
    for (const item of answers) item.timestamp = time.completedAt;
  };
  for (const item of state.messages) {
    if (item.role === 'user') {
      restore();
      questionNumber++;
      question = item;
      answers = [];
    } else if (item.role === 'assistant' && question) {
      answers.push(item);
    }
  }
  restore();
}

function rememberImage(state, image) {
  const bytes = verifiedImageBytes(image);
  if (!bytes || state.imageBytes + bytes.length > 32 * 1024 * 1024 || state.images.size >= 100) return null;
  const id = randomUUID();
  state.images.set(id, { bytes, mimeType: image.mimeType });
  state.imageBytes += bytes.length;
  return { id, mimeType: image.mimeType };
}

function messageChunk(state, role, update) {
  const attachment = update.content?.type === 'image' ? rememberImage(state, update.content) : null;
  return message(state, role, attachment ? '' : messageText(update.content), update.messageId, attachment);
}

export class SessionManager {
  states = new Map();
  history = new Map();
  #permissions = new Map();
  #deleting = new Set();
  #operations = 0;
  #changingSecurityPreset = false;
  #creating = 0;
  #initialUpdates = new Map();
  #listInFlight = null;
  #listInFlightGen = -1;
  #listCacheAt = 0;
  #listGeneration = 0;
  #listCacheTtlMs = 5000;
  constructor({ acp, root, metadata, collections = null }) {
    this.acp = acp;
    this.root = root;
    this.metadata = metadata;
    this.collections = collections;
    acp.on('notification', ({ method, params }) => {
      if (method === 'session/update') this.#update(params);
    });
    acp.on('request', message => this.#request(message));
    acp.on('disconnect', () => {
      this.#permissions.clear();
      this.#initialUpdates.clear();
      for (const state of this.states.values()) {
        if (state.goal?.status === 'active') {
          const extra = state.goalStartedAt ? Math.max(0, Date.now() - state.goalStartedAt) : 0;
          state.goalElapsedMs = (state.goalElapsedMs || 0) + extra;
          state.goalStartedAt = null;
          state.goalPausing = true;
          state.goal = { ...state.goal, status: 'paused' };
          void this.#saveGoal(state);
        }
        if (state.busy) state.error = 'Antigravity connection closed. Reopen the conversation to continue.';
        state.loaded = false;
        state.loading = false;
        state.configuring = false;
        state.busy = false;
        state.cancelling = false;
        state.activeCommand = null;
        state.queuePaused = state.queue.length > 0;
        state.permissions = [];
        this.changed(state);
      }
      this.history.clear();
      this.#listCacheAt = 0;
    });
  }
  active() {
    return this.#changingSecurityPreset || this.#operations > 0 ||
      [...this.states.values()].some(state => state.busy || state.loading || state.configuring);
  }
  async changeSecurityPreset(change) {
    if (this.active()) throw new HttpError(409, 'Wait for active conversations before changing the security preset');
    this.#changingSecurityPreset = true;
    try { await change(); } finally { this.#changingSecurityPreset = false; }
  }
  reset() {
    if (this.active()) throw new HttpError(409, 'Wait for active conversations before changing login');
    for (const state of this.states.values()) {
      clearTimeout(state.timer);
      for (const stream of state.streams) stream.end();
      state.streams.clear();
    }
    this.states.clear();
    this.history.clear();
    this.#listCacheAt = 0;
    this.#permissions.clear();
    this.acp.stop();
  }
  async operation(fn) {
    if (this.#changingSecurityPreset) throw new HttpError(409, 'Antigravity is changing its security preset');
    this.#operations++;
    try { return await fn(); } finally { this.#operations--; }
  }
  async pauseActiveGoals() {
    const writes = [];
    for (const state of this.states.values()) {
      if (state.goal?.status !== 'active') continue;
      const extra = state.goalStartedAt ? Math.max(0, Date.now() - state.goalStartedAt) : 0;
      state.goalElapsedMs = (state.goalElapsedMs || 0) + extra;
      state.goalStartedAt = null;
      state.goalPausing = true;
      state.goal = { ...state.goal, status: 'paused' };
      writes.push(this.#saveGoal(state));
    }
    if (writes.length) await Promise.allSettled(writes);
  }
  snapshot(state, { slim = false } = {}) {
    const activeStartedAt = state.goal?.status === 'active' && state.goalStartedAt ? state.goalStartedAt : null;
    return {
      sessionId: state.sessionId, cwd: state.cwd, title: state.title,
      messages: slim ? state.messages.map(slimMessage) : state.messages, configOptions: state.configOptions,
      permissions: state.permissions, busy: state.busy, loading: state.loading,
      loaded: state.loaded, configuring: state.configuring, error: state.error, stopReason: state.stopReason, activeCommand: state.activeCommand,
      commands: state.commands, usage: state.usage, web: state.web, revision: state.revision,
      goal: state.goal,
      goalElapsedMs: (state.goalElapsedMs || 0) + (activeStartedAt ? Math.max(0, Date.now() - activeStartedAt) : 0),
      goalStartedAt: activeStartedAt,
      goalTurns: state.goalTurns || 0,
      supportsFork: Boolean(this.acp.initialized?.agentCapabilities?.sessionCapabilities?.fork),
      handoff: state.handoff ? {
        sourceId: state.handoff.sourceId, sourceKind: state.handoff.sourceKind || 'codex', title: state.handoff.title,
        truncated: state.handoff.truncated, pending: state.handoff.pending, count: state.handoff.messages.length,
      } : null,
      cancelling: state.cancelling, queuePaused: state.queuePaused,
      queue: state.queue.map(({ id, content, attachments }) => ({ id, text: content, imageCount: attachments.length }))
    };
  }
  getTool(state, toolId) {
    if (typeof toolId !== 'string' || !toolId) throw new HttpError(400, 'Invalid tool id');
    const item = state.messages.find(m => m.role === 'tool' && m.id === toolId);
    if (!item?.tool) throw new HttpError(404, 'Tool details unavailable');
    return item.tool;
  }
  changed(state) {
    state.revision++;
    if (state.deltaTimer) {
      clearTimeout(state.deltaTimer);
      state.deltaTimer = null;
    }
    state.pendingDeltas = [];
    if (state.timer || !state.streams.size) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      let fullEvent = null;
      let slimEvent = null;
      for (const response of state.streams) {
        // A disconnected or slow browser must not accumulate unbounded buffers.
        if (response.destroyed || response.writableLength > 2_000_000) {
          state.streams.delete(response); response.destroy();
          continue;
        }
        const isSlim = state.streamSlim.get(response) === true;
        if (isSlim) {
          if (!slimEvent) slimEvent = 'event: state\ndata: ' + JSON.stringify(this.snapshot(state, { slim: true })) + '\n\n';
          response.write(slimEvent);
        } else {
          if (!fullEvent) fullEvent = 'event: state\ndata: ' + JSON.stringify(this.snapshot(state)) + '\n\n';
          response.write(fullEvent);
        }
      }
    }, 50);
  }
  #invalidateListCache() {
    this.#listCacheAt = 0;
    this.#listGeneration++;
  }
  #flushDeltaTimer(state) {
    if (state.deltaTimer) return;
    state.deltaTimer = setTimeout(() => {
      state.deltaTimer = null;
      const deltas = state.pendingDeltas;
      state.pendingDeltas = [];
      if (!deltas.length || !state.streams.size) return;
      let fullEvent = null;
      let slimEvent = null;
      for (const response of state.streams) {
        if (response.destroyed || response.writableLength > 2_000_000) {
          state.streams.delete(response); response.destroy();
          continue;
        }
        const isSlim = state.streamSlim.get(response) === true;
        if (isSlim) {
          if (!slimEvent) {
            const slimDeltas = deltas.map(d => d.kind === 'tool' && d.item ? { ...d, item: slimMessage(d.item) } : d);
            slimEvent = 'event: delta\ndata: ' + JSON.stringify({ revision: state.revision, deltas: slimDeltas }) + '\n\n';
          }
          response.write(slimEvent);
        } else {
          if (!fullEvent) fullEvent = 'event: delta\ndata: ' + JSON.stringify({ revision: state.revision, deltas }) + '\n\n';
          response.write(fullEvent);
        }
      }
    }, 35);
  }
  emitDelta(state, item, delta, isNew) {
    state.revision++;
    if (!state.streams.size || state.timer) return;
    const prev = state.pendingDeltas.at(-1);
    if (!isNew && prev && (!prev.kind || prev.kind === 'text') && prev.id === item.id && prev.role === item.role) {
      prev.delta += delta;
    } else {
      state.pendingDeltas.push({ id: item.id, role: item.role, delta, isNew, timestamp: item.timestamp ?? null });
    }
    this.#flushDeltaTimer(state);
  }
  emitToolDelta(state, item) {
    state.revision++;
    if (!state.streams.size || state.timer) return;
    const idx = state.pendingDeltas.findIndex(d => d.kind === 'tool' && d.item?.id === item.id);
    const entry = { kind: 'tool', item };
    if (idx >= 0) state.pendingDeltas[idx] = entry;
    else state.pendingDeltas.push(entry);
    this.#flushDeltaTimer(state);
  }
  emitUsageDelta(state, usage) {
    state.revision++;
    if (!state.streams.size || state.timer) return;
    const idx = state.pendingDeltas.findIndex(d => d.kind === 'usage');
    const entry = { kind: 'usage', usage };
    if (idx >= 0) state.pendingDeltas[idx] = entry;
    else state.pendingDeltas.push(entry);
    this.#flushDeltaTimer(state);
  }
  subscribe(state, response, sinceRevision = null, { slim = false } = {}) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform', 'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    state.streamSlim.set(response, slim === true);
    if (Number.isInteger(sinceRevision) && sinceRevision === state.revision && !state.timer && !state.pendingDeltas.length) {
      response.write('event: sync\ndata: ' + JSON.stringify({ revision: state.revision, loaded: state.loaded, busy: state.busy }) + '\n\n');
    } else {
      response.write('event: state\ndata: ' + JSON.stringify(this.snapshot(state, { slim })) + '\n\n');
    }
    state.streams.add(response);
    const heartbeat = setInterval(() => {
      if (response.writableLength > 2_000_000) response.destroy();
      else response.write(': heartbeat\n\n');
    }, 15000);
    heartbeat.unref?.();
    response.on('close', () => { clearInterval(heartbeat); state.streams.delete(response); state.streamSlim.delete(response); });
  }
  list({ force = false } = {}) { return this.operation(() => this.#list({ force })); }
  #list({ force = false } = {}) {
    if (!force && this.#listCacheAt > 0 && Date.now() - this.#listCacheAt < this.#listCacheTtlMs && this.acp.initialized) {
      const result = [];
      for (const item of this.history.values()) {
        if (item.web?.sideChatParentId) continue;
        const state = this.states.get(item.sessionId);
        result.push(state ? {
          ...item,
          title: state.title || item.title,
          updatedAt: state.updatedAt || item.updatedAt,
          web: state.web ?? item.web,
          running: state.busy === true,
          needsApproval: Boolean(state.permissions.length),
        } : item);
      }
      return Promise.resolve(result);
    }
    if (this.#listInFlight && this.#listInFlightGen === this.#listGeneration) return this.#listInFlight;
    const gen = this.#listGeneration;
    const task = this.#runList(gen).finally(() => {
      if (this.#listInFlight === task) {
        this.#listInFlight = null;
        this.#listInFlightGen = -1;
      }
    });
    this.#listInFlight = task;
    this.#listInFlightGen = gen;
    return task;
  }
  async #runList(gen = this.#listGeneration) {
    await this.acp.start();
    const metadata = await this.metadata.all();
    const history = new Map();
    const listed = new Set();
    let cursor;
    const seenCursors = new Set();
    do {
      const result = await this.acp.request('session/list', cursor ? { cursor } : {}, 15000);
      for (const item of result?.sessions || []) {
        if (typeof item.sessionId !== 'string') continue;
        if (metadata.get(item.sessionId)?.deletedAt) {
          listed.add(item.sessionId);
          continue;
        }
        if (typeof item.cwd !== 'string' || !item.cwd) continue;
        let cwd;
        try { cwd = await nativeWorkspacePath(this.root, item.cwd, metadata.get(item.sessionId)?.createdCwd); }
        catch { continue; }
        const additional = item.additionalDirectories || [];
        let allowed = true;
        for (const dir of additional) {
          try { await nativeWorkspacePath(this.root, dir); }
          catch { allowed = false; break; }
        }
        if (!allowed) continue;
        listed.add(item.sessionId);
        const state = this.states.get(item.sessionId);
        history.set(item.sessionId, {
          sessionId: item.sessionId, cwd, title: shortText(item.title || state?.title || '对话', 4000),
          updatedAt: item.updatedAt || state?.updatedAt || null, web: publicMetadata(metadata.get(item.sessionId)),
          running: state?.busy === true, needsApproval: Boolean(state?.permissions.length || hasPendingAskQuestion(state))
        });
      }
      const next = result?.nextCursor;
      if (seenCursors.has(next) || history.size >= 3000 || seenCursors.size >= 30) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
    // Some CLI versions omit newly created conversations until their first turn.
    // A binding recorded at creation lets those conversations survive reconnects.
    for (const [sessionId, record] of metadata) {
      if (listed.has(sessionId) || record?.deletedAt || typeof record?.createdCwd !== 'string') continue;
      let cwd;
      try { cwd = await workspacePath(this.root, record.createdCwd); }
      catch { continue; }
      const state = this.states.get(sessionId);
      history.set(sessionId, {
        sessionId, cwd, title: state?.title || '新对话', updatedAt: state?.updatedAt || record.createdAt || null,
        web: publicMetadata(record), running: state?.busy === true, needsApproval: Boolean(state?.permissions.length || hasPendingAskQuestion(state)),
      });
    }
    for (const state of this.states.values()) {
      if (state.loaded && !listed.has(state.sessionId) && !history.has(state.sessionId)) history.set(state.sessionId, {
      sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: state.updatedAt || null,
      web: publicMetadata(metadata.get(state.sessionId)), running: state.busy, needsApproval: Boolean(state.permissions.length || hasPendingAskQuestion(state))
      });
    }
    const currentMetadata = await this.metadata.all();
    for (const id of history.keys()) {
      if (currentMetadata.get(id)?.deletedAt || this.#deleting.has(id)) history.delete(id);
    }
    this.history = history;
    this.#listCacheAt = gen === this.#listGeneration ? Date.now() : 0;
    return [...history.values()].filter(item => !item.web?.sideChatParentId);
  }
  async listSideChats(parentId) {
    await this.#list();
    return [...this.history.values()]
      .filter(item => item.web?.sideChatParentId === parentId)
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }
  createSideChat(parentId, { title, prompt } = {}) {
    return this.operation(() => this.#createSideChat(parentId, { title, prompt }));
  }
  async #createSideChat(parentId, { title, prompt } = {}) {
    let parent = this.states.get(parentId);
    if (!parent) {
      await this.#list();
      const item = this.history.get(parentId);
      if (!item) throw new HttpError(404, 'Parent conversation unavailable', 'session_not_found');
      parent = { sessionId: parentId, cwd: item.cwd, title: item.title, messages: [] };
    }
    const label = title !== undefined ? sessionTitle(title) : '';
    await this.acp.start();
    const supportsContext = this.acp.initialized?.agentCapabilities?.promptCapabilities?.embeddedContext === true;
    const contextAttachment = supportsContext ? sideChatContextAttachment(parentId, parent.messages) : null;
    this.#creating++;
    try {
      const result = await this.acp.request('session/new', { cwd: parent.cwd, mcpServers: [] });
      if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP session response');
      const state = newState(result.sessionId, parent.cwd, label || '侧边聊天');
      state.configOptions = configOptions(result);
      // Inherit parent session's model / thinking level / mode as initial default (user can still switch freely).
      for (const srcOpt of parent.configOptions || []) {
        if (!srcOpt || srcOpt.type !== 'select' || !srcOpt.currentValue) continue;
        const dstOpt = state.configOptions.find(o => o.id === srcOpt.id);
        if (!dstOpt || dstOpt.currentValue === srcOpt.currentValue) continue;
        if (!availableValues(dstOpt).some(o => o.value === srcOpt.currentValue)) continue;
        try {
          if (dstOpt.legacy === 'mode') {
            await this.acp.request('session/set_mode', { sessionId: state.sessionId, modeId: srcOpt.currentValue });
            dstOpt.currentValue = srcOpt.currentValue;
          } else if (dstOpt.legacy === 'model') {
            await this.acp.request('session/set_model', { sessionId: state.sessionId, modelId: srcOpt.currentValue });
            dstOpt.currentValue = srcOpt.currentValue;
          } else {
            const cfgRes = await this.acp.request('session/set_config_option', {
              sessionId: state.sessionId, configId: dstOpt.id, value: srcOpt.currentValue,
            });
            if (Array.isArray(cfgRes?.configOptions)) state.configOptions = cfgRes.configOptions;
            else dstOpt.currentValue = srcOpt.currentValue;
          }
        } catch { /* best-effort config carry-over */ }
      }
      state.sideChatContext = contextAttachment;
      this.states.set(state.sessionId, state);
      const createdAt = new Date().toISOString();
      state.web = publicMetadata(await this.metadata.update(state.sessionId, {
        createdCwd: parent.cwd,
        createdAt,
        sideChatParentId: parentId,
        ...(label ? { title: label } : {}),
      }));
      state.updatedAt = createdAt;
      state.loaded = true;
      this.history.set(state.sessionId, {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: createdAt,
        web: state.web, running: false, needsApproval: false,
      });
      this.#invalidateListCache();
      for (const update of this.#initialUpdates.get(state.sessionId) || []) this.#update(update);
      this.#initialUpdates.delete(state.sessionId);
      if (typeof prompt === 'string' && prompt.trim()) {
        this.#startPrompt(state, promptPayload(prompt, [], this.supportsImages()));
      }
      return this.snapshot(state);
    } finally {
      if (--this.#creating === 0) this.#initialUpdates.clear();
    }
  }
  status() { return this.operation(() => this.#status()); }
  async #status() {
    if (this.acp.initialized && this.#listCacheAt > 0) {
      return {
        authenticated: true,
        version: this.acp.initialized?.agentInfo?.version || null,
        images: this.supportsImages(),
      };
    }
    try {
      await this.#list();
      return { authenticated: true, version: this.acp.initialized?.agentInfo?.version || null,
        images: this.supportsImages() };
    } catch (err) {
      if (err instanceof RpcError && err.code === -32000)
        return { authenticated: false, version: this.acp.initialized?.agentInfo?.version || null };
      throw err;
    }
  }
  supportsImages() {
    return this.acp.initialized?.agentCapabilities?.promptCapabilities?.image === true;
  }
  create(requested, requestedTitle, imported) { return this.operation(() => this.#create(requested, requestedTitle, imported)); }
  async #create(requested, requestedTitle, imported) {
    const title = requestedTitle === undefined ? '' : sessionTitle(requestedTitle);
    const handoff = codexHandoff(imported);
    const cwd = await workspacePath(this.root, requested);
    await this.acp.start();
    if (handoff && !this.acp.initialized?.agentCapabilities?.promptCapabilities?.embeddedContext)
      throw new HttpError(400, 'This Antigravity version does not support conversation context attachments');
    this.#creating++;
    try {
      const result = await this.acp.request('session/new', { cwd, mcpServers: [] });
      if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP session response');
      const state = newState(result.sessionId, cwd);
      state.handoff = handoff;
      state.configOptions = configOptions(result);
      this.states.set(state.sessionId, state);
      const createdAt = new Date().toISOString();
      state.web = publicMetadata(await this.metadata.update(state.sessionId, {
        createdCwd: cwd, createdAt, ...(title ? { title } : {}), ...(handoff ? { handoff } : {}),
      }));
      state.updatedAt = createdAt;
      state.loaded = true;
      this.history.set(state.sessionId, {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: createdAt,
        web: state.web, running: false, needsApproval: false,
      });
      this.#invalidateListCache();
      for (const update of this.#initialUpdates.get(state.sessionId) || []) this.#update(update);
      this.#initialUpdates.delete(state.sessionId);
      return this.snapshot(state);
    } finally {
      if (--this.#creating === 0) this.#initialUpdates.clear();
    }
  }
  open(id, sinceRevision = null, { slim = false } = {}) { return this.operation(() => this.#open(id, sinceRevision, { slim })); }
  async #open(id, sinceRevision = null, { slim = false } = {}) {
    if (this.#deleting.has(id)) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    let state = this.states.get(id);
    if (state?.loaded || state?.loading) {
      if (state.loaded && Number.isInteger(sinceRevision) && sinceRevision === state.revision) {
        return { unchanged: true, sessionId: state.sessionId, revision: state.revision, loaded: state.loaded, busy: state.busy };
      }
      return this.snapshot(state, { slim });
    }
    if (!this.history.has(id)) await this.#list({ force: true });
    if (this.#deleting.has(id)) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    state = this.states.get(id);
    if (state?.loaded || state?.loading) return this.snapshot(state);
    const item = this.history.get(id);
    if (!item) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    if (!state) {
      state = newState(id, item.cwd, item.title);
      this.states.set(id, state);
    } else {
      state.cwd = item.cwd;
      state.messages = [];
      state.questionCount = 0;
      state.lastMessage = null;
      state.permissions = [];
      state.commands = [];
      state.usage = null;
      state.images.clear();
      state.imageBytes = 0;
    }
    state.web = item.web;
    state.loading = true;
    state.error = null;
    try {
      const record = (await this.metadata.all()).get(id);
      const savedGoal = record?.goal;
      state.turnTimes = record?.turnTimes || {};
      state.handoff = record?.handoff || null;
      state.goalElapsedMs = Number.isFinite(record?.goalMeta?.elapsedMs) ? record.goalMeta.elapsedMs : 0;
      state.goalTurns = Number.isFinite(record?.goalMeta?.turns) ? record.goalMeta.turns : 0;
      if (savedGoal?.status === 'active' || savedGoal?.status === 'stopped') {
        state.goal = { ...savedGoal, status: 'paused' };
        await this.#saveGoal(state);
      } else state.goal = savedGoal || null;
      const result = await this.acp.request('session/load', { sessionId: id, cwd: item.cwd, mcpServers: [] });
      restoreTimes(state);
      state.configOptions = configOptions(result);
      state.loaded = true;
    } catch (err) {
      this.states.delete(id);
      throw err;
    } finally {
      state.loading = false;
      state.lastMessage = null;
      this.changed(state);
    }
    return this.snapshot(state, { slim });
  }
  get(id) {
    const state = this.#deleting.has(id) ? undefined : this.states.get(id);
    if (!state) throw new HttpError(404, 'Conversation is not loaded');
    return state;
  }
  remove(id) { return this.operation(() => this.#remove(id)); }
  async #remove(id) {
    if ((await this.metadata.all()).get(id)?.deletedAt) return { deleted: id };
    await this.#list();
    if (!this.history.has(id)) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    const state = this.states.get(id);
    if (this.#deleting.has(id) || state?.busy || state?.loading || state?.configuring || state?.queue.length)
      throw new HttpError(409, 'Wait for the turn and queued messages before deleting the conversation');
    this.#deleting.add(id);
    try {
      await this.metadata.update(id, { deletedAt: new Date().toISOString() });
      if (state) {
        clearTimeout(state.timer);
        for (const stream of state.streams) stream.end();
        state.streams.clear();
        this.states.delete(id);
      }
      this.history.delete(id);
      this.#invalidateListCache();
      return { deleted: id };
    } finally {
      this.#deleting.delete(id);
    }
  }
  setConfig(state, configId, value) { return this.operation(() => this.#setConfig(state, configId, value)); }
  async #setConfig(state, configId, value) {
    if (!state.loaded || state.busy || state.configuring) throw new HttpError(409, 'Conversation settings unavailable during a turn');
    const option = state.configOptions.find(o => o.id === configId);
    if (!option || option.type !== 'select' || !availableValues(option).some(o => o.value === value))
      throw new HttpError(400, 'Config value is not offered by the current agent');
    state.configuring = true;
    this.changed(state);
    try {
    if (option.legacy === 'mode') {
      await this.acp.request('session/set_mode', { sessionId: state.sessionId, modeId: value });
      option.currentValue = value;
    } else if (option.legacy === 'model') {
      await this.acp.request('session/set_model', { sessionId: state.sessionId, modelId: value });
      option.currentValue = value;
    } else {
      const result = await this.acp.request('session/set_config_option', { sessionId: state.sessionId, configId, value });
      if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions;
      else option.currentValue = value;
    }
    } finally {
      state.configuring = false;
      this.changed(state);
    }
    return this.snapshot(state);
  }
  async setMetadata(stateOrId, input) {
    const id = typeof stateOrId === 'string' ? stateOrId : stateOrId.sessionId;
    const state = typeof stateOrId === 'string' ? this.states.get(id) : stateOrId;
    if (!state) {
      await this.#list();
      if (!this.history.has(id)) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    }
    const patch = {};
    if (Object.hasOwn(input, 'title')) {
      patch.title = sessionTitle(input.title);
      if (!patch.title) throw new HttpError(400, 'Invalid session title');
    }
    for (const flag of ['pinned', 'archived']) {
      if (!Object.hasOwn(input, flag)) continue;
      if (typeof input[flag] !== 'boolean') throw new HttpError(400, 'Invalid session option');
      patch[flag] = input[flag];
    }
    if (Object.hasOwn(input, 'attentionLabel')) {
      patch.attentionLabel = sanitizeAttentionLabel(input.attentionLabel);
    }
    if (Object.hasOwn(input, 'projectId')) {
      if (input.projectId === null || input.projectId === '') {
        patch.projectId = null;
      } else if (typeof input.projectId === 'string' && input.projectId.trim().length > 0 && input.projectId.length <= 120) {
        patch.projectId = input.projectId.trim();
      } else {
        throw new HttpError(400, 'Invalid project id');
      }
    }
    if (!Object.keys(patch).length) throw new HttpError(400, 'No session options supplied');
    const saved = publicMetadata(await this.metadata.update(id, patch));
    if (state) {
      state.web = saved;
      this.changed(state);
      return this.snapshot(state);
    }
    const item = this.history.get(id);
    if (item) item.web = saved;
    return { sessionId: id, web: saved };
  }
  async batchMetadata(input) {
    const ids = Array.isArray(input?.ids) ? [...new Set(input.ids.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 200))] : [];
    if (!ids.length || ids.length > 100) throw new HttpError(400, 'Invalid session ids');
    const patch = {};
    for (const flag of ['pinned', 'archived']) {
      if (!Object.hasOwn(input, flag)) continue;
      if (typeof input[flag] !== 'boolean') throw new HttpError(400, 'Invalid session option');
      patch[flag] = input[flag];
    }
    if (!Object.keys(patch).length) throw new HttpError(400, 'No session options supplied');
    await this.#list();
    const updated = [];
    for (const id of ids) {
      if (!this.history.has(id)) continue;
      const saved = publicMetadata(await this.metadata.update(id, patch));
      const state = this.states.get(id);
      if (state) {
        state.web = saved;
        this.changed(state);
      }
      const hist = this.history.get(id);
      if (hist) hist.web = saved;
      updated.push(id);
    }
    return { updated };
  }
  fork(id) { return this.operation(() => this.#fork(id)); }
  editRerun(state, input) { return this.operation(() => this.#editRerun(state, input)); }
  async #editRerun(source, input) {
    if (!source?.loaded || source.loading || source.configuring || this.#changingSecurityPreset)
      throw new HttpError(409, 'Conversation unavailable');
    const mode = input?.mode === 'replace' ? 'replace' : 'fork';
    if (mode === 'replace' && (source.busy || source.queue.length)) {
      throw new HttpError(409, 'Wait for the turn and queued messages before replacing the conversation');
    }
    const messageId = typeof input?.messageId === 'string' ? input.messageId : '';
    const prompt = typeof input?.prompt === 'string' ? input.prompt : '';
    if (!messageId) throw new HttpError(400, 'Invalid message id');
    const payload = promptPayload(prompt, [], this.supportsImages());
    const idx = source.messages.findIndex(item => item.id === messageId && item.role === 'user');
    if (idx < 0) throw new HttpError(404, 'Message not found');
    const { messages: priorMessages, truncated } = collectPriorMessages(source.messages, idx);
    await this.acp.start();
    if (priorMessages.length && !this.acp.initialized?.agentCapabilities?.promptCapabilities?.embeddedContext) {
      throw new HttpError(400, 'This Antigravity version does not support conversation context attachments');
    }
    const sourceTitle = (source.web?.title || source.title || '对话').slice(0, 170);
    const handoff = priorMessages.length ? {
      sourceId: source.sessionId,
      sourceKind: 'agy',
      title: sourceTitle,
      truncated,
      pending: true,
      messages: priorMessages,
    } : null;
    this.#creating++;
    try {
      const result = await this.acp.request('session/new', { cwd: source.cwd, mcpServers: [] });
      if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP session response');
      const title = mode === 'replace'
        ? (source.web?.title || source.title || payload.content.trim().slice(0, 80) || '对话').slice(0, 200)
        : (priorMessages.length
            ? `${sourceTitle} (重跑)`.slice(0, 200)
            : payload.content.trim().slice(0, 80) || sourceTitle);
      const state = newState(result.sessionId, source.cwd, title);
      state.handoff = handoff;
      if (source.web?.sideChatParentId && !handoff) {
        const parentState = this.states.get(source.web.sideChatParentId);
        if (parentState?.messages?.length && this.acp.initialized?.agentCapabilities?.promptCapabilities?.embeddedContext === true) {
          state.sideChatContext = sideChatContextAttachment(source.web.sideChatParentId, parentState.messages);
        }
      }
      state.configOptions = configOptions(result);
      // Carry over selected model / thinking level / mode from the source session on replace/fork
      for (const srcOpt of source.configOptions || []) {
        if (!srcOpt || srcOpt.type !== 'select' || !srcOpt.currentValue) continue;
        const dstOpt = state.configOptions.find(o => o.id === srcOpt.id);
        if (!dstOpt || dstOpt.currentValue === srcOpt.currentValue) continue;
        if (!availableValues(dstOpt).some(o => o.value === srcOpt.currentValue)) continue;
        try {
          if (dstOpt.legacy === 'mode') {
            await this.acp.request('session/set_mode', { sessionId: state.sessionId, modeId: srcOpt.currentValue });
            dstOpt.currentValue = srcOpt.currentValue;
          } else if (dstOpt.legacy === 'model') {
            await this.acp.request('session/set_model', { sessionId: state.sessionId, modelId: srcOpt.currentValue });
            dstOpt.currentValue = srcOpt.currentValue;
          } else {
            const cfgRes = await this.acp.request('session/set_config_option', {
              sessionId: state.sessionId, configId: dstOpt.id, value: srcOpt.currentValue,
            });
            if (Array.isArray(cfgRes?.configOptions)) state.configOptions = cfgRes.configOptions;
            else dstOpt.currentValue = srcOpt.currentValue;
          }
        } catch { /* best-effort config carry-over */ }
      }
      this.states.set(state.sessionId, state);
      const createdAt = new Date().toISOString();
      const carriedMeta = {
        createdCwd: source.cwd,
        createdAt,
        title,
        ...(source.web?.sideChatParentId ? { sideChatParentId: source.web.sideChatParentId } : {}),
        ...(handoff ? { handoff } : {}),
      };
      if (mode === 'replace') {
        if (source.web?.pinned) carriedMeta.pinned = true;
        if (source.web?.archived) carriedMeta.archived = true;
        if (source.web?.attentionLabel) carriedMeta.attentionLabel = source.web.attentionLabel;
        if (source.web?.projectId) carriedMeta.projectId = source.web.projectId;
        if (source.goal) {
          state.goal = { ...source.goal, status: source.goal.status === 'active' ? 'paused' : source.goal.status };
          state.goalElapsedMs = source.goalElapsedMs || 0;
          state.goalTurns = source.goalTurns || 0;
          carriedMeta.goal = state.goal;
          carriedMeta.goalMeta = { elapsedMs: state.goalElapsedMs, turns: state.goalTurns };
        }
      }
      state.web = publicMetadata(await this.metadata.update(state.sessionId, carriedMeta));
      state.updatedAt = createdAt;
      state.loaded = true;
      this.history.set(state.sessionId, {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: createdAt,
        web: state.web, running: false, needsApproval: false,
      });
      for (const update of this.#initialUpdates.get(state.sessionId) || []) this.#update(update);
      this.#initialUpdates.delete(state.sessionId);

      let replacedSessionId = null;
      if (mode === 'replace') {
        replacedSessionId = source.sessionId;
        await this.collections?.replaceMember(source.sessionId, state.sessionId).catch(() => {});
        await this.metadata.update(source.sessionId, { deletedAt: createdAt });
        clearTimeout(source.timer);
        if (source.deltaTimer) clearTimeout(source.deltaTimer);
        for (const stream of source.streams) stream.end();
        source.streams.clear();
        this.states.delete(source.sessionId);
        this.history.delete(source.sessionId);
      }

      this.#invalidateListCache();
      this.#startPrompt(state, payload);
      return { ...this.snapshot(state), replacedSessionId };
    } finally {
      if (--this.#creating === 0) this.#initialUpdates.clear();
    }
  }
  async #fork(id) {
    await this.acp.start();
    if (!this.acp.initialized?.agentCapabilities?.sessionCapabilities?.fork) {
      throw new HttpError(400, 'This Antigravity version does not support session fork');
    }
    let source = this.states.get(id);
    if (!source) {
      if (!this.history.has(id)) await this.#list();
      const item = this.history.get(id);
      if (!item) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
      source = { sessionId: id, cwd: item.cwd, title: item.web?.title || item.title };
    }
    this.#creating++;
    try {
      const result = await this.acp.request('session/fork', { sessionId: id, cwd: source.cwd, mcpServers: [] });
      if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP fork response');
      const baseTitle = (source.web?.title || source.title || '对话').slice(0, 170);
      const title = `${baseTitle} (Fork)`;
      const state = newState(result.sessionId, source.cwd, title);
      state.configOptions = configOptions(result);
      this.states.set(state.sessionId, state);
      const createdAt = new Date().toISOString();
      state.web = publicMetadata(await this.metadata.update(state.sessionId, {
        createdCwd: source.cwd,
        createdAt,
        title,
      }));
      state.updatedAt = createdAt;
      state.loaded = true;
      this.history.set(state.sessionId, {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: createdAt,
        web: state.web, running: false, needsApproval: false,
      });
      this.#invalidateListCache();
      for (const update of this.#initialUpdates.get(state.sessionId) || []) this.#update(update);
      this.#initialUpdates.delete(state.sessionId);
      return this.snapshot(state);
    } finally {
      if (--this.#creating === 0) this.#initialUpdates.clear();
    }
  }
  async setGoalDraft(state, input) {
    if (!state.loaded || state.loading || state.configuring) {
      throw new HttpError(409, 'Conversation unavailable');
    }
    const action = typeof input?.action === 'string' ? input.action : null;
    if (action === 'delete' || (!action && (input?.objective === null || input?.objective === ''))) {
      state.goalPausing = false;
      state.goal = null;
      state.goalTurns = 0;
      await this.#saveGoal(state);
      if (input?.stopIfRunning === true && state.busy && !state.cancelling) {
        this.acp.notify('session/cancel', { sessionId: state.sessionId });
        this.#cancelPermissions(state);
        state.cancelling = true;
        state.queuePaused = state.queue.length > 0;
      }
      this.changed(state);
      return this.snapshot(state);
    }
    if (action === 'pause') {
      if (!state.goal) throw new HttpError(404, 'No active goal to pause');
      const extra = state.goalStartedAt ? Math.max(0, Date.now() - state.goalStartedAt) : 0;
      state.goalElapsedMs = (state.goalElapsedMs || 0) + extra;
      state.goalStartedAt = null;
      state.goal = {
        objective: state.goal.objective,
        status: 'paused',
        ...(state.goal.budgetTokens ? { budgetTokens: state.goal.budgetTokens } : {}),
      };
      state.goalPausing = true;
      await this.#saveGoal(state);
      if (state.busy && !state.cancelling) {
        this.acp.notify('session/cancel', { sessionId: state.sessionId });
        this.#cancelPermissions(state);
        state.cancelling = true;
      }
      this.changed(state);
      return this.snapshot(state);
    }
    if (action === 'resume') {
      if (!state.goal) throw new HttpError(404, 'No goal to resume');
      if (state.busy) return this.snapshot(state);
      const objective = typeof input?.objective === 'string' && input.objective.trim()
        ? input.objective.trim().slice(0, 10_000) : state.goal.objective;
      const budgetTokens = Object.hasOwn(input || {}, 'budgetTokens')
        ? (Number.isInteger(input.budgetTokens) && input.budgetTokens > 0 ? input.budgetTokens : undefined)
        : state.goal.budgetTokens;
      state.goalStartedAt = Date.now();
      state.goalTurns = (state.goalTurns || 0) + 1;
      const resumePrompt = `/goal ${objective}\n\nContinue working on this goal from our previous progress and verify all remaining deliverables.`;
      this.#startPrompt(state, promptPayload(resumePrompt, [], this.supportsImages()), {
        goalOverride: { objective, status: 'active', ...(budgetTokens ? { budgetTokens } : {}) },
      });
      return this.snapshot(state);
    }
    if (typeof input?.objective !== 'string' || !input.objective.trim() || input.objective.length > 10_000) {
      throw new HttpError(400, 'Invalid goal objective');
    }
    const objective = input.objective.trim();
    const budgetTokens = Object.hasOwn(input || {}, 'budgetTokens')
      ? (Number.isInteger(input.budgetTokens) && input.budgetTokens > 0 ? input.budgetTokens : undefined)
      : state.goal?.budgetTokens;
    if (action === 'update' && state.busy && state.goal?.status === 'active') {
      state.goal = { objective, status: 'active', ...(budgetTokens ? { budgetTokens } : {}) };
      await this.#saveGoal(state);
      const steerText = `Updated goal objective:\n${objective}\n\nContinue working toward this updated goal.`;
      this.#startPrompt(state, promptPayload(steerText, [], this.supportsImages()), {
        steering: true,
        goalOverride: state.goal,
      });
      return this.snapshot(state);
    }
    if (state.busy) {
      throw new HttpError(409, 'Conversation settings unavailable during a turn');
    }
    if (input?.startNow === true) {
      state.goalStartedAt = Date.now();
      state.goalTurns = (state.goalTurns || 0) + 1;
      this.#startPrompt(state, promptPayload('/goal ' + objective, [], this.supportsImages()), {
        goalOverride: { objective, status: 'active', ...(budgetTokens ? { budgetTokens } : {}) },
      });
      return this.snapshot(state);
    }
    const nextStatus = action === 'update'
      ? (state.goal?.status === 'complete' || state.goal?.status === 'failed' || state.goal?.status === 'paused' ? 'paused' : 'paused')
      : (input?.paused === true || state.goal?.status === 'paused' ? 'paused' : 'draft');
    state.goal = { objective, status: nextStatus, ...(budgetTokens ? { budgetTokens } : {}) };
    await this.#saveGoal(state);
    this.changed(state);
    return this.snapshot(state);
  }
  prompt(state, content, images = [], enqueue = false, steer = false) {
    if (!state.loaded || state.loading || state.configuring || this.#changingSecurityPreset)
      throw new HttpError(409, 'Conversation unavailable');
    const payload = promptPayload(content, images, this.supportsImages());
    const trimmed = payload.content.trim();
    if (!payload.attachments.length && /^\/goal\s+(pause|resume|clear|delete)$/i.test(trimmed)) {
      const sub = trimmed.split(/\s+/)[1].toLowerCase();
      if (sub === 'pause' && state.goal) {
        void this.setGoalDraft(state, { action: 'pause' });
        return this.snapshot(state);
      }
      if (sub === 'resume' && state.goal && !state.busy) {
        void this.setGoalDraft(state, { action: 'resume' });
        return this.snapshot(state);
      }
      if ((sub === 'clear' || sub === 'delete') && state.goal) {
        void this.setGoalDraft(state, { action: 'delete' });
        return this.snapshot(state);
      }
    }
    if (state.busy && steer === true) {
      this.#startPrompt(state, payload, { steering: true });
      return this.snapshot(state);
    }
    if (state.busy || state.queue.length) {
      if (enqueue !== true) throw new HttpError(409, 'Conversation already running or next turns queued');
      if (state.queue.length >= 10 || (payload.attachments.length && state.queue.some(item => item.attachments.length)))
        throw new HttpError(409, 'Message queue is full');
      state.queue.push({ id: randomUUID(), ...payload });
      if (!state.busy && state.queuePaused) {
        state.queuePaused = false;
        this.#advanceQueue(state);
      }
      this.changed(state);
    } else {
      this.#startPrompt(state, payload);
    }
    return this.snapshot(state);
  }
  #startPrompt(state, { content, attachments }, { steering = false, goalOverride = null } = {}) {
    const seq = ++state.promptSeq;
    state.goalPausing = false;
    state.lastMessage = null;
    const messageId = randomUUID();
    const sentAt = Date.now();
    let question = message(state, 'user', content, messageId);
    for (const image of attachments) {
      const attachment = rememberImage(state, image);
      question = message(state, 'user', attachment ? '' : '[Image]', messageId, attachment);
    }
    question.timestamp = sentAt;
    const questionNumber = state.questionCount;
    const answers = state.activeAnswers = new Set();
    state.lastMessage = null;
    if (state.title === '新对话' && content.trim()) state.title = content.trim().slice(0, 80);
    state.updatedAt = new Date().toISOString();
    state.busy = true;
    state.cancelling = false;
    state.activeCommand = /^\/([\w:/.-]+)(?=\s|$)/.exec(content)?.[1] || null;
    const hasGoalCommand = state.commands.some(command => command.name === 'goal');
    const directGoalObjective = state.activeCommand === 'goal' && hasGoalCommand
      ? content.slice('/goal'.length).trim() : '';
    const draftGoal = !steering && !goalOverride && !state.activeCommand && state.goal?.status === 'draft' && hasGoalCommand
      ? state.goal.objective : '';
    const objective = goalOverride?.objective || directGoalObjective || draftGoal;
    let goal = null;
    if (goalOverride) {
      goal = goalOverride;
      state.goal = goal;
      if (!steering) state.activeCommand = 'goal';
      void this.#saveGoal(state);
    } else if (objective) {
      goal = { objective, status: 'active' };
      state.goal = goal;
      state.goalStartedAt = Date.now();
      if (draftGoal) state.activeCommand = 'goal';
      void this.#saveGoal(state);
    } else if (steering && state.goal?.status === 'active') {
      goal = state.goal;
    }
    state.stopReason = null;
    state.error = null;
    this.changed(state);
    const effectiveContent = draftGoal
      ? `/goal ${draftGoal}${content.trim() ? '\n\n' + content.trim() : ''}`
      : content;
    const prompt = effectiveContent.trim() ? [{ type: 'text', text: effectiveContent }, ...attachments] : attachments;
    const history = state.handoff?.pending ? state.handoff : null;
    if (history) prompt.push(handoffContext(history));
    const sideContext = state.sideChatContext || null;
    if (sideContext) prompt.push(sideContext);
    let accepted = false;
    this.acp.request('session/prompt', {
      sessionId: state.sessionId, prompt
    }, 0).then(result => {
      accepted = true;
      if (seq === state.promptSeq) state.stopReason = result?.stopReason || 'complete';
    }).catch(err => {
      if (seq === state.promptSeq) state.error = publicRpcError(err);
    }).finally(async () => {
      const completedAt = Date.now();
      for (const item of answers) item.timestamp = completedAt;
      if (accepted) {
        if (sideContext && state.sideChatContext === sideContext) state.sideChatContext = null;
        state.turnTimes[questionNumber] = { sentAt, completedAt, question: textHash(question.text.trim()), answer: answerHash(answers) };
        state.turnTimes = Object.fromEntries(Object.entries(state.turnTimes).slice(-1500));
        if (history) state.handoff = { ...history, pending: false };
        await this.metadata.update(state.sessionId, { turnTimes: state.turnTimes, ...(history ? { handoff: state.handoff } : {}) }).catch(error => {
          console.error('Could not save Antigravity turn metadata:', error.code || error.name);
        });
      }
      // If a concurrent steer prompt has already taken over this turn, let the newer prompt manage lifecycle.
      if (seq !== state.promptSeq) return;
      state.activeAnswers = null;
      this.#cancelPermissions(state);
      if (goal && state.goal === goal) {
        const extra = state.goalStartedAt ? Math.max(0, completedAt - state.goalStartedAt) : 0;
        state.goalElapsedMs = (state.goalElapsedMs || 0) + extra;
        state.goalStartedAt = null;
        let status = 'paused';
        if (state.goalPausing || state.cancelling) status = 'paused';
        else if (state.error) status = 'failed';
        else if (state.stopReason === 'end_turn') status = hasPendingAskQuestion(state) ? 'paused' : 'complete';
        state.goal = {
          objective: goal.objective,
          status,
          ...(goal.budgetTokens ? { budgetTokens: goal.budgetTokens } : {}),
        };
        await this.#saveGoal(state);
      }
      const wasGoalPausing = state.goalPausing;
      state.goalPausing = false;
      state.busy = false;
      state.activeCommand = null;
      if (state.error || (!wasGoalPausing && (state.cancelling || state.stopReason !== 'end_turn'))) {
        state.queuePaused = state.queue.length > 0;
      }
      state.cancelling = false;
      state.lastMessage = null;
      this.changed(state);
      this.#advanceQueue(state);
    });
  }
  async #saveGoal(state) {
    try {
      const goalMeta = state.goal ? {
        elapsedMs: state.goalElapsedMs || 0,
        turns: state.goalTurns || 0,
      } : null;
      await this.metadata.update(state.sessionId, { goal: state.goal, goalMeta });
    } catch { console.warn('Antigravity could not save the goal state'); }
  }
  #advanceQueue(state) {
    if (state.loaded && !state.busy && !state.configuring && !state.queuePaused && state.queue.length)
      this.#startPrompt(state, state.queue.shift());
  }
  updateQueue(state, { action, id, text }) {
    if (action === 'resume') {
      if (!state.loaded || state.busy || state.configuring || this.#changingSecurityPreset)
        throw new HttpError(409, 'Message queue cannot resume yet');
      state.queuePaused = false;
      this.#advanceQueue(state);
    } else {
      const index = state.queue.findIndex(item => item.id === id);
      if (index < 0) throw new HttpError(404, 'Queued prompt is no longer pending');
      if (action === 'remove') state.queue.splice(index, 1);
      else if (action === 'edit') {
        const item = state.queue[index];
        if (typeof text !== 'string' || text.length > 200_000 || (!text.trim() && !item.attachments.length))
          throw new HttpError(400, 'Invalid prompt');
        item.content = text;
      } else throw new HttpError(400, 'Unknown message queue action');
      if (!state.queue.length) state.queuePaused = false;
    }
    this.changed(state);
    return this.snapshot(state);
  }
  cancel(state) {
    if (state.goal?.status === 'active') {
      const extra = state.goalStartedAt ? Math.max(0, Date.now() - state.goalStartedAt) : 0;
      state.goalElapsedMs = (state.goalElapsedMs || 0) + extra;
      state.goalStartedAt = null;
      state.goalPausing = true;
      state.goal = { ...state.goal, status: 'paused' };
      void this.#saveGoal(state);
    }
    if (state.busy && !state.cancelling) {
      this.acp.notify('session/cancel', { sessionId: state.sessionId });
      this.#cancelPermissions(state);
      state.cancelling = true;
      state.queuePaused = state.queue.length > 0;
      this.changed(state);
    } else if (state.goalPausing) {
      state.goalPausing = false;
      this.changed(state);
    }
    return this.snapshot(state);
  }
  permission(state, requestId, optionId) {
    const pending = this.#permissions.get(requestId);
    if (!pending || pending.state !== state) throw new HttpError(404, 'Permission request is no longer active');
    if (optionId !== null && !pending.options.some(option => option.optionId === optionId))
      throw new HttpError(400, 'Permission option not offered by agent');
    this.acp.respond(pending.rpcId, { outcome: optionId === null
      ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } });
    this.#permissions.delete(requestId);
    state.permissions = state.permissions.filter(permission => permission.id !== requestId);
    this.changed(state);
    return this.snapshot(state);
  }
  #cancelPermissions(state) {
    for (const [requestId, pending] of this.#permissions.entries()) {
      if (pending.state !== state) continue;
      try { this.acp.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } }); } catch {}
      this.#permissions.delete(requestId);
    }
    state.permissions = [];
  }
  #request({ method, id, params }) {
    try {
      if (method !== 'session/request_permission') {
        // No client-side filesystem or arbitrary command capabilities declared.
        this.acp.reject(id);
        return;
      }
      const state = this.states.get(params?.sessionId);
      if (!state?.busy || !Array.isArray(params?.options)) {
        this.acp.respond(id, { outcome: { outcome: 'cancelled' } });
        return;
      }
      const options = params.options.filter(option => typeof option.optionId === 'string')
        .map(option => ({ optionId: option.optionId, name: shortText(option.name, 4000), kind: option.kind }));
      if (!options.length) { this.acp.respond(id, { outcome: { outcome: 'cancelled' } }); return; }
      // Never ask the user to approve a truncated operation.
      if ([params.toolCall?.rawInput, params.toolCall?.content, params.toolCall?.locations]
          .some(value => value !== undefined && value !== null && JSON.stringify(value).length > 200_000)) {
        this.acp.respond(id, { outcome: { outcome: 'cancelled' } });
        return;
      }
      const requestId = randomUUID();
      this.#permissions.set(requestId, { rpcId: id, state, options });
      state.permissions.push({ id: requestId, tool: publicTool(params.toolCall || {}), options });
      this.changed(state);
    } catch {
      try { this.acp.reject(id); } catch {}
    }
  }
  #update(params) {
    const state = this.states.get(params?.sessionId);
    const update = params?.update;
    if (!update) return;
    if (!state) {
      if (!this.#creating || typeof params.sessionId !== 'string' || this.#initialUpdates.size >= 32 ||
          !['available_commands_update', 'session_info_update'].includes(update.sessionUpdate)) return;
      const updates = this.#initialUpdates.get(params.sessionId) || [];
      if (updates.length < 8) updates.push(params);
      this.#initialUpdates.set(params.sessionId, updates);
      return;
    }
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        if (state.loading) messageChunk(state, 'user', update);
        if (state.loading) return;
        break;
      case 'agent_message_chunk': {
        const before = state.messages.length;
        const text = update.content?.type === 'image' ? '' : messageText(update.content);
        const item = messageChunk(state, 'assistant', update);
        if (state.loading) return;
        if (item && text && update.content?.type !== 'image') {
          this.emitDelta(state, item, text, state.messages.length > before);
          return;
        }
        break;
      }
      case 'agent_thought_chunk': {
        const before = state.messages.length;
        const text = messageText(update.content);
        const item = message(state, 'thinking', text, update.messageId);
        if (state.loading) return;
        if (item && text) {
          this.emitDelta(state, item, text, state.messages.length > before);
          return;
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const tool = publicTool(update);
        let item = state.messages.find(item => item.role === 'tool' && item.id === tool.id);
        if (!item) {
          item = { role: 'tool', id: tool.id || randomUUID(), tool: {} };
          state.messages.push(item);
          if (state.messages.length > 1500) state.messages.shift();
        }
        for (const [key, value] of Object.entries(tool)) {
          if (value !== null && value !== undefined && value !== '') item.tool[key] = value;
        }
        state.lastMessage = null;
        if (state.loading) return;
        this.emitToolDelta(state, item);
        return;
      }
      case 'config_option_update':
      case 'session_config_options_update':
        if (Array.isArray(update.configOptions)) state.configOptions = update.configOptions;
        break;
      case 'current_mode_update': {
        const mode = state.configOptions.find(option => option.category === 'mode');
        if (mode && update.currentModeId) mode.currentValue = update.currentModeId;
        break;
      }
      case 'session_info_update':
        if (update.title) state.title = shortText(update.title, 4000);
        break;
      case 'available_commands_update':
        if (Array.isArray(update.availableCommands)) state.commands = update.availableCommands
          .slice(0, 250).filter(command => typeof command?.name === 'string' && /^[a-zA-Z0-9_:/.-]{1,100}$/.test(command.name))
          .map(command => ({ name: command.name, description: shortText(command.description, 500),
            hint: shortText(command.input?.hint, 250) }));
        break;
      case 'usage_update':
        if (Number.isFinite(update.used) && Number.isFinite(update.size) && update.size > 0) {
          state.usage = { used: update.used, size: update.size };
          if (state.loading) return;
          this.emitUsageDelta(state, state.usage);
          return;
        }
        return;
      case 'plan':
        if (Array.isArray(update.entries)) {
          const text = update.entries.map(entry => `${entry.status || ''} ${entry.content || ''}`).join('\n');
          message(state, 'plan', text, randomUUID());
        }
        break;
      default:
        return; // Protocol may add update kinds in future versions.
    }
    this.changed(state);
  }
}
