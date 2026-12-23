import { currentOwner } from './access';
import { ApiFailure, get } from '../../api';
import type { SessionInfo } from '../../../../shared/api.js';
import {
  cancelAgySession,
  createAgyCollabSession,
  createCodexCollabSession,
  extractLatestAgyAssistantText,
  extractLatestCodexAssistantText,
  getAgySnapshot,
  getCodexLatestHistory,
  getCodexSessionState,
  interruptCodexSession,
  orcaRequest,
  sendAgyPrompt,
  startCodexTurn,
  type OrcaRunRow,
  type OrcaWorkerRow,
} from './collabApi';
import { agyRequest, agySessionUrl, type AgySession, type AgyStatus } from '../agy/api';

export type CollabLeadEngine = 'agy' | 'codex';
export type CollabWorkerEngine = 'codex' | 'agy' | 'orca';
export type CollabTaskStatus = 'active' | 'review' | 'done' | 'paused';
export type CollabWorkerStatus = 'idle' | 'running' | 'review' | 'done' | 'failed' | 'blocked';
export type CollabLoopState = 'idle' | 'cli_active' | 'waiting_dev' | 'waiting_audit' | 'paused' | 'passed' | 'blocked' | 'max_rounds' | 'error';

export interface CollabLoopHistoryEntry {
  round: number;
  from: 'dev' | 'audit' | 'user';
  to: 'audit' | 'dev' | 'done' | 'blocked';
  at: number;
  snippet: string;
}

export interface CollabLoopConfig {
  mode?: 'cli_peer';
  enabled: boolean;
  devGoalMode?: boolean;
  state: CollabLoopState;
  devEngine: CollabLeadEngine;
  devSessionId: string;
  auditEngine: CollabLeadEngine;
  auditSessionId: string;
  round: number;
  maxRounds: number;
  auditPrompt: string;
  fixPrompt: string;
  passMarker: string;
  blockedMarker: string;
  lastDevHash: string;
  lastAuditHash: string;
  lastRelayAt: number | null;
  lastSummary: string;
  lastError: string | null;
  history: CollabLoopHistoryEntry[];
}

export interface ExistingEngineSessionOption {
  engine: CollabLeadEngine;
  id: string;
  title: string;
  rawTitle?: string;
  cwd: string;
  folder?: string;
  running: boolean;
  updatedAt: number;
}

export interface ExistingEngineSessionPool {
  agy: ExistingEngineSessionOption[];
  codex: ExistingEngineSessionOption[];
  agyError?: string | null;
  codexError?: string | null;
}

