import path from 'node:path';
import { realpath, stat, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { availableValues, configOptions, RpcError } from './acp.mjs';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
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
    error: null, stopReason: null, streams: new Set(), timer: null, lastMessage: null
  };
}
function message(state, role, text, id) {
  if (!text) return;
  const last = state.messages.at(-1);
  // Agent chunks with no message id still belong to the current same-role message.
  if (last?.role === role && state.lastMessage === last
      && (id ? last.id === id : !last.originalId)) {
    last.text = (last.text + text).slice(0, 1_000_000);
  } else {
    const item = { role, text, id: id || randomUUID(), originalId: !!id };
    state.messages.push(item);
    if (state.messages.length > 1500) state.messages.shift();
    state.lastMessage = item;
  }
}

export class SessionManager {
  states = new Map();
  history = new Map();
  #permissions = new Map();
  #operations = 0;
  constructor({ acp, root }) {
    this.acp = acp;
    this.root = root;
    acp.on('notification', ({ method, params }) => {
      if (method === 'session/update') this.#update(params);
    });
    acp.on('request', message => this.#request(message));
    acp.on('disconnect', () => {
      this.#permissions.clear();
      for (const state of this.states.values()) {
        if (state.busy) state.error = 'Antigravity connection closed. Reopen the conversation to continue.';
        state.loaded = false;
        state.loading = false;
        state.configuring = false;
        state.busy = false;
        state.permissions = [];
        this.changed(state);
      }
      this.history.clear();
    });
  }
  active() {
    return this.#operations > 0 || [...this.states.values()].some(state => state.busy || state.loading || state.configuring);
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
    this.#operations++;
    try { return await fn(); } finally { this.#operations--; }
  }
  snapshot(state) {
    return {
      sessionId: state.sessionId, cwd: state.cwd, title: state.title,
      messages: state.messages, configOptions: state.configOptions,
      permissions: state.permissions, busy: state.busy, loading: state.loading,
      loaded: state.loaded, configuring: state.configuring, error: state.error, stopReason: state.stopReason
    };
  }
  changed(state) {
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
    const history = new Map();
    let cursor;
    const seenCursors = new Set();
    do {
      const result = await this.acp.request('session/list', cursor ? { cursor } : {}, 15000);
      for (const item of result?.sessions || []) {
        if (typeof item.sessionId !== 'string' || typeof item.cwd !== 'string') continue;
        let cwd;
        try { cwd = await workspacePath(this.root, item.cwd); }
        catch { continue; }
        const additional = item.additionalDirectories || [];
        let allowed = true;
        for (const dir of additional) {
          try { await workspacePath(this.root, dir); }
          catch { allowed = false; break; }
        }
        if (!allowed) continue;
        const state = this.states.get(item.sessionId);
        history.set(item.sessionId, {
          sessionId: item.sessionId, cwd, title: shortText(item.title || state?.title || '对话', 4000),
          updatedAt: item.updatedAt || null
        });
      }
      const next = result?.nextCursor;
      if (seenCursors.has(next) || history.size >= 3000 || seenCursors.size >= 30) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);
    for (const state of this.states.values()) {
      if (state.loaded && !history.has(state.sessionId)) history.set(state.sessionId, {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, updatedAt: null
      });
    }
    this.history = history;
    return [...history.values()];
  }
  status() { return this.operation(() => this.#status()); }
  async #status() {
    try {
      await this.#list();
      return { authenticated: true, version: this.acp.initialized?.agentInfo?.version || null };
    } catch (err) {
      if (err instanceof RpcError && err.code === -32000)
        return { authenticated: false, version: this.acp.initialized?.agentInfo?.version || null };
      throw err;
    }
  }
  create(requested) { return this.operation(() => this.#create(requested)); }
  async #create(requested) {
    const cwd = await workspacePath(this.root, requested);
    await this.acp.start();
    const result = await this.acp.request('session/new', { cwd, mcpServers: [] });
    if (typeof result?.sessionId !== 'string') throw new Error('Invalid ACP session response');
    const state = newState(result.sessionId, cwd);
    state.configOptions = configOptions(result);
    state.loaded = true;
    this.states.set(state.sessionId, state);
    return this.snapshot(state);
  }
  open(id) { return this.operation(() => this.#open(id)); }
  async #open(id) {
    let state = this.states.get(id);
    if (state?.loaded || state?.loading) return this.snapshot(state);
    await this.#list();
    state = this.states.get(id);
    if (state?.loaded || state?.loading) return this.snapshot(state);
    const item = this.history.get(id);
    if (!item) throw new HttpError(404, 'Conversation unavailable in this workspace');
    if (!state) {
      state = newState(id, item.cwd, item.title);
      this.states.set(id, state);
    } else {
      state.cwd = item.cwd;
      state.messages = [];
      state.lastMessage = null;
      state.permissions = [];
    }
    state.loading = true;
    state.error = null;
    try {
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
    const state = this.states.get(id);
    if (!state) throw new HttpError(404, 'Conversation is not loaded');
    return state;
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
  prompt(state, content) {
    if (!state.loaded || state.loading || state.busy || state.configuring) throw new HttpError(409, 'Conversation already running or unavailable');
    if (typeof content !== 'string' || !content.trim() || content.length > 200_000)
      throw new HttpError(400, 'Invalid prompt');
    state.lastMessage = null;
    message(state, 'user', content, randomUUID());
    state.lastMessage = null;
    if (state.title === '新对话') state.title = content.trim().slice(0, 80);
    state.busy = true;
    state.stopReason = null;
    state.error = null;
    this.changed(state);
    this.acp.request('session/prompt', {
      sessionId: state.sessionId, prompt: [{ type: 'text', text: content }]
    }, 0).then(result => { state.stopReason = result?.stopReason || 'complete'; }).catch(err => {
      state.error = publicRpcError(err);
    }).finally(() => {
      this.#cancelPermissions(state);
      state.busy = false;
      state.lastMessage = null;
      this.changed(state);
    });
    return this.snapshot(state);
  }
  cancel(state) {
    if (state.busy) {
      this.#cancelPermissions(state);
      this.acp.notify('session/cancel', { sessionId: state.sessionId });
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
    if (!state || !update) return;
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        if (state.loading) message(state, 'user', messageText(update.content), update.messageId);
        break;
      case 'agent_message_chunk':
        message(state, 'assistant', messageText(update.content), update.messageId);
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
