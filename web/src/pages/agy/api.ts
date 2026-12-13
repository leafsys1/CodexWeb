import { ApiFailure, authEvents } from '../../api';
import type { SessionAttentionLabel } from '../../../../shared/api.js';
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

export interface AgyAccountIdentity {
  email: string | null;
  authMethod: string | null;
}

export interface AgyQuotaBucket {
  id: string;
  name: string;
  description: string;
  window: string;
  remainingPercent: number;
  usedPercent: number;
  resetTime: string | null;
}

export interface AgyQuotaGroup {
  name: string;
  description: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyAccountUsage {
  authenticated?: boolean;
  account: AgyAccountIdentity;
  version: string | null;
  securityPreset: AgySecurityPreset | null;
  usage: { description: string; groups: AgyQuotaGroup[] } | null;
  credits: { remaining: number | null; purchaseUrl: string | null } | null;
  updatedAt: number;
}

export interface AgyStatus {
  authenticated: boolean;
  images?: boolean;
  version: string | null;
  account?: AgyAccountIdentity | null;
  capabilities?: { localWorkspace?: boolean };
  login: LoginState;
}

export interface AgyWebMetadata {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  attentionLabel?: SessionAttentionLabel | null;
  sideChatParentId?: string;
  projectId?: string | null;
}
export interface AgySession {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: string | null;
  web?: AgyWebMetadata;
  running?: boolean;
  needsApproval?: boolean;
}
export interface AgyCollection {
  id: string;
  name: string;
  projectId?: string | null;
  parentGroupId?: string | null;
  color?: string | null;
  createdAt: number;
  updatedAt: number;
  sessionIds: string[];
}
export interface AgySubagentInfo {
  id: string;
  name: string;
  typeName?: string;
  model?: string;
  prompt?: string;
  status: 'running' | 'completed' | 'idle' | 'interrupted' | 'failed' | 'unknown';
  depth: number;
  updatedAt: number;
}
export interface AgySubagentDetail {
  agent: AgySubagentInfo;
  entries: AgyMessage[];
  hasMore: boolean;
}
export interface AgySkillInfo {
  name: string;
  description: string;
  path: string;
  scope: 'workspace' | 'global' | 'builtin';
  enabled: boolean;
}
export interface AgyMcpServer {
  name: string;
  type: 'http' | 'stdio';
  enabled: boolean;
  url: string | null;
  command: string | null;
  args: string[];
  headerKeys: string[];
  envKeys: string[];
}
export interface AgyPluginInfo {
  name: string;
  enabled: boolean;
  source: string;
}
export interface AgyAdminConfig {
  configDir: string;
  mcpServers: AgyMcpServer[];
  skills: AgySkillInfo[];
  plugins: AgyPluginInfo[];
}

export interface AgyTool { id?: string; title: string; kind?: string; status?: string; hasDetails?: boolean; input?: unknown; content?: unknown; locations?: unknown }
export interface AgyMessage {
  id: string;
  role: 'user' | 'assistant' | 'thinking' | 'tool' | 'plan';
  text?: string;
  timestamp?: number | null;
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
  goal?: { objective: string; status: 'draft' | 'active' | 'paused' | 'stopped' | 'complete' | 'budgetLimited' | 'failed'; budgetTokens?: number | null } | null;
  goalElapsedMs?: number;
  goalStartedAt?: number | null;
  goalTurns?: number;
  supportsFork?: boolean;
  handoff?: CodexHandoffInfo | null;
  error: string | null;
  stopReason: string | null;
  replacedSessionId?: string | null;
}

export interface HandoffMessage { role: 'user' | 'assistant'; text: string }
export interface CodexHandoffInfo { sourceId: string; sourceKind?: 'codex' | 'agy'; title: string; pending: boolean; truncated: boolean; count: number }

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
