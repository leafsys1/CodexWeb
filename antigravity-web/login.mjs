import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { agentEnv } from './acp.mjs';

const helper = fileURLToPath(new URL('./login-pty.py', import.meta.url));

// Only expose official authorization URLs. CLI output (incl. potential echoed
// user code) is buffered transiently and is never returned as terminal text.
export function extractGoogleAuthorizationUrl(output) {
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  const match = clean.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s"'<>]+/);
  if (!match) return null;
  try {
    const url = new URL(match[0]);
    if (url.origin !== 'https://accounts.google.com') return null;
    if (!url.searchParams.has('client_id') || !url.searchParams.has('redirect_uri')) return null;
    return url.href;
  } catch { return null; }
}

export class GoogleLogin {
  child = null;
  state = 'idle';
  authorizationUrl = null;
  #output = '';
  #timer = null;
  constructor({ bin, root, onSuccess, python = '/usr/bin/python3', helperPath = helper }) {
    this.bin = bin;
    this.root = root;
    this.onSuccess = onSuccess;
    this.python = python;
    this.helperPath = helperPath;
  }
  snapshot() { return { state: this.state, authorizationUrl: this.state === 'awaiting_code' ? this.authorizationUrl : null }; }
  start() {
    if (this.child) return this.snapshot();
    this.state = 'starting';
    this.authorizationUrl = null;
    this.#output = '';
    const child = spawn(this.python, [this.helperPath, this.bin], {
      cwd: this.root, env: { ...agentEnv(), TERM: 'dumb', NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.child = child;
    const decoder = new StringDecoder('utf8');
    child.stdin.on('error', () => {});
    child.stderr.resume();
    child.stdout.on('data', chunk => {
      if (child !== this.child || this.state === 'verifying') return;
      this.#output = (this.#output + decoder.write(chunk)).slice(-32000);
      // Wait for the prompt after the URL to avoid exposing a truncated URL.
      if (/paste the authorization code/i.test(this.#output)) {
        const url = extractGoogleAuthorizationUrl(this.#output);
        if (url) { this.authorizationUrl = url; this.state = 'awaiting_code'; }
      }
    });
    child.once('error', () => this.#complete(child, 1));
    child.once('exit', code => this.#complete(child, code));
    this.#timer = setTimeout(() => this.cancel('expired'), 10 * 60_000);
    this.#timer.unref();
    return this.snapshot();
  }
  submit(code) {
    if (!this.child || this.state !== 'awaiting_code') throw new Error('No Google authorization pending');
    // Authorization code or official browser redirect URL: no control chars.
    code = typeof code === 'string' ? code.trim() : '';
    if (!code || code.length > 8192 || /[\x00-\x20\x7f]/.test(code)) throw new Error('Invalid authorization code');
    this.state = 'verifying';
    this.authorizationUrl = null;
    this.#output = '';
    this.child.stdin.write(code + '\n');
    return this.snapshot();
  }
  cancel(state = 'cancelled') {
    const child = this.child;
    this.child = null;
    this.state = state;
    clearTimeout(this.#timer);
    this.authorizationUrl = null;
    this.#output = '';
    if (child) {
      child.kill('SIGTERM');
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2500).unref();
    }
    return this.snapshot();
  }
  #complete(child, code) {
    if (child !== this.child) return;
    this.child = null;
    clearTimeout(this.#timer);
    this.authorizationUrl = null;
    this.#output = '';
    this.state = code === 0 ? 'complete' : 'failed';
    if (this.state === 'complete') this.onSuccess?.();
  }
}
