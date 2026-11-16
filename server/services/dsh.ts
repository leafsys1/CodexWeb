import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';
import type { DshIntegrationStatus } from '../../shared/api.js';
import { ApiError } from '../lib/errors.js';

const exec = promisify(execFile);
const MAX_LOG_BYTES = 256 * 1024;
const AUTH_COOKIE = /^dsh-auth-[A-Za-z0-9_-]+=/;

/** DSH owns authentication. Keep its native signed cookie server-side, not in the iframe. */
export class DshGateway {
  private cookie: string | null = null;
  private loaded = false;
  private checkedAt = 0;
  private preparing: Promise<void> | null = null;
  private saving: Promise<void> = Promise.resolve();
  private readonly extraCookies = new Set<string>();

  constructor(private readonly config: AppConfig['dsh']) {}

  private async readTail(file: string): Promise<string> {
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return '';
      const buffer = Buffer.alloc(Math.min(stat.size, MAX_LOG_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, Math.max(0, stat.size - buffer.length));
      return buffer.subarray(0, bytesRead).toString('utf8');
    } finally { await handle.close(); }
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const saved = JSON.parse(await fs.readFile(this.config.cookieFile, 'utf8'));
      if (saved.url === this.config.url && typeof saved.cookie === 'string' && AUTH_COOKIE.test(saved.cookie) && !/[\r\n]/.test(saved.cookie)) {
        this.cookie = saved.cookie;
        for (const name of saved.extraCookies ?? []) if (typeof name === 'string' && /^[\w-]+$/.test(name)) this.extraCookies.add(name);
      }
    } catch { /* Fresh install or invalidated local cache: use DSH's entry exchange. */ }
  }

  private save(): Promise<void> {
    this.saving = this.saving.catch(() => undefined).then(() => this.writeCache());
    return this.saving;
  }

  private async writeCache(): Promise<void> {
    const directory = path.dirname(this.config.cookieFile);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = this.config.cookieFile + '.tmp';
    await fs.writeFile(temporary, JSON.stringify({ url: this.config.url, cookie: this.cookie, extraCookies: [...this.extraCookies] }), { mode: 0o600 });
    await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, this.config.cookieFile);
  }

  private tokens(text: string, entryFile = false): string[] {
    const values: string[] = [];
    for (const line of text.split(/\r?\n/).reverse()) {
      if (!entryFile && !/dsh\s+web\s*:/i.test(line)) continue;
      const matches = line.matchAll(/[?&]token=([A-Za-z0-9_-]{8,512})(?=[\s&"'\x1b]|$)/g);
      for (const match of matches) values.push(match[1]!);
      if (entryFile && /^[A-Za-z0-9_-]{16,512}$/.test(line.trim())) values.push(line.trim());
    }
    return values;
  }

  private async tokenCandidates(): Promise<string[]> {
    const files = new Set<string>([this.config.tokenFile]);
    if (this.config.logFile) files.add(this.config.logFile);
    for (const root of [this.config.home, path.join(this.config.home, 'logs'), path.dirname(this.config.cookieFile)]) {
      files.add(path.join(root, 'web.log'));
      files.add(path.join(root, 'dsh.log'));
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.slice(0, 24)) if (entry.isFile() && /\.log(?:\.\d+)?$/.test(entry.name)) files.add(path.join(root, entry.name));
    }
    // A manually launched DSH may redirect stdout to an arbitrary log file.
    if (process.platform === 'linux') {
      const pids = await fs.readdir('/proc').catch(() => []);
      for (const pid of pids.filter((name) => /^\d+$/.test(name)).slice(0, 2048)) {
        const args = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
        if (!/(?:^|\x00)[^\x00]*[/\\]dsh\x00web(?:\x00|$)/.test(args)) continue;
        for (const fd of ['1', '2']) {
          const file = await fs.readlink(`/proc/${pid}/fd/${fd}`).catch(() => '');
          if (path.isAbsolute(file) && !file.startsWith('/dev/')) files.add(file);
        }
      }
    }
    const records: Array<{ at: number; values: string[] }> = [];
    for (const file of [...files].slice(0, 40)) {
      try {
        const stat = await fs.stat(file);
        if (stat.isFile()) records.push({ at: stat.mtimeMs, values: this.tokens(await this.readTail(file), file === this.config.tokenFile) });
      } catch { /* Missing or inaccessible logs do not block other sources. */ }
    }
    if (process.platform === 'linux') {
      const journal = await exec('journalctl', ['--user', '--no-pager', '-n', '120', '-o', 'cat', '-u', this.config.journalUnit], { timeout: 1500, maxBuffer: MAX_LOG_BYTES }).catch(() => null);
      if (journal) records.push({ at: Date.now(), values: this.tokens(journal.stdout) });
    }
    return [...new Set(records.sort((a, b) => b.at - a.at).flatMap((record) => record.values))].slice(0, 8);
  }

  private async fetchRoot(token?: string): Promise<Response> {
    const url = new URL('/', this.config.url);
    if (token) url.searchParams.set('token', token);
    return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000), headers: this.cookie ? { cookie: this.cookie } : {} });
  }

  private async authenticate(): Promise<void> {
    await this.load();
    let response: Response;
    try { response = await this.fetchRoot(); }
    catch { throw new ApiError(503, 'dsh_not_running'); }
    await response.body?.cancel();
    if (response.ok && this.cookie) { this.checkedAt = Date.now(); return; }
    if (response.status !== 401) throw new ApiError(502, 'dsh_upstream_rejected');
    this.cookie = null;
    for (const token of await this.tokenCandidates()) {
      try {
        const exchange = await this.fetchRoot(token);
        await exchange.body?.cancel();
        const cookie = exchange.headers.getSetCookie().map((value) => value.split(';', 1)[0]!).find((value) => AUTH_COOKIE.test(value));
        if (exchange.status !== 303 || !cookie) continue;
        this.cookie = cookie;
        const verified = await this.fetchRoot();
        await verified.body?.cancel();
        if (!verified.ok) { this.cookie = null; continue; }
        await this.save();
        this.checkedAt = Date.now();
        return;
      } catch { this.cookie = null; /* Try another bounded startup source without logging credentials. */ }
    }
    throw new ApiError(503, 'dsh_auth_required');
  }

  async prepare(force = false): Promise<void> {
    if (!force && this.cookie && Date.now() - this.checkedAt < 2000) return;
    if (!this.preparing) {
      this.preparing = this.authenticate();
      void this.preparing.finally(() => { this.preparing = null; }).catch(() => undefined);
    }
    await this.preparing;
  }

  async installed(): Promise<boolean> {
    if (this.config.executable) return Boolean(await fs.stat(this.config.executable).catch(() => null));
    if (await fs.stat(path.join(this.config.home, 'profiles', 'web', 'package.json')).catch(() => null)) return true;
    for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
      if (await fs.stat(path.join(directory, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')).catch(() => null)) return true;
    }
    const cache = path.join(os.homedir(), '.npm', '_npx');
    for (const entry of (await fs.readdir(cache).catch(() => [])).slice(0, 128)) {
      if (await fs.stat(path.join(cache, entry, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')).catch(() => null)) return true;
    }
    return false;
  }

  async status(): Promise<DshIntegrationStatus> {
    try {
      await this.prepare(true);
      return { state: 'ready', frameUrl: '/integrations/dsh/' };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'dsh_auth_required') return { state: 'auth_required', frameUrl: null };
      return { state: await this.installed() ? 'not_running' : 'not_installed', frameUrl: null };
    }
  }

  /** Forward only the upstream credential and auxiliary cookies DSH itself issued. */
  cookieHeader(browserCookies = ''): string {
    const extra = browserCookies.split(';').map((value) => value.trim()).filter((value) => this.extraCookies.has(value.split('=', 1)[0]!));
    return [this.cookie, ...extra].filter(Boolean).join('; ');
  }

  responseCookies(values: string[], secure: boolean): string[] {
    const output: string[] = [];
    for (const value of values) {
      const name = value.split('=', 1)[0]!;
      if (AUTH_COOKIE.test(value) || /^(?:__Host-)?cc|^dsh-auth-/i.test(name)) continue;
      if (!/^[\w-]+$/.test(name)) continue;
      this.extraCookies.add(name);
      let rewritten = value.replace(/;\s*(?:Path|Domain)=[^;]*/gi, '') + '; Path=/integrations/dsh/';
      if (secure && !/;\s*Secure(?:;|$)/i.test(rewritten)) rewritten += '; Secure';
      output.push(rewritten);
    }
    if (output.length) void this.save().catch(() => undefined);
    return output;
  }

  invalidate(): void { this.checkedAt = 0; }
  async close(): Promise<void> { await this.saving.catch(() => undefined); }
}
