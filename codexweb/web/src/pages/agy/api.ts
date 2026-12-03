import { ApiFailure, authEvents } from '../../api';
import type { ErrorCode } from '../../../../shared/errors.js';

export const AGY_API = '/integrations/agy/api';
export class AgyGoogleAuthRequired extends Error {}

export const agySecurityPresets = ['default', 'full-machine', 'turbo'] as const;
export type AgySecurityPreset = (typeof agySecurityPresets)[number];

export interface LoginState {
  state: 'idle' | 'starting' | 'awaiting_code' | 'verifying' | 'complete' | 'failed' | 'cancelled' | 'expired';
  authorizationUrl?: string | null;
  message?: string | null;
}

export interface AgyStatus {
  authenticated: boolean;
  images?: boolean;
  version: string | null;
  login: LoginState;
}

export interface AgyWebMetadata { title?: string; pinned?: boolean; archived?: boolean }
export interface AgySession {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: string | null;
  web?: AgyWebMetadata;
  running?: boolean;
  needsApproval?: boolean;
}

export interface AgyTool { title: string; status?: string; input?: unknown; content?: unknown; locations?: unknown }
export interface AgyMessage {
  id: string;
  role: 'user' | 'assistant' | 'thinking' | 'tool' | 'plan';
  text?: string;
  images?: Array<{ id: string; mimeType: string }>;
  tool?: AgyTool;
}
export interface AgyPermission {
  id: string;
  tool: AgyTool;
  options: Array<{ optionId: string; name: string; kind: string }>;
}
interface ConfigValue { name: string; value: string }
export interface AgyConfig {
  id: string;
  name: string;
  type: string;
  category?: string;
  currentValue: string;
  options: Array<ConfigValue | { name: string; options: ConfigValue[] }>;
}
export interface AgySnapshot extends Omit<AgySession, 'updatedAt'> {
  busy: boolean;
  loaded: boolean;
  loading: boolean;
  configuring: boolean;
  cancelling: boolean;
  revision: number;
  queuePaused: boolean;
  queue: Array<{ id: string; text: string; imageCount: number }>;
  configOptions: AgyConfig[];
  messages: AgyMessage[];
  permissions: AgyPermission[];
  usage: { used: number; size: number } | null;
  commands: Array<{ name: string; description: string; hint: string }>;
  activeCommand: string | null;
  goal?: { objective: string; status: 'active' | 'stopped' | 'complete' | 'failed' } | null;
  error: string | null;
  stopReason: string | null;
}

export interface AgyDirectory {
  root: string;
  cwd: string;
  parent: string | null;
  directories: Array<{ name: string; path: string }>;
}

export function agySessionPath(id: string, action?: string) {
  return '/sessions/' + encodeURIComponent(id) + (action ? '/' + action : '');
}

export function agySessionUrl(id: string) {
  return '/agy/s/' + encodeURIComponent(id);
}

export function agySessionId(path: string): string | null {
  const match = /^\/agy\/s\/([^/]+)$/.exec(path);
  if (!match) return null;
  try { return decodeURIComponent(match[1]!); } catch { return null; }
}

export async function agyRequest<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(AGY_API + url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-CodexWeb-AGY': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiFailure(0, 'network');
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { authRequired?: boolean; error?: string | { code: ErrorCode } } | null;
    if (payload?.authRequired) throw new AgyGoogleAuthRequired();
    const error = payload?.error;
    if (typeof error === 'string') throw new ApiFailure(response.status, response.status === 400 ? 'bad_request' : 'internal', error);
    const code = error?.code ?? 'internal';
    if (code === 'login_required' || code === 'setup_required') authEvents.dispatchEvent(new Event('lost'));
    throw new ApiFailure(response.status, code);
  }
  return response.json() as Promise<T>;
}

export function relativeWorkspacePath(root: string, cwd: string): string | null {
  const normalized = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const current = cwd.replace(/\\/g, '/');
  if (normalized === current) return '';
  const prefix = normalized + '/';
  return current.startsWith(prefix) ? current.slice(prefix.length) : null;
}
