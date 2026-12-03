import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

export class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** NDJSON framing over a UTF-8 stream, with bounded pending data. */
export class JsonLines {
  static maxLineLength = 10 * 1024 * 1024;
  #decoder = new StringDecoder('utf8');
  #tail = '';
  push(chunk, emit) {
    const lines = (this.#tail + this.#decoder.write(chunk)).split('\n');
    this.#tail = lines.pop();
    if (this.#tail.length > JsonLines.maxLineLength) throw new Error('ACP response exceeded line limit');
    for (const line of lines) {
      if (!line.trim()) continue;
      if (line.length > JsonLines.maxLineLength) throw new Error('ACP response exceeded line limit');
      emit(JSON.parse(line));
    }
  }
}

export function agentEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('AGY_GATEWAY_') && key !== 'AGY_EXPECTED_ORIGIN'
    && !key.startsWith('CODEX_') && !key.startsWith('CC_') && !key.startsWith('GH_')
    && key !== 'GITHUB_TOKEN' && !key.startsWith('OPENAI_')));
}

export class AcpClient extends EventEmitter {
  process = null;
  initialized = null;
  #sequence = 0;
  #pending = new Map();
  #closing = null;
  constructor({ bin, args = ['acp', '--sandbox'], root, env = agentEnv() }) {
    super();
    this.bin = bin;
    this.args = args;
    this.root = root;
    this.env = env;
  }
  async start() {
    if (this.initialized) return this.initialized;
    if (this.starting) return this.starting;
    this.starting = this.#start();
    try { return await this.starting; } finally { this.starting = null; }
  }
  async #start() {
    if (this.#closing) await this.#closing;
    const child = spawn(this.bin, this.args, {
      cwd: this.root,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.process = child;
    const framing = new JsonLines();
    child.stdout.on('data', chunk => {
      try { framing.push(chunk, value => this.#receive(value)); }
      catch { this.stop(new Error('Invalid ACP stream')); }
    });
    // CLI stderr can contain account or tool details. It is intentionally not logged.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => this.#dead(child, new Error('Unable to start Antigravity CLI')));
    child.once('exit', () => this.#dead(child, new Error('Antigravity CLI exited')));
    try {
      const result = await this.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'codexweb-antigravity', title: 'CodexWeb Antigravity', version: '1.0.0' }
      }, 15000);
      if (result?.protocolVersion !== 1) throw new Error('Unsupported ACP protocol');
      this.initialized = result;
      return result;
    } catch (err) { this.stop(err); throw err; }
  }
  request(method, params, timeout = 60000) {
    const id = ++this.#sequence;
    return new Promise((resolve, reject) => {
      if (!this.process?.stdin.writable) return reject(new Error('Antigravity connection unavailable'));
      const timer = timeout > 0 ? setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error('Antigravity request timed out'));
      }, timeout) : null;
      this.#pending.set(id, { resolve, reject, timer });
      try { this.#send({ jsonrpc: '2.0', id, method, params }); }
      catch (err) { clearTimeout(timer); this.#pending.delete(id); reject(err); }
    });
  }
  notify(method, params) { this.#send({ jsonrpc: '2.0', method, params }); }
  respond(id, result) { this.#send({ jsonrpc: '2.0', id, result }); }
  reject(id, code = -32601, message = 'Client method not supported') {
    this.#send({ jsonrpc: '2.0', id, error: { code, message } });
  }
  #send(message) {
    if (!this.process?.stdin.writable) throw new Error('Antigravity connection unavailable');
    this.process.stdin.write(JSON.stringify(message) + '\n');
  }
  #receive(message) {
    if (!message || message.jsonrpc !== '2.0') return;
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) this.emit('request', message);
      else this.emit('notification', message);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(new RpcError(message.error.code, String(message.error.message || 'ACP error')));
    else pending.resolve(message.result);
  }
  #dead(child, error) {
    if (child !== this.process) return;
    this.process = null;
    this.initialized = null;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer); pending.reject(error);
    }
    this.#pending.clear();
    this.emit('disconnect', error);
  }
  stop(error = new Error('Antigravity connection closed')) {
    const child = this.process;
    if (!child) return;
    const closing = new Promise(resolve => child.once('close', resolve));
    this.#closing = closing;
    void closing.then(() => { if (this.#closing === closing) this.#closing = null; });
    this.#dead(child, error);
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2500).unref();
  }
}

export function configOptions(result) {
  if (Array.isArray(result?.configOptions)) return result.configOptions;
  // The v1 protocol supports older mode/model fields too.
  const options = [];
  if (result?.modes?.availableModes) options.push({
    id: 'mode', category: 'mode', name: 'Mode', type: 'select',
    currentValue: result.modes.currentModeId,
    options: result.modes.availableModes.map(mode => ({ value: mode.id, name: mode.name, description: mode.description })),
    legacy: 'mode'
  });
  if (result?.models?.availableModels) options.push({
    id: 'model', category: 'model', name: 'Model', type: 'select',
    currentValue: result.models.currentModelId,
    options: result.models.availableModels.map(model => ({ value: model.modelId, name: model.name, description: model.description })),
    legacy: 'model'
  });
  return options;
}

export function availableValues(option) {
  return (option?.options || []).flatMap(item => Array.isArray(item.options) ? item.options : [item]);
}
