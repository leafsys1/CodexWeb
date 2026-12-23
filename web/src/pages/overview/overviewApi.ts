import { currentOwner } from '../collab/access';
import { ApiFailure, get, qs } from '../../api';
import type {
  ApprovalInfo,
  CodexStatusInfo,
  DshIntegrationStatus,
  OrcaIntegrationStatus,
  SessionAttentionLabel,
  SessionInfo,
} from '../../../../shared/api.js';
import {
  agyRequest,
  agySessionUrl,
  type AgySession,
} from '../agy/api';
import {
  orcaRequest,
  type OrcaRunRow,
  type OrcaWorkerRow,
} from '../collab/collabApi';

export type HarnessId = 'codex' | 'agy' | 'dsh' | 'orca';
export type HarnessHealth = 'ready' | 'admin_required' | 'offline';
export type TaskStatusKind = 'running' | 'blocked' | 'review' | 'done' | 'idle';

export interface ResearchMilestone {
  heading: string;
  snippet: string;
}

export interface LinkedSession {
  key: string;
  id: string;
  harness: HarnessId;
  title: string;
  running: boolean;
  needsApproval: boolean;
  attentionLabel: SessionAttentionLabel | null;
  updatedAt: number;
  href: string | null;
  cwd: string;
}

export interface WorkspaceProjectGroup {
  rel: string;
  name: string;
  topProject: string;
  count: number;
  runningCount: number;
  blockedCount: number;
  doneCount: number;
  latestAt: number;
}

export interface ProgressTaskRecord {
  id: string;
  taskId: string;
  title: string;
  projectRel: string;
  projectName: string;
  topProject: string;
  dirRel: string;
  status: TaskStatusKind;
  statusText: string;
  resultSummary: string;
  highlights: string[];
  nextStep: string | null;
  blocker: string | null;
  resultPath: string | null;
  resultUpdatedAt: number | null;
  resultBytes: number;
  researchPath: string | null;
  researchUpdatedAt: number | null;
  researchBytes: number;
  researchMilestones: number;
  researchLatestHeading: string | null;
  researchLatestSnippet: string | null;
  milestones: ResearchMilestone[];
  sessionRefs: string[];
  updatedAt: number;
  linkedSessions: LinkedSession[];
  hasLiveRunning: boolean;
  hasLiveApproval: boolean;
}

export interface HarnessPulse {
  id: HarnessId;
  health: HarnessHealth;
  runningCount: number;
  approvalCount: number;
  totalCount: number;
  homeHref: string;
}

export interface ResearchBoardSnapshot {
  fetchedAt: number;
  workspaceRoot: string;
  adminLocked: boolean;
  pulses: Record<HarnessId, HarnessPulse>;
  projects: WorkspaceProjectGroup[];
  tasks: ProgressTaskRecord[];
  pendingApprovals: LinkedSession[];
  unlinkedRunning: LinkedSession[];
}

interface DshCachedSession {
  id: string;
  title: string;
  cwd: string;
  updatedAt: number;
  running: boolean;
  blank?: boolean;
  archived?: boolean;
}

function readCachedDshSessions(): DshCachedSession[] {
  try {
    const raw = sessionStorage.getItem('cc.dsh.catalog.v1.dsh.' + currentOwner());
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { sessions?: unknown };
    if (!Array.isArray(parsed.sessions)) return [];
    return parsed.sessions.filter(
      (s): s is DshCachedSession => Boolean(s && typeof (s as DshCachedSession).id === 'string' && !(s as DshCachedSession).archived && !(s as DshCachedSession).blank),
    );
  } catch {
    return [];
  }
}

