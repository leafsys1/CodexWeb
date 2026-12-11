import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { agentEnv } from './acp.mjs';

const execFileAsync = promisify(execFile);

function defaultOauthTokenPath() {
  if (process.env.AGY_OAUTH_TOKEN_FILE) return process.env.AGY_OAUTH_TOKEN_FILE;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
}

/**
 * Reads only non-secret identity metadata (email + auth_method) from AGY's local auth file.
 * Never returns or logs OAuth access/refresh tokens.
 */
export async function readAgyAccountIdentity(tokenFile = defaultOauthTokenPath()) {
  try {
    const raw = (await readFile(tokenFile, 'utf8')).trim();
    if (!raw.startsWith('{')) return { email: null, authMethod: null };
    const parsed = JSON.parse(raw);
    const email = typeof parsed?.id_token_email === 'string' && parsed.id_token_email.trim()
      ? parsed.id_token_email.trim().slice(0, 320)
      : null;
    const authMethod = typeof parsed?.auth_method === 'string' && parsed.auth_method.trim()
      ? parsed.auth_method.trim().slice(0, 80)
      : null;
    return { email, authMethod };
  } catch {
    return { email: null, authMethod: null };
  }
}

function parseJsonFromStdout(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { /* scan last JSON line */ }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith('{')) continue;
    try { return JSON.parse(candidate); } catch { /* continue */ }
  }
  return null;
}

function normalizeUsageData(payload) {
  const data = payload?.command?.data;
  if (!data || !Array.isArray(data.groups)) return null;
  const groups = data.groups
    .filter(g => g && typeof g.name === 'string')
    .map(g => ({
      name: String(g.name).slice(0, 120),
      description: typeof g.description === 'string' ? g.description.slice(0, 500) : '',
      buckets: Array.isArray(g.buckets)
        ? g.buckets
            .filter(b => b && typeof b.remaining_fraction === 'number' && Number.isFinite(b.remaining_fraction))
            .map(b => {
              const remaining = Math.max(0, Math.min(1, b.remaining_fraction));
              return {
                id: typeof b.id === 'string' ? b.id.slice(0, 80) : `${g.name}-${b.window || 'window'}`,
                name: typeof b.name === 'string' ? b.name.slice(0, 120) : '',
                description: typeof b.description === 'string' ? b.description.slice(0, 300) : '',
                window: typeof b.window === 'string' ? b.window.slice(0, 40) : '',
                remainingPercent: Math.round(remaining * 1000) / 10,
                usedPercent: Math.round((1 - remaining) * 1000) / 10,
                resetTime: typeof b.reset_time === 'string' && b.reset_time ? b.reset_time : null,
              };
            })
        : [],
    }));
  return {
    description: typeof data.description === 'string' ? data.description.slice(0, 1000) : '',
    groups,
  };
}

function normalizeCreditsData(payload) {
  const data = payload?.command?.data;
  if (!data || typeof data !== 'object') return null;
  const remaining = typeof data.remaining_credits === 'number' && Number.isFinite(data.remaining_credits)
    ? data.remaining_credits
    : null;
  const purchaseUrl = typeof data.purchase_url === 'string' && /^https:\/\//i.test(data.purchase_url)
    ? data.purchase_url
    : null;
  return { remaining, purchaseUrl };
}

async function runCliCommand(bin, root, commandText, timeoutMs = 15_000) {
  const { stdout } = await execFileAsync(
    bin,
    ['-p', commandText, '--output-format', 'json', '--print-timeout', '15s'],
    {
      cwd: root,
      env: { ...agentEnv(), NO_COLOR: '1' },
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  return parseJsonFromStdout(stdout);
}

export class AgyAccountUsageService {
  #cache = null;
  #inflight = null;
  #ttlMs;

  constructor({ bin, root, getVersion, getSecurityPreset, ttlMs = 60_000 }) {
    this.bin = bin;
    this.root = root;
    this.getVersion = getVersion;
    this.getSecurityPreset = getSecurityPreset;
    this.#ttlMs = ttlMs;
  }

  invalidate() {
    this.#cache = null;
  }

  async get({ force = false } = {}) {
    if (!force && this.#cache && Date.now() - this.#cache.updatedAt < this.#ttlMs) {
      return { ...this.#cache, securityPreset: this.getSecurityPreset?.() || null };
    }
    if (this.#inflight) return this.#inflight;
    this.#inflight = this.#fetch().finally(() => { this.#inflight = null; });
    return this.#inflight;
  }

  async #fetch() {
    const identity = await readAgyAccountIdentity();
    const [usageRes, creditsRes] = await Promise.allSettled([
      runCliCommand(this.bin, this.root, '/usage'),
      runCliCommand(this.bin, this.root, '/credits'),
    ]);
    const usage = usageRes.status === 'fulfilled' ? normalizeUsageData(usageRes.value) : null;
    const credits = creditsRes.status === 'fulfilled' ? normalizeCreditsData(creditsRes.value) : null;
    const snapshot = {
      account: {
        email: identity.email,
        authMethod: identity.authMethod,
      },
      version: this.getVersion?.() || null,
      securityPreset: this.getSecurityPreset?.() || null,
      usage,
      credits,
      updatedAt: Date.now(),
    };
    this.#cache = snapshot;
    return snapshot;
  }
}
