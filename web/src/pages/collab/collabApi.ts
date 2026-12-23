import { ApiFailure, authEvents, get, post } from '../../api';
import { agyRequest, agySessionPath, type AgySnapshot } from '../agy/api';
import { applyProjectNameOverrides } from '../console/projectRename';
import type {
  ActiveTurnSnapshot,
  ConsoleProject,
  ModelInfo,
  OrcaIntegrationStatus,
  SessionInfo,
  TranscriptEntry,
  TranscriptPage,
} from '../../../../shared/api.js';
import type { ErrorCode } from '../../../../shared/errors.js';

export const ORCA_API = '/integrations/orca/api';

// ---- Shared Projects & Models ----

export async function fetchWorkspaceProjects(): Promise<{ projects: ConsoleProject[]; root: string }> {
  const data = await get<{ projects: ConsoleProject[]; workspaceRoot?: string; root?: string }>('/api/projects');
  return { projects: applyProjectNameOverrides(data.projects ?? []), root: data.workspaceRoot ?? data.root ?? '' };
}

export async function fetchCodexModels(): Promise<ModelInfo[]> {
  try {
    const data = await get<{ models: ModelInfo[] }>('/api/codex/models');
    return data.models ?? [];
  } catch {
    return [];
  }
}

// ---- Antigravity (Gemini) Engine Helpers ----

export async function createAgyCollabSession(cwd: string, title: string, model?: string, effort?: string, projectId?: string | null): Promise<AgySnapshot> {
  const raw = await agyRequest<AgySnapshot | { session: AgySnapshot }>('/sessions', { cwd, ...(title ? { title } : {}) });
  const created = 'session' in raw && raw.session ? raw.session : (raw as AgySnapshot);
  const sid = created.sessionId;
  const metaPatch: Record<string, unknown> = {};
  if (title && created.web?.title !== title && created.title !== title) metaPatch.title = title;
  if (projectId) metaPatch.projectId = projectId;
  if (Object.keys(metaPatch).length > 0) {
    await agyRequest(agySessionPath(sid, 'metadata'), metaPatch).catch(() => undefined);
  }
  if (model) {
    await agyRequest(agySessionPath(sid, 'config'), { configId: 'model', value: model }).catch(() => undefined);
  }
  if (effort) {
    await agyRequest(agySessionPath(sid, 'config'), { configId: 'thinking_level', value: effort }).catch(() => undefined);
  }
  return created;
}

export async function getAgySnapshot(sessionId: string): Promise<AgySnapshot> {
  const raw = await agyRequest<AgySnapshot | { session: AgySnapshot }>(agySessionPath(sessionId, 'open'), {});
  return 'session' in raw && raw.session ? raw.session : (raw as AgySnapshot);
}

export async function sendAgyPrompt(sessionId: string, text: string): Promise<void> {
  await agyRequest(agySessionPath(sessionId, 'prompt'), { prompt: text, acceptOnly: true });
}

export async function cancelAgySession(sessionId: string): Promise<void> {
  await agyRequest(agySessionPath(sessionId, 'cancel'), {}).catch(() => undefined);
}

export function extractLatestAgyAssistantText(snapshot: AgySnapshot): string {
  const msgs = snapshot.messages ?? [];
  const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
  const slice = lastUserIdx >= 0 ? msgs.slice(lastUserIdx + 1) : msgs;
  const parts = slice
    .filter((m) => m.role === 'assistant' && m.text?.trim())
    .map((m) => m.text!.trim());
  return parts.join('\n\n').trim();
}

// ---- Codex (GPT) Engine Helpers ----

export async function createCodexCollabSession(
  opts: { title: string; projectId?: string | null; folder?: string | null },
): Promise<SessionInfo> {
  const payload: Record<string, string> = { title: opts.title };
  if (opts.projectId) payload.projectId = opts.projectId;
  else if (opts.folder) payload.folder = opts.folder;
  const data = await post<{ session: SessionInfo }>('/api/sessions', payload);
  return data.session;
}

export async function startCodexTurn(
  sessionId: string,
  text: string,
  opts: { model?: string | null; effort?: string | null } = {},
): Promise<void> {
  const payload: Record<string, unknown> = { text };
  if (opts.model) payload.model = opts.model;
  if (opts.effort) payload.effort = opts.effort;
  await post(`/api/sessions/${encodeURIComponent(sessionId)}/turns`, payload);
}