function matchSessionsToTask(task: Omit<ProgressTaskRecord, 'linkedSessions' | 'hasLiveRunning' | 'hasLiveApproval'>, allSessions: LinkedSession[]): LinkedSession[] {
  const matched: LinkedSession[] = [];
  const seen = new Set<string>();
  const taskToken = task.taskId.toLowerCase();
  const baseTaskToken = taskToken.split('/')[0] || taskToken;
  const refs = task.sessionRefs.map((r) => r.toLowerCase());
  const dirLower = task.dirRel.toLowerCase();

  for (const s of allSessions) {
    if (seen.has(s.key)) continue;
    const sid = s.id.toLowerCase();
    const title = s.title.toLowerCase();
    const cwd = s.cwd.toLowerCase();

    const byRef = refs.some((ref) => sid === ref || sid.startsWith(ref) || ref.startsWith(sid.slice(0, 8)));
    const byDir = Boolean(cwd && cwd.endsWith('/' + dirLower));
    const byTaskToken =
      baseTaskToken.length >= 5 &&
      ((title.split(/[^a-z0-9-]+/).includes(baseTaskToken) || cwd.split('/').includes(baseTaskToken)));

    if (byRef || byDir || byTaskToken) {
      seen.add(s.key);
      matched.push(s);
    }
  }

  matched.sort((a, b) => {
    if (a.needsApproval !== b.needsApproval) return a.needsApproval ? -1 : 1;
    if (a.running !== b.running) return a.running ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
  return matched.slice(0, 6);
}

export async function fetchResearchBoard(admin: boolean, force = false): Promise<ResearchBoardSnapshot> {
  const [
    progressRes,
    codexSessionsRes,
    codexApprovalsRes,
    codexStatusRes,
    agySessionsRes,
    dshStatusRes,
    orcaStatusRes,
  ] = await Promise.allSettled([
    admin ? orcaRequest<{ projects: WorkspaceProjectGroup[]; tasks: Omit<ProgressTaskRecord, 'linkedSessions' | 'hasLiveRunning' | 'hasLiveApproval'>[] }>(`/progress${force ? '?refresh=1' : ''}`) : Promise.reject(new ApiFailure(403, 'admin_required')),
    get<{ sessions: SessionInfo[]; workspaceRoot: string }>('/api/sessions'),
    get<{ approvals: ApprovalInfo[] }>('/api/approvals'),
    get<CodexStatusInfo>('/api/codex/status'),
    admin ? agyRequest<{ sessions: AgySession[] }>('/sessions') : Promise.reject(new ApiFailure(403, 'admin_required')),
    admin ? get<DshIntegrationStatus>('/api/integrations/dsh/status') : Promise.reject(new ApiFailure(403, 'admin_required')),
    admin ? get<OrcaIntegrationStatus>('/api/integrations/orca/status') : Promise.reject(new ApiFailure(403, 'admin_required')),
  ]);

  const workspaceRoot = codexSessionsRes.status === 'fulfilled' ? (codexSessionsRes.value.workspaceRoot ?? '') : '';
  const allSessions: LinkedSession[] = [];

  // Codex sessions
  const codexSessions = codexSessionsRes.status === 'fulfilled'
    ? (codexSessionsRes.value.sessions ?? []).filter((s) => !s.archivedAt && !s.sideChatParentId)
    : [];
  const codexApprovals = codexApprovalsRes.status === 'fulfilled' ? (codexApprovalsRes.value.approvals ?? []) : [];
  const codexApprovalSet = new Set(codexApprovals.map((a) => a.sessionId));
  let codexRunning = 0;
  let codexApprovalCount = 0;
  for (const s of codexSessions) {
    const needsApproval = codexApprovalSet.has(s.id);
    if (s.running) codexRunning += 1;
    if (needsApproval) codexApprovalCount += 1;
    allSessions.push({
      key: `codex:${s.id}`,
      id: s.id,
      harness: 'codex',
      title: s.title || s.id,
      running: Boolean(s.running),
      needsApproval,
      attentionLabel: s.attentionLabel ?? null,
      updatedAt: s.updatedAt || s.createdAt || 0,
      href: '/s/' + encodeURIComponent(s.id),
      cwd: s.cwd,
    });
  }

  // AGY sessions
  let agyHealth: HarnessHealth = 'offline';
  let agyRunning = 0;
  let agyApprovalCount = 0;
  let agyTotal = 0;
  if (agySessionsRes.status === 'fulfilled') {
    agyHealth = 'ready';
    const list = (agySessionsRes.value.sessions ?? []).filter((s) => !s.web?.archived && !s.web?.sideChatParentId);
    agyTotal = list.length;
    for (const s of list) {
      if (s.running) agyRunning += 1;
      if (s.needsApproval) agyApprovalCount += 1;
      const ts = s.updatedAt ? Date.parse(s.updatedAt) : 0;
      allSessions.push({
        key: `agy:${s.sessionId}`,
        id: s.sessionId,
        harness: 'agy',
        title: s.web?.title || s.title || s.sessionId,
        running: Boolean(s.running),
        needsApproval: Boolean(s.needsApproval),
        attentionLabel: s.web?.attentionLabel ?? null,
        updatedAt: Number.isFinite(ts) ? ts : 0,
        href: agySessionUrl(s.sessionId),
        cwd: s.cwd,
      });
    }
  } else if (agySessionsRes.reason instanceof ApiFailure && agySessionsRes.reason.code === 'admin_required') {
    agyHealth = 'admin_required';
  }

  // DSH sessions
  let dshHealth: HarnessHealth = 'offline';
  if (dshStatusRes.status === 'fulfilled') {
    dshHealth = dshStatusRes.value.state === 'ready' ? 'ready' : 'offline';
  } else if (!admin) {
    dshHealth = 'admin_required';
  }
  const dshList = readCachedDshSessions();
  let dshRunning = 0;
  for (const s of dshList) {
    if (s.running) dshRunning += 1;
    allSessions.push({
      key: `dsh:${s.id}`,
      id: s.id,
      harness: 'dsh',
      title: s.title || s.id,
      running: Boolean(s.running),
      needsApproval: false,
      attentionLabel: null,
      updatedAt: s.updatedAt || 0,
      href: '/dsh/s/' + encodeURIComponent(s.id),
      cwd: s.cwd,
    });
  }

  // Orca workers
  let orcaHealth: HarnessHealth = 'offline';
  let orcaRunning = 0;
  let orcaTotal = 0;
  if (orcaStatusRes.status === 'fulfilled' && orcaStatusRes.value.state === 'ready') {
    orcaHealth = 'ready';
    try {
      const orcaData = await orcaRequest<{ runs: OrcaRunRow[]; workers: OrcaWorkerRow[] }>('/runs');
      const workers = orcaData.workers ?? [];
      orcaTotal = workers.length;
      for (const w of workers) {
        const statusText = String(w.status || '').toLowerCase();
        const isRunning = ['running', 'starting', 'active', 'busy', 'pending'].includes(statusText);
        if (isRunning) orcaRunning += 1;
        const id = w.dispatchId || w.id || '';
        allSessions.push({
          key: `orca:${id}`,
          id,
          harness: 'orca',
          title: w.displayName || `${w.agent || 'worker'} · ${id}`,
          running: isRunning,
          needsApproval: statusText === 'waiting' || statusText === 'blocked',
          attentionLabel: null,
          updatedAt: typeof w.updatedAt === 'number' ? w.updatedAt : Date.now(),
          href: null,
          cwd: w.worktreePath || w.worktree || '',
        });
      }
    } catch { /* ignore */ }
  } else if (!admin) {
    orcaHealth = 'admin_required';
  }

  // Tasks from result.md + research.md scanner
  const adminLocked = !admin || (progressRes.status === 'rejected' && progressRes.reason instanceof ApiFailure && progressRes.reason.code === 'admin_required');
  const rawProjects = progressRes.status === 'fulfilled' ? (progressRes.value.projects ?? []) : [];
  const rawTasks = progressRes.status === 'fulfilled' ? (progressRes.value.tasks ?? []) : [];

  const linkedSessionKeys = new Set<string>();
  const tasks: ProgressTaskRecord[] = rawTasks.map((t) => {
    const linked = matchSessionsToTask(t, allSessions);
    for (const s of linked) linkedSessionKeys.add(s.key);
    const hasLiveRunning = linked.some((s) => s.running);
    const hasLiveApproval = linked.some((s) => s.needsApproval);
    const effectiveStatus: TaskStatusKind = hasLiveRunning ? 'running' : t.status;
    return {
      ...t,
      status: effectiveStatus,
      linkedSessions: linked,
      hasLiveRunning,
      hasLiveApproval,
    };
  });

  tasks.sort((a, b) => {
    if (a.hasLiveApproval !== b.hasLiveApproval) return a.hasLiveApproval ? -1 : 1;
    if (a.hasLiveRunning !== b.hasLiveRunning) return a.hasLiveRunning ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  const pendingApprovals = allSessions.filter((s) => s.needsApproval);
  const unlinkedRunning = allSessions.filter((s) => s.running && !linkedSessionKeys.has(s.key));

  return {
    fetchedAt: Date.now(),
    workspaceRoot,
    adminLocked,
    pulses: {
      codex: {
        id: 'codex',
        health: codexStatusRes.status === 'fulfilled' && codexStatusRes.value.state === 'ready' ? 'ready' : (codexSessionsRes.status === 'fulfilled' ? 'ready' : 'offline'),
        runningCount: codexRunning,
        approvalCount: codexApprovalCount,
        totalCount: codexSessions.length,
        homeHref: '/',
      },
      agy: {
        id: 'agy',
        health: agyHealth,
        runningCount: agyRunning,
        approvalCount: agyApprovalCount,
        totalCount: agyTotal,
        homeHref: '/agy',
      },
      dsh: {
        id: 'dsh',
        health: dshHealth,
        runningCount: dshRunning,
        approvalCount: 0,
        totalCount: dshList.length,
        homeHref: '/dsh',
      },
      orca: {
        id: 'orca',
        health: orcaHealth,
        runningCount: orcaRunning,
        approvalCount: 0,
        totalCount: orcaTotal,
        homeHref: '/?view=overview',
      },
    },
    projects: rawProjects,
    tasks,
    pendingApprovals,
    unlinkedRunning,
  };
}

export async function fetchTaskDocument(relPath: string): Promise<{ text: string; truncated?: boolean }> {
  try {
    const res = await get<{ text: string }>(`/api/files/text${qs({ path: relPath })}`);
    return { text: res.text ?? '' };
  } catch {
    const res = await orcaRequest<{ text: string; truncated?: boolean }>(`/progress/doc${qs({ path: relPath })}`);
    return { text: res.text ?? '', truncated: res.truncated };
  }
}