export function filterExistingSessions(
  list: readonly ExistingEngineSessionOption[],
  query: string,
): ExistingEngineSessionOption[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...list];
  return list.filter((s) => {
    const haystack = `${s.title} ${s.rawTitle || ''} ${s.folder || ''} ${s.cwd} ${s.id}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function formatSessionOptionLabel(s: ExistingEngineSessionOption): string {
  const prefix = s.running ? '● ' : '';
  const cleanTitle = (s.title || s.id).trim();
  const cleanRaw = (s.rawTitle || '').trim();
  const extraRaw = cleanRaw && cleanRaw !== cleanTitle ? ` (${cleanRaw.slice(0, 26)}${cleanRaw.length > 26 ? '…' : ''})` : '';
  const folder = s.folder ? ` · ${s.folder}` : '';
  return `${prefix}${cleanTitle}${extraRaw}${folder}`;
}

export const DEFAULT_AUDIT_PROMPT = [
  '请作为严格、独立的对抗审计与验收专家，核查开发方本轮交付：',
  '1. 核对真实源码、实验原件、数值口径与独立复算，主动寻找逻辑漏洞、过拟合/作弊、边界遗漏、精度退化或未验证断言；',
  '2. 核查完成后，使用下方提供的 collab-task send --to dev 命令直接把裁定实时回传给开发方（审计期间开发方并行推进，无需等待其停止）；',
  '3. 发现阻断问题或待修复缺陷时使用 --verdict fix 并逐条列出证据与修改要求；',
  '4. 仅当全部核心指标与边界验证均无异议、可直接放行时使用 --verdict pass；遇必须由人工拍板或缺少外部权限/资源的硬阻塞时使用 --verdict blocked。',
].join('\n');

export const DEFAULT_FIX_PROMPT = [
  '请根据审计方实时回传的每一条问题逐项核实、修复代码或补齐真实实验证据；',
  '完成阶段整改与验证后，再次使用 collab-task send --to audit 命令主动送审，同时可继续推进下一项低冲突工作。',
].join('\n');

export interface CollabWorkerRef {
  id: string;
  engine: CollabWorkerEngine;
  title: string;
  role: string;
  runId: string | null;
  status?: CollabWorkerStatus;
  summary?: string;
  order?: number | null;
  addedAt: number;
  updatedAt?: number;
}

export interface CollabTaskRecord {
  id: string;
  title: string;
  goal: string;
  cwd: string;
  projectName: string;
  source: 'agy' | 'codex' | 'collab' | 'cli';
  leadEngine: CollabLeadEngine;
  leadSessionId: string | null;
  status: CollabTaskStatus;
  note: string;
  resultFile?: string | null;
  researchFile?: string | null;
  effectiveResultFile?: string | null;
  effectiveResearchFile?: string | null;
  versionTag?: string;
  runLabel?: string;
  headline?: string;
  loop?: CollabLoopConfig | null;
  workers: CollabWorkerRef[];
  createdAt: number;
  updatedAt: number;
}

export interface CollabTaskDocPayload {
  ok: boolean;
  kind: 'result' | 'research';
  path: string;
  updatedAt: number;
  bytes: number;
  truncated: boolean;
  text: string;
}

export interface LinkedCollabSessionMeta {
  taskId: string;
  taskTitle: string;
  taskStatus: CollabTaskStatus;
  versionTag?: string;
  runLabel?: string;
  isLead: boolean;
  role: string;
  workerStatus?: CollabWorkerStatus;
}

export interface LinkedCollabSessionsResponse {
  ok: boolean;
  agy: Record<string, LinkedCollabSessionMeta>;
  codex: Record<string, LinkedCollabSessionMeta>;
}

export interface ChatBubble {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp?: number | null;
}

export interface LiveEndpointState {
  key: string;
  engine: CollabWorkerEngine;
  id: string;
  title: string;
  running: boolean;
  needsApproval: boolean;
  snippet: string;
  updatedAt: number;
  href: string | null;
  messages: ChatBubble[];
  error?: string | null;
}

export interface BatchLiveStatus {
  running: boolean;
  needsApproval: boolean;
  title?: string;
}

export function workerRoleRank(role?: string | null): number {
  const r = String(role || '').trim().toLowerCase();
  if (!r) return 50;
  if (r === 'framework' || r === 'framework_lead' || r.includes('框架')) return 10;
  if (r === 'dev' || r === 'developer' || r.includes('开发')) return 15;
  if (r === 'operator' || r === 'op' || r === 'explore' || r.includes('算子') || r.includes('探索') || r.includes('开荒')) return 20;
  if (r === 'relay' || r === 'refine' || r === 'gpt-relay' || r.includes('精修') || r.includes('接力')) return 30;
  if (r === 'auditor' || r === 'audit' || r === 'verifier' || r === 'verify' || r === 'review' || r.includes('验收') || r.includes('盲测') || r.includes('审计') || r.includes('对抗')) return 40;
  return 50;
}

export function workerRoleCategory(role?: string | null): 'framework' | 'dev' | 'operator' | 'relay' | 'auditor' | 'other' {
  const rank = workerRoleRank(role);
  if (rank === 10) return 'framework';
  if (rank === 15) return 'dev';
  if (rank === 20) return 'operator';
  if (rank === 30) return 'relay';
  if (rank === 40) return 'auditor';
  return 'other';
}

export function sortWorkersStable(workers: readonly CollabWorkerRef[]): CollabWorkerRef[] {
  return [...workers].sort((a, b) => {
    const ra = workerRoleRank(a.role);
    const rb = workerRoleRank(b.role);
    if (ra !== rb) return ra - rb;
    const oa = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
    const ob = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
    if (oa !== ob) return oa - ob;
    return (a.addedAt || 0) - (b.addedAt || 0);
  });
}

/** Fuse live session state with CLI-reported business status: needsApproval > live running > CLI business status. */
export type EffectiveWorkerVisualStatus = 'approval' | 'running' | 'done' | 'failed' | 'blocked' | 'review' | 'idle';

export function resolveEffectiveWorkerStatus(
  cliStatus: CollabWorkerStatus | undefined,
  live: { running?: boolean; needsApproval?: boolean } | null | undefined,
): EffectiveWorkerVisualStatus {
  if (live?.needsApproval) return 'approval';
  if (live?.running) return 'running';
  if (cliStatus === 'running') return 'running';
  if (cliStatus === 'done') return 'done';
  if (cliStatus === 'failed') return 'failed';
  if (cliStatus === 'blocked') return 'blocked';
  if (cliStatus === 'review') return 'review';
  return 'idle';
}

async function orcaMethod<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const response = await fetch('/integrations/orca/api' + path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'X-CodexWeb-Orca': '1',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    throw new ApiFailure(response.status, (payload?.error?.code as never) || 'internal', payload?.error?.message);
  }
  return payload as T;
}

// Import only records left by the tab-scoped release. In-flight handoffs need
// an explicit resume so stale tabs cannot trigger a second send.
async function importPreviousTasks() {
  const prefix = 'cc.collab.browser.v1.' + currentOwner() + '.';
  const keys = Object.keys(sessionStorage).filter(key => key.startsWith(prefix));
  for (const key of keys) {
    const raw = sessionStorage.getItem(key);
    if (!raw) continue;
    const task = JSON.parse(raw) as CollabTaskRecord;
    if (task.id !== key.slice(prefix.length)) continue;
    await orcaMethod('POST', '/collab/import', task);
    if (sessionStorage.getItem(key) === raw) sessionStorage.removeItem(key);
  }
}

export async function listServerCollabTasks(): Promise<CollabTaskRecord[]> {
  await importPreviousTasks();
  const res = await orcaMethod<{ tasks: CollabTaskRecord[] }>('GET', '/collab/tasks');
  return res.tasks ?? [];
}

export async function fetchLinkedCollabSessions(): Promise<LinkedCollabSessionsResponse | null> {
  try {
    return await orcaMethod<LinkedCollabSessionsResponse>('GET', '/collab/linked-sessions');
  } catch {
    return null;
  }
}

export async function fetchCollabTaskDoc(taskId: string, kind: 'result' | 'research'): Promise<CollabTaskDocPayload> {
  return orcaMethod<CollabTaskDocPayload>('GET', `/collab/tasks/${encodeURIComponent(taskId)}/doc?kind=${kind}`);
}

export async function createServerCollabTask(input: {
  title: string;
  goal?: string;
  cwd: string;
  projectName?: string;
  source: 'agy' | 'codex' | 'collab';
  leadEngine: CollabLeadEngine;
  leadSessionId?: string | null;
  resultFile?: string | null;
  researchFile?: string | null;
  versionTag?: string;
  runLabel?: string;
  headline?: string;
  workers?: Array<{
    id: string;
    engine: CollabWorkerEngine;
    title?: string;
    role?: string;
    runId?: string | null;
    status?: CollabWorkerStatus;
    summary?: string;
    order?: number | null;
  }>;
}): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>('POST', '/collab/tasks', input);
  return res.task;
}

export async function patchServerCollabTask(
  taskId: string,
  patch: Partial<Pick<CollabTaskRecord, 'title' | 'goal' | 'status' | 'note' | 'leadSessionId' | 'resultFile' | 'researchFile' | 'versionTag' | 'runLabel' | 'headline'>>,
): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>('PATCH', `/collab/tasks/${encodeURIComponent(taskId)}`, patch);
  return res.task;
}

export async function addServerCollabWorker(
  taskId: string,
  worker: {
    engine: CollabWorkerEngine;
    id: string;
    title?: string;
    role?: string;
    runId?: string | null;
    status?: CollabWorkerStatus;
    summary?: string;
    order?: number | null;
  },
): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>('POST', `/collab/tasks/${encodeURIComponent(taskId)}/workers`, worker);
  return res.task;
}

export async function updateServerCollabWorker(
  taskId: string,
  engine: CollabWorkerEngine,
  workerId: string,
  patch: {
    status?: CollabWorkerStatus;
    summary?: string;
    title?: string;
    role?: string;
    order?: number | null;
  },
): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>(
    'PATCH',
    `/collab/tasks/${encodeURIComponent(taskId)}/workers/${encodeURIComponent(engine)}/${encodeURIComponent(workerId)}`,
    patch,
  );
  return res.task;
}

export async function deleteServerCollabTask(taskId: string): Promise<void> {
  await orcaMethod('DELETE', `/collab/tasks/${encodeURIComponent(taskId)}`);
}

export async function configureServerCollabLoop(
  taskId: string,
  input: {
    devEngine: CollabLeadEngine;
    devSessionId: string;
    auditEngine: CollabLeadEngine;
    auditSessionId: string;
    maxRounds?: number;
    auditPrompt?: string;
    fixPrompt?: string;
    passMarker?: string;
    blockedMarker?: string;
    enableDevGoal?: boolean;
    launchDev?: boolean;
    notifyPeers?: boolean;
    attachExisting?: boolean;
  },
): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>(
    'POST',
    `/collab/tasks/${encodeURIComponent(taskId)}/loop`,
    input,
  );
  return res.task;
}

export async function controlServerCollabLoop(
  taskId: string,
  body: {
    action: 'pause' | 'resume' | 'relay_now' | 'stop' | 'update' | 'update_goal' | 'mark_passed';
    direction?: 'dev_to_audit' | 'audit_to_dev';
    forceSend?: boolean;
    devGoalMode?: boolean;
    auditPrompt?: string;
    fixPrompt?: string;
    passMarker?: string;
    blockedMarker?: string;
    goal?: string;
    syncToDev?: boolean;
  },
): Promise<CollabTaskRecord> {
  const res = await orcaMethod<{ task: CollabTaskRecord }>(
    'PATCH',
    `/collab/tasks/${encodeURIComponent(taskId)}/loop`,
    body,
  );
  return res.task;
}

export async function sendServerCollabPeer(
  taskId: string,
  body: {
    to: 'audit' | 'dev';
    message: string;
    verdict?: 'fix' | 'pass' | 'blocked';
    steer?: boolean;
  },
): Promise<{ task: CollabTaskRecord; delivery: string; round: number }> {
  const res = await orcaMethod<{ ok: boolean; task: CollabTaskRecord; delivery: string; round: number }>(
    'POST',
    `/collab/tasks/${encodeURIComponent(taskId)}/send`,
    body,
  );
  return { task: res.task, delivery: res.delivery, round: res.round };
}

export interface CollabGoalUpdateResult {
  task: CollabTaskRecord;
  delivery: 'saved_only' | 'steered' | 'queued' | 'started' | 'sent';
  goalSynced: boolean;
}

export async function updateServerCollabGoal(
  taskId: string,
  body: { goal: string; syncToDev: boolean },
): Promise<CollabGoalUpdateResult> {
  const res = await orcaMethod<{
    ok: boolean;
    task: CollabTaskRecord;
    delivery?: CollabGoalUpdateResult['delivery'];
    goalSynced?: boolean;
  }>('POST', `/collab/tasks/${encodeURIComponent(taskId)}/goal`, body);
  return {
    task: res.task,
    delivery: res.delivery ?? 'saved_only',
    goalSynced: Boolean(res.goalSynced),
  };
}

function extractFolderName(cwd: string): string {
  const clean = String(cwd || '').replace(/\/+$/, '');
  if (!clean) return '';
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

export async function fetchExistingEngineSessions(): Promise<ExistingEngineSessionPool> {
  const [agyRes, codexRes] = await Promise.allSettled([
    agyRequest<{ sessions: AgySession[] }>('/sessions'),
    get<{ sessions: SessionInfo[] }>('/api/sessions'),
  ]);
  const sortSessions = (a: ExistingEngineSessionOption, b: ExistingEngineSessionOption) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  };
  const agy: ExistingEngineSessionOption[] = agyRes.status === 'fulfilled'
    ? (agyRes.value.sessions ?? [])
        .filter((s) => !s.web?.archived && !s.web?.sideChatParentId)
        .map((s) => {
          const displayTitle = (s.web?.title || s.title || s.sessionId).trim();
          const rawTitle = (s.title || '').trim();
          const cwd = s.cwd || '';
          return {
            engine: 'agy' as const,
            id: s.sessionId,
            title: displayTitle,
            rawTitle: rawTitle && rawTitle !== displayTitle ? rawTitle : '',
            cwd,
            folder: extractFolderName(cwd),
            running: Boolean(s.running),
            updatedAt: s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0,
          };
        })
        .sort(sortSessions)
    : [];
  const codex: ExistingEngineSessionOption[] = codexRes.status === 'fulfilled'
    ? (codexRes.value.sessions ?? [])
        .filter((s) => !s.archivedAt && !s.sideChatParentId)
        .map((s) => {
          const cwd = s.cwd || '';
          return {
            engine: 'codex' as const,
            id: s.id,
            title: (s.title || s.id).trim(),
            rawTitle: '',
            cwd,
            folder: extractFolderName(cwd),
            running: Boolean(s.running),
            updatedAt: Number(s.updatedAt) || 0,
          };
        })
        .sort(sortSessions)
    : [];
  const agyError = agyRes.status === 'rejected'
    ? (agyRes.reason instanceof Error ? agyRes.reason.message : String(agyRes.reason))
    : null;
  const codexError = codexRes.status === 'rejected'
    ? (codexRes.reason instanceof Error ? codexRes.reason.message : String(codexRes.reason))
    : null;
  return { agy, codex, agyError, codexError };
}

export async function fetchAgyCapabilities(): Promise<{ authenticated: boolean; imagesAllowed: boolean }> {
  try {
    const status = await agyRequest<AgyStatus>('/status');
    return { authenticated: Boolean(status.authenticated), imagesAllowed: Boolean(status.images) };
  } catch {
    return { authenticated: false, imagesAllowed: false };
  }
}

/** O(1) batch status poll for all Codex & AGY sessions (eliminates 12-worker N+1 polling). */
export async function fetchBatchLiveSessionMap(): Promise<Record<string, BatchLiveStatus>> {
  const map: Record<string, BatchLiveStatus> = {};
  const [codexRes, agyRes] = await Promise.allSettled([
    get<{ sessions: SessionInfo[] }>('/api/sessions'),
    agyRequest<{ sessions: AgySession[] }>('/sessions'),
  ]);
  if (codexRes.status === 'fulfilled') {
    for (const s of codexRes.value.sessions ?? []) {
      map[`codex:${s.id}`] = {
        running: Boolean(s.running),
        needsApproval: false,
        title: s.title,
      };
    }
  }
  if (agyRes.status === 'fulfilled') {
    for (const s of agyRes.value.sessions ?? []) {
      map[`agy:${s.sessionId}`] = {
        running: Boolean(s.running),
        needsApproval: Boolean(s.needsApproval),
        title: s.web?.title || s.title,
      };
    }
  }
  return map;
}

export async function dispatchWorkerSession(opts: {
  target: 'codex' | 'agy' | 'orca-codex' | 'orca-agy';
  title: string;
  prompt: string;
  cwd: string;
  workspaceRoot: string;
  projectId?: string | null;
  orcaWorktree?: 'current' | 'new-child';
  isLead?: boolean;
}): Promise<{ engine: CollabWorkerEngine; id: string; title: string; runId?: string | null }> {
  if (!opts.workspaceRoot || !opts.cwd) throw new Error('Workspace unavailable');
  const short = opts.title.trim().slice(0, 64) || '协作子任务';
  const sessionTitle = (opts.isLead ? short : `[协作] ${short}`).slice(0, 110);
  if (opts.target === 'codex') {
    const relFolder = opts.workspaceRoot && opts.cwd.startsWith(opts.workspaceRoot)
      ? opts.cwd.slice(opts.workspaceRoot.length).replace(/^\/+/, '')
      : '';
    const session = await createCodexCollabSession({
      title: sessionTitle,
      projectId: opts.projectId || null,
      folder: opts.projectId ? null : (relFolder || undefined),
    });
    if (opts.prompt.trim()) {
      await startCodexTurn(session.id, opts.prompt.trim());
    }
    return { engine: 'codex', id: session.id, title: session.title || short };
  }
  if (opts.target === 'agy') {
    const snap = await createAgyCollabSession(opts.cwd, sessionTitle, undefined, undefined, opts.projectId);
    if (opts.prompt.trim()) {
      await sendAgyPrompt(snap.sessionId, opts.prompt.trim());
    }
    return { engine: 'agy', id: snap.sessionId, title: short };
  }
  const agent = opts.target === 'orca-codex' ? 'codex' : 'antigravity';
  const runRes = await orcaRequest<{ result?: { run?: { id?: string }; id?: string } }>('/runs', {
    objective: short,
  });
  const runId = runRes.result?.run?.id || runRes.result?.id;
  if (!runId) throw new Error('Failed to create Orca run');
  const workerRes = await orcaRequest<{ result?: { dispatchId?: string; dispatch?: { id?: string } } }>(
    `/runs/${encodeURIComponent(runId)}/workers`,
    {
      agent,
      taskTitle: short,
      displayName: `${agent === 'codex' ? 'Codex' : 'AGY'} · ${short}`,
      spec: opts.prompt.trim() || short,
      worktree: opts.orcaWorktree || 'current',
      keepOpen: true,
    },
  );
  const dispatchId = workerRes.result?.dispatchId || workerRes.result?.dispatch?.id;
  if (!dispatchId) throw new Error('Failed to start Orca worker');
  return { engine: 'orca', id: dispatchId, title: `${agent === 'codex' ? 'Codex' : 'AGY'} · ${short}`, runId };
}

export async function fetchLiveEndpoint(
  engine: CollabWorkerEngine,
  id: string,
  fallbackTitle: string,
  orcaWorkersCache?: Map<string, OrcaWorkerRow>,
): Promise<LiveEndpointState> {
  if (engine === 'agy') {
    const snap = await getAgySnapshot(id);
    const messages: ChatBubble[] = [];
    for (const m of snap.messages ?? []) {
      if ((m.role === 'user' || m.role === 'assistant') && m.text?.trim()) {
        messages.push({ id: m.id, role: m.role, text: m.text.trim(), timestamp: m.timestamp });
      }
    }
    const latest = extractLatestAgyAssistantText(snap);
    return {
      key: `agy:${id}`,
      engine: 'agy',
      id,
      title: snap.web?.title || snap.title || fallbackTitle,
      running: Boolean(snap.busy),
      needsApproval: (snap.permissions?.length ?? 0) > 0,
      snippet: latest.replace(/\s+/g, ' ').slice(0, 140),
      updatedAt: Date.now(),
      href: agySessionUrl(id),
      messages,
      error: snap.error,
    };
  }

  if (engine === 'codex') {
    const [state, entries] = await Promise.all([
      getCodexSessionState(id),
      getCodexLatestHistory(id, 40).catch(() => []),
    ]);
    const messages: ChatBubble[] = [];
    for (const e of entries) {
      if (e.kind === 'userMessage') {
        const content = e.data?.item?.content;
        const text = Array.isArray(content)
          ? content.filter((c: { type?: string; text?: string }) => c?.type === 'text' && c.text).map((c: { text: string }) => c.text).join('\n')
          : (typeof e.data?.text === 'string' ? e.data.text : '');
        if (text.trim()) messages.push({ id: `u:${e.id}`, role: 'user', text: text.trim(), timestamp: e.createdAt });
      } else if (e.kind === 'agentMessage') {
        const text = e.data?.item?.text ?? e.data?.text;
        if (typeof text === 'string' && text.trim()) {
          messages.push({ id: `a:${e.id}`, role: 'assistant', text: text.trim(), timestamp: e.createdAt });
        }
      }
    }
    if (state.turn) {
      const liveText = extractLatestCodexAssistantText(state.turn, []);
      if (liveText) {
        messages.push({ id: `live:${state.turn.requestId}`, role: 'assistant', text: liveText, timestamp: state.turn.startedAt });
      }
    }
    const latest = extractLatestCodexAssistantText(state.turn, entries);
    const running = Boolean(state.turn || state.session.running);
    const needsApproval = Boolean((state.turn?.approvals?.length ?? 0) > 0 || (state.turn?.questions?.length ?? 0) > 0);
    return {
      key: `codex:${id}`,
      engine: 'codex',
      id,
      title: state.session.title || fallbackTitle,
      running,
      needsApproval,
      snippet: latest.replace(/\s+/g, ' ').slice(0, 140),
      updatedAt: state.session.updatedAt || Date.now(),
      href: '/s/' + encodeURIComponent(id),
      messages,
    };
  }

  // Orca worker
  let w = orcaWorkersCache?.get(id);
  let outputText = '';
  try {
    const data = await orcaRequest<{ worker?: OrcaWorkerRow; output?: unknown; outputError?: { message?: string } | null }>(
      `/workers/${encodeURIComponent(id)}?limit=120`,
    );
    if (data.worker) w = data.worker;
    if (data.outputError?.message) outputText = data.outputError.message;
    else if (typeof data.output === 'string') outputText = data.output;
    else if (data.output) outputText = '```json\n' + JSON.stringify(data.output, null, 2) + '\n```';
  } catch (err) {
    outputText = err instanceof Error ? err.message : String(err);
  }
  const st = String(w?.status || 'done').toLowerCase();
  const running = ['running', 'starting', 'active', 'busy', 'pending'].includes(st);
  const needsApproval = st === 'waiting' || st === 'blocked';
  return {
    key: `orca:${id}`,
    engine: 'orca',
    id,
    title: w?.displayName || fallbackTitle,
    running,
    needsApproval,
    snippet: w?.worktreePath || st,
    updatedAt: typeof w?.updatedAt === 'number' ? w.updatedAt : Date.now(),
    href: null,
    messages: outputText ? [{ id: `orca:${id}`, role: 'assistant', text: outputText }] : [],
  };
}

export async function sendMessageToEndpoint(engine: CollabWorkerEngine, id: string, text: string): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  if (engine === 'agy') {
    await sendAgyPrompt(id, clean);
  } else if (engine === 'codex') {
    await startCodexTurn(id, clean);
  } else {
    await orcaRequest(`/workers/${encodeURIComponent(id)}/send`, { body: clean });
  }
}

export async function stopEndpoint(engine: CollabWorkerEngine, id: string): Promise<void> {
  if (engine === 'agy') await cancelAgySession(id);
  else if (engine === 'codex') await interruptCodexSession(id);
  else await orcaRequest(`/workers/${encodeURIComponent(id)}/stop`, {}).catch(() => undefined);
}

export async function fetchOrcaWorkerMap(): Promise<Map<string, OrcaWorkerRow>> {
  const map = new Map<string, OrcaWorkerRow>();
  try {
    const res = await orcaRequest<{ runs: OrcaRunRow[]; workers: OrcaWorkerRow[] }>('/runs');
    for (const w of res.workers ?? []) {
      const id = w.dispatchId || w.id || '';
      if (id) map.set(id, w);
    }
  } catch { /* ignore */ }
  return map;
}