export async function interruptCodexSession(sessionId: string): Promise<void> {
  await post(`/api/sessions/${encodeURIComponent(sessionId)}/interrupt`, {}).catch(() => undefined);
}

export async function getCodexSessionState(sessionId: string): Promise<{
  session: SessionInfo;
  turn: ActiveTurnSnapshot | null;
}> {
  return get<{ session: SessionInfo; turn: ActiveTurnSnapshot | null }>(`/api/sessions/${encodeURIComponent(sessionId)}`);
}

export async function getCodexLatestHistory(sessionId: string, limit = 120): Promise<TranscriptEntry[]> {
  const page = await get<TranscriptPage>(
    `/api/sessions/${encodeURIComponent(sessionId)}/history?limit=${limit}`,
  );
  return page.entries ?? [];
}

export function extractLatestCodexAssistantText(
  turn: ActiveTurnSnapshot | null,
  entries: TranscriptEntry[],
): string {
  if (turn) {
    const liveParts = turn.items
      .filter((entry) => entry.item.type === 'agentMessage' && typeof (entry.item as { text?: string }).text === 'string')
      .map((entry) => ((entry.item as { text?: string }).text ?? '').trim())
      .filter(Boolean);
    if (liveParts.length > 0) return liveParts.join('\n\n');
  }
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.kind === 'userMessage') {
      lastUserIdx = i;
      break;
    }
  }
  const slice = lastUserIdx >= 0 ? entries.slice(lastUserIdx + 1) : entries;
  const parts: string[] = [];
  for (const entry of slice) {
    if (entry.kind === 'agentMessage') {
      const text = entry.data?.item?.text ?? entry.data?.text;
      if (typeof text === 'string' && text.trim()) parts.push(text.trim());
    }
  }
  return parts.join('\n\n').trim();
}

// ---- Orca Bridge (Route 2) Helpers ----

export interface OrcaBridgeStatus {
  ok: boolean;
  appVersion: string | null;
  runtimeState: string;
  graphState: string;
  reachable: boolean;
  pid: number | null;
  workspaceRoot: string;
  supportedAgents: string[];
  hosts: Array<{ id: string; name: string; machineName?: string; platform?: string }>;
}

export interface OrcaProjectRow {
  id: string;
  name?: string;
  displayName?: string;
  path?: string;
  kind?: string;
}

export interface OrcaRunRow {
  id: string;
  objective?: string;
  title?: string;
  status?: string;
  legacy?: boolean;
  createdAt?: string | number;
  updatedAt?: string | number;
}

export interface OrcaTaskRow {
  id: string;
  title?: string;
  displayName?: string;
  status?: string;
  spec?: string;
  result?: unknown;
}

export interface OrcaWorkerRow {
  dispatchId?: string;
  id?: string;
  taskId?: string;
  runId?: string;
  agent?: string;
  displayName?: string;
  status?: string;
  worktreePath?: string;
  worktree?: string;
  model?: string;
  effort?: string;
  updatedAt?: string | number;
  createdAt?: string | number;
}

export interface OrcaInboxMessage {
  id?: string;
  from?: string;
  from_handle?: string;
  to?: string;
  to_handle?: string;
  type?: string;
  subject?: string;
  body?: string;
  createdAt?: string | number;
}

export async function probeOrcaIntegration(): Promise<
  | { state: 'ready' | 'not_configured' | 'not_running'; info: OrcaIntegrationStatus }
  | { state: 'proxy_pending_restart' }
  | { state: 'admin_required' }
  | { state: 'error'; message: string }
> {
  try {
    const info = await get<OrcaIntegrationStatus>('/api/integrations/orca/status');
    return { state: info.state, info };
  } catch (err) {
    if (err instanceof ApiFailure) {
      if (err.status === 404) return { state: 'proxy_pending_restart' };
      if (err.code === 'admin_required' || err.code === 'orca_access_denied') return { state: 'admin_required' };
      return { state: 'error', message: err.detail || err.code };
    }
    return { state: 'error', message: err instanceof Error ? err.message : 'network' };
  }
}

export async function orcaRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(ORCA_API + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'X-CodexWeb-Orca': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiFailure(0, 'network');
  }
  const payload = await response.json().catch(() => null) as { error?: { code?: ErrorCode; message?: string } } | null;
  if (!response.ok) {
    const code = payload?.error?.code ?? 'internal';
    if (code === 'login_required' || code === 'setup_required') authEvents.dispatchEvent(new Event('lost'));
    throw new ApiFailure(response.status, code, payload?.error?.message);
  }
  return payload as T;
}
