import path from 'node:path';
import { realpath, stat, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { availableValues, configOptions, RpcError } from './acp.mjs';

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

export async function workspacePath(root, requested = '.') {
  if (typeof requested !== 'string' || requested.length > 4096)
    throw new HttpError(400, 'Invalid workspace path');
  let resolved;
  try { resolved = await realpath(path.resolve(root, requested)); }
  catch { throw new HttpError(400, 'Workspace directory not found'); }
  if (resolved !== root && !resolved.startsWith(root + path.sep))
    throw new HttpError(403, 'Workspace outside configured root');
  if (!(await stat(resolved)).isDirectory()) throw new HttpError(400, 'Workspace must be a directory');
  return resolved;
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
    return size <= 200_000 ? value : '[Tool details exceed display limit]';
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
    error: null, stopReason: null, activeCommand: null, streams: new Set(), timer: null, lastMessage: null,
    commands: [], usage: null, queue: [], queuePaused: false, cancelling: false, revision: 0, web: {},
    goal: null,
    images: new Map(), imageBytes: 0
  };
}

function publicMetadata(value) {
  const { title, pinned, archived } = value || {};
  return { title, pinned, archived };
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
    state.messages.push(item);
    if (state.messages.length > 1500) state.messages.shift();
    state.lastMessage = item;
  }
  if (attachment) item.images = [...(item.images || []), attachment];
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
  message(state, role, attachment ? '' : messageText(update.content), update.messageId, attachment);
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
  constructor({ acp, root, metadata }) {
    this.acp = acp;
    this.root = root;
    this.metadata = metadata;
    acp.on('notification', ({ method, params }) => {
      if (method === 'session/update') this.#update(params);
    });
    acp.on('request', message => this.#request(message));
    acp.on('disconnect', () => {
      this.#permissions.clear();
      this.#initialUpdates.clear();
      for (const state of this.states.values()) {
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
    this.#permissions.clear();
    this.acp.stop();
  }
  async operation(fn) {
    if (this.#changingSecurityPreset) throw new HttpError(409, 'Antigravity is changing its security preset');
    this.#operations++;
    try { return await fn(); } finally { this.#operations--; }
  }
  snapshot(state) {
    return {
      sessionId: state.sessionId, cwd: state.cwd, title: state.title,
      messages: state.messages, configOptions: state.configOptions,
      permissions: state.permissions, busy: state.busy, loading: state.loading,
      loaded: state.loaded, configuring: state.configuring, error: state.error, stopReason: state.stopReason, activeCommand: state.activeCommand,
      commands: state.commands, usage: state.usage, web: state.web, revision: state.revision,
      goal: state.goal,
      cancelling: state.cancelling, queuePaused: state.queuePaused,
      queue: state.queue.map(({ id, content, attachments }) => ({ id, text: content, imageCount: attachments.length }))
    };
  }
  changed(state) {
    state.revision++;
    if (state.timer || !state.streams.size) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      const event = 'event: state\ndata: ' + JSON.stringify(this.snapshot(state)) + '\n\n';
      for (const response of state.streams) {
        // A disconnected or slow browser must not accumulate unbounded buffers.
        if (response.destroyed || response.writableLength > 2_000_000) {
          state.streams.delete(response); response.destroy();
        } else response.write(event);
      }
    }, 75);
  }
  subscribe(state, response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform', 'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    response.write('event: state\ndata: ' + JSON.stringify(this.snapshot(state)) + '\n\n');
    state.streams.add(response);
    const heartbeat = setInterval(() => {
      if (response.writableLength > 2_000_000) response.destroy();
      else response.write(': heartbeat\n\n');
    }, 15000);
    response.on('close', () => { clearInterval(heartbeat); state.streams.delete(response); });
  }
  list() { return this.operation(() => this.#list()); }
  async #list() {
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
        listed.add(item.sessionId);
        if (typeof item.cwd !== 'string' || metadata.get(item.sessionId)?.deletedAt) continue;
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
        const state = this.states.get(item.sessionId);
        history.set(item.sessionId, {
          sessionId: item.sessionId, cwd, title: shortText(item.title || state?.title || '对话', 4000),
          updatedAt: item.updatedAt || state?.updatedAt || null, web: publicMetadata(metadata.get(item.sessionId)),
          running: state?.busy === true, needsApproval: Boolean(state?.permissions.length)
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
        web: publicMetadata(record), running: state?.busy === true, needsApproval: Boolean(state?.permissions.length),
      });
    }
    for (const state of this.states.values()) {
      if (state.loaded && !listed.has(state.sessionId) && !history.has(state.sessionId)) history.set(state.sessionId, {
      sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: state.updatedAt || null,
      web: publicMetadata(metadata.get(state.sessionId)), running: state.busy, needsApproval: Boolean(state.permissions.length)
      });
    }
    const currentMetadata = await this.metadata.all();
    for (const id of history.keys()) {
      if (currentMetadata.get(id)?.deletedAt || this.#deleting.has(id)) history.delete(id);
    }
    this.history = history;
    return [...history.values()];
  }
  status() { return this.operation(() => this.#status()); }
  async #status() {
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
  create(requested, requestedTitle) { return this.operation(() => this.#create(requested, requestedTitle)); }
  async #create(requested, requestedTitle) {
    const title = requestedTitle === undefined ? '' : sessionTitle(requestedTitle);
    const cwd = await workspacePath(this.root, requested);
    await this.acp.start();
    this.#creating++;
    try {
      const result = await this.acp.request('session/new', { cwd, mcpServers: [] });
      if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP session response');
      const state = newState(result.sessionId, cwd);
      state.configOptions = configOptions(result);
      this.states.set(state.sessionId, state);
      const createdAt = new Date().toISOString();
      state.web = publicMetadata(await this.metadata.update(state.sessionId, {
        createdCwd: cwd, createdAt, ...(title ? { title } : {}),
      }));
      state.updatedAt = createdAt;
      state.loaded = true;
      for (const update of this.#initialUpdates.get(state.sessionId) || []) this.#update(update);
      this.#initialUpdates.delete(state.sessionId);
      return this.snapshot(state);
    } finally {
      if (--this.#creating === 0) this.#initialUpdates.clear();
    }
  }
  open(id) { return this.operation(() => this.#open(id)); }
  async #open(id) {
    if (this.#deleting.has(id)) throw new HttpError(404, 'Conversation unavailable in this workspace', 'session_not_found');
    let state = this.states.get(id);
    if (state?.loaded || state?.loading) return this.snapshot(state);
    await this.#list();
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
      const savedGoal = (await this.metadata.all()).get(id)?.goal;
      if (savedGoal?.status === 'active') {
        state.goal = { ...savedGoal, status: 'stopped' };
        await this.#saveGoal(state);
      } else state.goal = savedGoal || null;
      const result = await this.acp.request('session/load', { sessionId: id, cwd: item.cwd, mcpServers: [] });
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
    return this.snapshot(state);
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
  async setMetadata(state, input) {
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
    if (!Object.keys(patch).length) throw new HttpError(400, 'No session options supplied');
    state.web = publicMetadata(await this.metadata.update(state.sessionId, patch));
    this.changed(state);
    return this.snapshot(state);
  }
  prompt(state, content, images = [], enqueue = false) {
    if (!state.loaded || state.loading || state.configuring || this.#changingSecurityPreset)
      throw new HttpError(409, 'Conversation unavailable');
    const payload = promptPayload(content, images, this.supportsImages());
    if (state.busy || state.queue.length) {
      if (enqueue !== true) throw new HttpError(409, 'Conversation already running or next turns queued');
      if (state.queue.length >= 10 || (payload.attachments.length && state.queue.some(item => item.attachments.length)))
        throw new HttpError(409, 'Message queue is full');
      state.queue.push({ id: randomUUID(), ...payload });
      this.changed(state);
    } else {
      this.#startPrompt(state, payload);
    }
    return this.snapshot(state);
  }
  #startPrompt(state, { content, attachments }) {
    state.lastMessage = null;
    const messageId = randomUUID();
    message(state, 'user', content, messageId);
    for (const image of attachments) {
      const attachment = rememberImage(state, image);
      message(state, 'user', attachment ? '' : '[Image]', messageId, attachment);
    }
    state.lastMessage = null;
    if (state.title === '新对话' && content.trim()) state.title = content.trim().slice(0, 80);
    state.updatedAt = new Date().toISOString();
    state.busy = true;
    state.cancelling = false;
    state.activeCommand = /^\/([\w:/.-]+)(?=\s|$)/.exec(content)?.[1] || null;
    const objective = state.activeCommand === 'goal' && state.commands.some(command => command.name === 'goal')
      ? content.slice('/goal'.length).trim() : '';
    const goal = objective ? { objective, status: 'active' } : null;
    if (goal) {
      state.goal = goal;
      void this.#saveGoal(state);
    }
    state.stopReason = null;
    state.error = null;
    this.changed(state);
    const prompt = content.trim() ? [{ type: 'text', text: content }, ...attachments] : attachments;
    this.acp.request('session/prompt', {
      sessionId: state.sessionId, prompt
    }, 0).then(result => { state.stopReason = result?.stopReason || 'complete'; }).catch(err => {
      state.error = publicRpcError(err);
    }).finally(async () => {
      this.#cancelPermissions(state);
      if (goal && state.goal === goal) {
        let status = 'stopped';
        if (!state.cancelling && state.error) status = 'failed';
        else if (!state.cancelling && state.stopReason === 'end_turn') status = 'complete';
        state.goal = { ...goal, status };
        await this.#saveGoal(state);
      }
      state.busy = false;
      state.activeCommand = null;
      if (state.error || state.cancelling || state.stopReason !== 'end_turn') state.queuePaused = state.queue.length > 0;
      state.cancelling = false;
      state.lastMessage = null;
      this.changed(state);
      this.#advanceQueue(state);
    });
  }
  async #saveGoal(state) {
    try { await this.metadata.update(state.sessionId, { goal: state.goal }); }
    catch { console.warn('Antigravity could not save the goal state'); }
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
    if (state.busy && !state.cancelling) {
      this.acp.notify('session/cancel', { sessionId: state.sessionId });
      this.#cancelPermissions(state);
      state.cancelling = true;
      state.queuePaused = state.queue.length > 0;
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
        break;
      case 'agent_message_chunk':
        messageChunk(state, 'assistant', update);
        break;
      case 'agent_thought_chunk':
        message(state, 'thinking', messageText(update.content), update.messageId);
        break;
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
        break;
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
        if (Number.isFinite(update.used) && Number.isFinite(update.size) && update.size > 0)
          state.usage = { used: update.used, size: update.size };
        break;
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
