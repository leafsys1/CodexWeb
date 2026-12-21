import {
  useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type DragEvent, type ReactNode,
} from 'react';
import type { ConsoleProject, ModelInfo, SessionInfo } from '../../../../shared/api.js';
import { useSignedInKey } from '../../auth';
import { ContextMenu } from '../../components/ContextMenu';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import { SidebarFilters, SidebarNewMenu } from '../../components/SidebarActions';
import { ConfirmDialog, Modal, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate, useLocation } from '../../router';
import { AGY_GROUP_COLORS, AgyAttentionDialog, AgyGroupDialog } from '../agy/AgyOrgDialogs';
import { relativeWorkspacePath, type AgySnapshot } from '../agy/api';
import '../agy/agy.css';
import { useLocalAttentionLabels } from '../console/localAttentionLabels';
import { AddProjectDialog, ProjectSettingsDialog, RenameProjectDialog } from '../console/ProjectDialogs';
import { subscribeProjectRename } from '../console/projectRename';
import {
  applyProjectOrder, moveSidebarItem, projectActivity, readConversationOrder, readExpansion,
  readProjectIds, readSidebarValue, runningFirst, saveSidebarValue,
} from '../console/sidebarState';
import { fetchCodexModels, fetchWorkspaceProjects } from './collabApi';
import {
  addServerCollabWorker,
  configureServerCollabLoop,
  createServerCollabTask,
  DEFAULT_AUDIT_PROMPT,
  DEFAULT_FIX_PROMPT,
  deleteServerCollabTask,
  dispatchWorkerSession,
  fetchAgyCapabilities,
  fetchBatchLiveSessionMap,
  fetchExistingEngineSessions,
  fetchLiveEndpoint,
  fetchOrcaWorkerMap,
  listServerCollabTasks,
  patchServerCollabTask,
  resolveEffectiveWorkerStatus,
  sendMessageToEndpoint,
  sortWorkersStable,
  workerRoleCategory,
  type BatchLiveStatus,
  type CollabLeadEngine,
  type CollabTaskRecord,
  type CollabTaskStatus,
  type CollabWorkerEngine,
  type CollabWorkerRef,
  type EffectiveWorkerVisualStatus,
  type ExistingEngineSessionPool,
  type LiveEndpointState,
} from './collabHubApi';
import { CollabGoalModal, CollabLoopBar, CollabLoopModal, MaxRoundsInput, SessionSidePicker } from './CollabLoopPanel';
import { CollabNativeStage } from './CollabNativeStage';
import { CollabOverviewDocStage } from './CollabOverviewDocStage';
import './collabHub.css';

type LaunchMode = 'loop' | 'free';
type LoopSourceMode = 'new' | 'bind';
type DispatchTarget = 'codex' | 'agy';
type ActiveChannel =
  | { kind: 'overview' }
  | { kind: 'lead' }
  | { kind: 'worker'; engine: CollabWorkerEngine; id: string };
type CollabStatusFilter = 'all' | 'running' | 'pinned' | 'attention';

interface CollabProjectGroup {
  id: string;
  name: string;
  projectId: string;
  parentGroupId?: string | null;
  color?: string | null;
  sessionIds: string[];
  createdAt: number;
}

type CollabDragItem =
  | { kind: 'project'; id: string }
  | { kind: 'group'; id: string; projectId: string }
  | { kind: 'task'; id: string; groupKey: string };

type CollabDropTarget = {
  kind: 'project' | 'task' | 'group' | 'standalone';
  id: string;
  position: 'before' | 'inside' | 'after';
};

type CollabDialog =
  | { kind: 'project'; parent?: ConsoleProject }
  | { kind: 'project-settings' | 'rename-project'; project: ConsoleProject }
  | { kind: 'rename-task'; task: CollabTaskRecord }
  | { kind: 'attention'; task: CollabTaskRecord }
  | { kind: 'create-group'; project: ConsoleProject; parentGroup?: CollabProjectGroup }
  | { kind: 'rename-group'; group: CollabProjectGroup; project: ConsoleProject }
  | { kind: 'dissolve-group'; group: CollabProjectGroup };

interface CustomWorkerDraft {
  uid: string;
  target: DispatchTarget;
  role: string;
  worktree: 'current' | 'new-child';
  prompt: string;
}

const ROOT_PARENT_SENTINEL = '__root__';
const LAST_PROJ_KEY = 'cc.collab.lastProjectId';
const LAST_LEAD_KEY = 'cc.collab.lastLeadEngine';
const SIDEBAR_COLLAPSED_KEY = 'codexweb.collab.sidebar.collapsed';
const projectGroupNodeId = (id: string) => 'collab-pgroup-' + id;

const GROUP_COLOR_HEX: Record<string, string> = Object.fromEntries(
  AGY_GROUP_COLORS.filter((c) => c.id !== null).map((c) => [c.id!, c.hex]),
);

function readStoredString(key: string, fallback = ''): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStoredString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch { /* ignore */ }
}

function uid(): string {
  return Math.random().toString(36).slice(2, 9);
}

function readStringMap(owner: string, area: string): Record<string, string> {
  const raw = readSidebarValue<unknown>(owner, area, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([k, v]) => k.length <= 120 && typeof v === 'string' && v.length > 0 && v.length <= 120)
      .slice(0, 5000),
  );
}

function readCollabProjectGroups(owner: string): CollabProjectGroup[] {
  const raw = readSidebarValue<unknown>(owner, 'project-groups', []);
  if (!Array.isArray(raw)) return [];
  const out: CollabProjectGroup[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id || typeof rec.name !== 'string' || !rec.name.trim()) continue;
    if (typeof rec.projectId !== 'string' || !rec.projectId) continue;
    const sessionIds = Array.isArray(rec.sessionIds)
      ? [...new Set(rec.sessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0))]
      : [];
    out.push({
      id: rec.id,
      name: rec.name.trim(),
      projectId: rec.projectId,
      parentGroupId: typeof rec.parentGroupId === 'string' && rec.parentGroupId ? rec.parentGroupId : null,
      color: typeof rec.color === 'string' ? rec.color : null,
      sessionIds,
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : 0,
    });
  }
  return out;
}

function readPinnedIds(owner: string): string[] {
  const raw = readSidebarValue<unknown>(owner, 'pinned-tasks', []);
  return Array.isArray(raw) ? [...new Set(raw.filter((s): s is string => typeof s === 'string' && s.length > 0))] : [];
}

function canStartRowDrag(event: DragEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return true;
  if (target.closest('input, textarea, select, [data-no-drag]')) return false;
  return true;
}

function computeProjectDropPos(event: DragEvent): 'before' | 'inside' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect();
  const y = event.clientY - rect.top;
  if (y < rect.height * 0.25) return 'before';
  if (y > rect.height * 0.75) return 'after';
  return 'inside';
}

export function CollabHubPage({ active, admin }: { active: boolean; admin: boolean }) {
  const { t, lang } = useI18n();
  const address = useLocation();
  const signedKey = useSignedInKey();
  const keySuffix = signedKey?.id ?? 'default';
  const owner = `collab.${keySuffix}`;
  // Inherit existing AGY project order / hierarchy when Collab has no custom override yet
  const agyOwner = `agy.${keySuffix}`;
  const localAttention = useLocalAttentionLabels(owner);
  const panel = usePanelWidth('sessions');

  const [tasks, setTasks] = useState<CollabTaskRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [adminLocked, setAdminLocked] = useState<boolean>(false);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState<string>('');
  const [codexModels, setCodexModels] = useState<ModelInfo[]>([]);
  const [agyImagesAllowed, setAgyImagesAllowed] = useState<boolean>(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);
  const [launchMode, setLaunchMode] = useState<LaunchMode>('loop');
  const [loopSource, setLoopSource] = useState<LoopSourceMode>('new');
  const [targetGroupForNew, setTargetGroupForNew] = useState<string | null>(null);
  const [loopSettingsOpen, setLoopSettingsOpen] = useState<boolean>(false);

  // Unified sidebar state (reusing Codex / AGY / DSH exact patterns)
  const [query, setQuery] = useState<string>('');
  const [archived, setArchived] = useState<boolean>(false);
  const [statusFilter, setStatusFilter] = useState<CollabStatusFilter>('all');
  const [sidebar, setSidebar] = useState<boolean>(() => readStoredString(SIDEBAR_COLLAPSED_KEY, 'false') !== 'true');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false);
  const [workersOpen, setWorkersOpen] = useState<boolean>(false);

  const [expansion, setExpansion] = useState<Record<string, boolean>>(() => readExpansion(owner));
  const [projectOrder, setProjectOrder] = useState<string[]>(() => {
    const own = readProjectIds(owner, 'project-order');
    return own.length ? own : readProjectIds(agyOwner, 'project-order');
  });
  const [conversationOrder, setConversationOrder] = useState<Record<string, string[]>>(() => readConversationOrder(owner));
  const [projectParentOverrides, setProjectParentOverrides] = useState<Record<string, string>>(() => {
    const own = readStringMap(owner, 'project-parent-map');
    return Object.keys(own).length ? own : readStringMap(agyOwner, 'project-parent-map');
  });
  const [taskProjectOverrides, setTaskProjectOverrides] = useState<Record<string, string>>(() => readStringMap(owner, 'task-project-map'));
  const [projectGroups, setProjectGroups] = useState<CollabProjectGroup[]>(() => readCollabProjectGroups(owner));
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => readPinnedIds(owner));

  const [dialog, setDialog] = useState<CollabDialog | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>('');
  const [taskMenu, setTaskMenu] = useState<{ task: CollabTaskRecord; x: number; y: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ project: ConsoleProject; x: number; y: number } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ group: CollabProjectGroup; project: ConsoleProject; x: number; y: number } | null>(null);

  const dragItem = useRef<CollabDragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<CollabDropTarget | null>(null);
  const clearDrag = useCallback(() => { dragItem.current = null; setDropTarget(null); }, []);

  // Active communication channel inside selected task
  const [channel, setChannel] = useState<ActiveChannel>({ kind: 'lead' });
  const [endpoints, setEndpoints] = useState<Record<string, LiveEndpointState>>({});
  const [batchLive, setBatchLive] = useState<Record<string, BatchLiveStatus>>({});
  const [showColdWorkers, setShowColdWorkers] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [handoffBusyKey, setHandoffBusyKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CollabTaskRecord | null>(null);
  const [goalEditOpen, setGoalEditOpen] = useState<boolean>(false);

  // Right-drawer quick dispatch worker (pure AGY / Codex)
  const [dispatchOpen, setDispatchOpen] = useState<boolean>(false);
  const [workerTarget, setWorkerTarget] = useState<DispatchTarget>('codex');
  const [workerRole, setWorkerRole] = useState<string>('');
  const [workerPrompt, setWorkerPrompt] = useState<string>('');
  const [dispatching, setDispatching] = useState<boolean>(false);

  // Shared new-task fields
  const [newProjectId, setNewProjectId] = useState<string>(() => readStoredString(LAST_PROJ_KEY, ''));
  const [newLead, setNewLead] = useState<CollabLeadEngine>(() => {
    const saved = readStoredString(LAST_LEAD_KEY, 'agy');
    return saved === 'codex' ? 'codex' : 'agy';
  });

  // Mode 1: Adversarial Audit Loop fields (supports both fresh creation & binding existing sessions)
  const [loopTitle, setLoopTitle] = useState<string>('');
  const [loopDevGoal, setLoopDevGoal] = useState<string>('');
  const [loopDevEngine, setLoopDevEngine] = useState<CollabLeadEngine>('agy');
  const [loopAuditEngine, setLoopAuditEngine] = useState<CollabLeadEngine>('codex');
  const [loopAuditProjectId, setLoopAuditProjectId] = useState<string>('__same__');
  const [loopMaxRounds, setLoopMaxRounds] = useState<number>(5);
  const [loopAuditPrompt, setLoopAuditPrompt] = useState<string>(DEFAULT_AUDIT_PROMPT);
  const [loopFixPrompt, setLoopFixPrompt] = useState<string>(DEFAULT_FIX_PROMPT);
  const [loopShowAdvanced, setLoopShowAdvanced] = useState<boolean>(false);

  // Mode 2: Bind Existing Sessions into Auto Loop
  const [bindDevEngine, setBindDevEngine] = useState<CollabLeadEngine>('agy');
  const [bindDevSessionId, setBindDevSessionId] = useState<string>('');
  const [bindAuditEngine, setBindAuditEngine] = useState<CollabLeadEngine>('codex');
  const [bindAuditSessionId, setBindAuditSessionId] = useState<string>('');
  const [bindStartPhase, setBindStartPhase] = useState<'waiting_dev' | 'relay_dev_now' | 'waiting_audit' | 'relay_audit_now' | 'paused'>('waiting_dev');
  const [existingPool, setExistingPool] = useState<ExistingEngineSessionPool>({ agy: [], codex: [] });
  const [loadingExistingPool, setLoadingExistingPool] = useState<boolean>(false);

  // Mode 3: Free multi-agent orchestration fields
  const [customTitle, setCustomTitle] = useState<string>('');
  const [customGoal, setCustomGoal] = useState<string>('');
  const [customWorkers, setCustomWorkers] = useState<CustomWorkerDraft[]>([
    { uid: uid(), target: 'codex', role: '验收', worktree: 'current', prompt: '' },
  ]);

  const [creatingBusy, setCreatingBusy] = useState<boolean>(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    writeStoredString(SIDEBAR_COLLAPSED_KEY, String(!sidebar));
  }, [sidebar]);

  const ownerRef = useRef(owner);
  useEffect(() => {
    if (ownerRef.current === owner) return;
    ownerRef.current = owner;
    setExpansion(readExpansion(owner));
    const ownOrder = readProjectIds(owner, 'project-order');
    setProjectOrder(ownOrder.length ? ownOrder : readProjectIds(agyOwner, 'project-order'));
    setConversationOrder(readConversationOrder(owner));
    const ownParents = readStringMap(owner, 'project-parent-map');
    setProjectParentOverrides(Object.keys(ownParents).length ? ownParents : readStringMap(agyOwner, 'project-parent-map'));
    setTaskProjectOverrides(readStringMap(owner, 'task-project-map'));
    setProjectGroups(readCollabProjectGroups(owner));
    setPinnedIds(readPinnedIds(owner));
  }, [owner, agyOwner]);

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia('(max-width: 860px)').matches) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setSidebar((v) => !v);
    }
  }, []);

  const setNodeExpanded = useCallback((id: string, expanded: boolean) => {
    setExpansion((prev) => {
      if (prev[id] === expanded) return prev;
      const next = { ...prev, [id]: expanded };
      saveSidebarValue(owner, 'project-expansion', next);
      return next;
    });
  }, [owner]);

  const updateProjectGroups = useCallback((updater: (prev: CollabProjectGroup[]) => CollabProjectGroup[]) => {
    setProjectGroups((prev) => {
      const next = updater(prev);
      saveSidebarValue(owner, 'project-groups', next);
      return next;
    });
  }, [owner]);

  const togglePinned = useCallback((taskId: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [taskId, ...prev];
      saveSidebarValue(owner, 'pinned-tasks', next);
      return next;
    });
  }, [owner]);

  // Sync ?task=<id> from URL when navigated from AGY / Codex / Overview
  useEffect(() => {
    const queryStr = address.split('?', 2)[1] ?? '';
    const requested = new URLSearchParams(queryStr.split('#', 1)[0]).get('task');
    if (requested) {
      setSelectedId(requested);
      setCreating(false);
      setChannel({ kind: 'lead' });
      setMobileSidebarOpen(false);
    }
  }, [address]);

  const readProjects = useCallback(async () => {
    try {
      const { projects: list, root } = await fetchWorkspaceProjects();
      setProjects(list);
      setWorkspaceRoot(root);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => subscribeProjectRename(updated => {
    setProjects(cur => cur.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
  }), []);

  const loadTasks = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const list = await listServerCollabTasks();
      setAdminLocked(false);
      setTasks(list);
      setSelectedId((cur) => {
        if (cur && list.some((x) => x.id === cur)) return cur;
        return list[0]?.id ?? null;
      });
      if (list.length === 0) setCreating(true);
    } catch (err) {
      if (!admin || (err && typeof err === 'object' && 'status' in err && (err as { status: number }).status === 403)) {
        setAdminLocked(true);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [admin]);

  const hasActiveLoop = useMemo(() => tasks.some((item) => Boolean(item.loop?.enabled)), [tasks]);

  useEffect(() => {
    if (!active) return;
    void loadTasks(tasks.length > 0);
    void readProjects();
    void fetchCodexModels().then(setCodexModels).catch(() => undefined);
    void fetchAgyCapabilities().then((cap) => setAgyImagesAllowed(cap.imagesAllowed)).catch(() => undefined);

    const timer = window.setInterval(() => {
      if (!document.hidden) void loadTasks(true);
    }, hasActiveLoop ? 4_000 : 10_000);
    return () => window.clearInterval(timer);
  }, [active, admin, hasActiveLoop, loadTasks, readProjects]);

  const reloadExistingPool = useCallback(() => {
    setLoadingExistingPool(true);
    void fetchExistingEngineSessions()
      .then((res) => setExistingPool(res))
      .finally(() => setLoadingExistingPool(false));
  }, []);

  useEffect(() => {
    if (!active || !creating || launchMode !== 'loop' || loopSource !== 'bind') return;
    reloadExistingPool();
  }, [active, creating, launchMode, loopSource, reloadExistingPool]);

  // O(1) batch live session status poll covering ALL tasks without N+1 per-worker requests
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const pollBatch = () => {
      void fetchBatchLiveSessionMap().then((map) => {
        if (!cancelled) setBatchLive(map);
      }).catch(() => undefined);
    };
    pollBatch();
    const timer = window.setInterval(() => {
      if (!document.hidden) pollBatch();
    }, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active]);

  const selectedTask = useMemo(
    () => tasks.find((x) => x.id === selectedId) ?? null,
    [tasks, selectedId],
  );

  const selectedHasDocs = useMemo(
    () => Boolean(selectedTask && (selectedTask.effectiveResultFile || selectedTask.effectiveResearchFile || selectedTask.resultFile || selectedTask.researchFile)),
    [selectedTask],
  );

  const sortedSelectedWorkers = useMemo(
    () => (selectedTask ? sortWorkersStable(selectedTask.workers) : []),
    [selectedTask],
  );

  // Reset channel & collaborator drawer when switching tasks
  const skipOverviewAutoRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedTask) return;
    const hasDocs = Boolean(selectedTask.effectiveResultFile || selectedTask.effectiveResearchFile || selectedTask.resultFile || selectedTask.researchFile);
    if (skipOverviewAutoRef.current === selectedTask.id) {
      skipOverviewAutoRef.current = null;
      setChannel({ kind: 'lead' });
    } else {
      setChannel(hasDocs ? { kind: 'overview' } : { kind: 'lead' });
    }
    setWorkerTarget(selectedTask.leadEngine === 'agy' ? 'codex' : 'agy');
    setActionError(null);
    setDispatchOpen(false);
    if (window.innerWidth >= 1220 && selectedTask.workers.length > 0) {
      setWorkersOpen(true);
    } else if (selectedTask.workers.length === 0) {
      setWorkersOpen(false);
    }
  }, [selectedTask?.id]);

  // Lightweight targeted polling: only Orca workers (no native SSE) + refresh batch map on demand
  const pollSelectedEndpoints = useCallback(async (task: CollabTaskRecord) => {
    void fetchBatchLiveSessionMap().then(setBatchLive).catch(() => undefined);
    const orcaWorkers = task.workers.filter((w) => w.engine === 'orca');
    if (orcaWorkers.length === 0) return;
    const orcaMap = await fetchOrcaWorkerMap();
    const settled = await Promise.allSettled(
      orcaWorkers.map((w) => fetchLiveEndpoint('orca', w.id, w.title, orcaMap)),
    );
    setEndpoints((prev) => {
      const next = { ...prev };
      for (const r of settled) {
        if (r.status === 'fulfilled') next[r.value.key] = r.value;
      }
      return next;
    });
  }, []);

  const selectedTaskRef = useRef<CollabTaskRecord | null>(null);
  selectedTaskRef.current = selectedTask;
  const selectedTaskHasOrca = Boolean(selectedTask?.workers.some((w) => w.engine === 'orca'));

  useEffect(() => {
    if (!active || !selectedTask?.id || creating || !selectedTaskHasOrca) return;
    if (selectedTaskRef.current) void pollSelectedEndpoints(selectedTaskRef.current);
    const timer = window.setInterval(() => {
      if (!document.hidden && selectedTaskRef.current) void pollSelectedEndpoints(selectedTaskRef.current);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [active, selectedTask?.id, selectedTaskHasOrca, creating, pollSelectedEndpoints]);

  const engineLabel = useCallback((engine: CollabWorkerEngine) => {
    if (engine === 'codex') return t('nav.console');
    if (engine === 'agy') return t('nav.agy');
    return t('overview.harness.orca');
  }, [t]);

  const statusLabel = useCallback((st: CollabTaskStatus) => {
    if (st === 'review') return t('hub.status.review');
    if (st === 'done') return t('hub.status.done');
    if (st === 'paused') return t('hub.status.paused');
    return t('hub.status.active');
  }, [t]);

  const getEndpointLive = useCallback((engine: CollabWorkerEngine, id: string) => {
    const key = `${engine}:${id}`;
    const detail = endpoints[key];
    const batch = batchLive[key];
    if (!detail && !batch) return null;
    return {
      running: Boolean(detail?.running || batch?.running),
      needsApproval: Boolean(detail?.needsApproval || batch?.needsApproval),
      title: detail?.title || batch?.title,
      snippet: detail?.snippet || '',
    };
  }, [endpoints, batchLive]);

  const roleBadgeLabel = useCallback((role?: string | null): string => {
    const cat = workerRoleCategory(role);
    if (cat === 'framework') return t('hub.roleBadge.framework');
    if (cat === 'dev') return t('hub.roleBadge.dev');
    if (cat === 'operator') return t('hub.roleBadge.operator');
    if (cat === 'relay') return t('hub.roleBadge.relay');
    if (cat === 'auditor') return t('hub.roleBadge.auditor');
    const custom = String(role || '').trim();
    if (!custom || custom.toLowerCase() === 'worker') return '';
    return custom.slice(0, 10);
  }, [t]);

  const workerShortTitle = useCallback((w: CollabWorkerRef): string => {
    const raw = (w.title || '').replace(/^\[协作\]\s*/, '').trim();
    if (raw) return raw.slice(0, 28);
    if (w.role) return w.role.slice(0, 24);
    return w.id.slice(0, 12);
  }, []);

  const visualStatusLabel = useCallback((st: EffectiveWorkerVisualStatus): string => {
    if (st === 'approval') return t('overview.needsApproval');
    if (st === 'running') return t('sessions.running');
    if (st === 'done') return t('overview.state.done');
    if (st === 'failed') return t('hub.workerStatus.failed');
    if (st === 'blocked') return t('hub.workerStatus.blocked');
    if (st === 'review') return t('hub.status.review');
    return t('hub.workerStatus.idle');
  }, [t]);

  const taskLiveMetrics = useCallback((item: CollabTaskRecord) => {
    let running = 0;
    let done = 0;
    let failed = 0;
    let approval = 0;
    const total = (item.leadSessionId ? 1 : 0) + item.workers.length;
    if (item.leadSessionId) {
      const leadLive = getEndpointLive(item.leadEngine, item.leadSessionId);
      if (leadLive?.needsApproval) approval++;
      if (leadLive?.running) running++;
    }
    for (const w of item.workers) {
      const live = getEndpointLive(w.engine, w.id);
      const eff = resolveEffectiveWorkerStatus(w.status, live);
      if (eff === 'approval') approval++;
      if (eff === 'running') running++;
      else if (eff === 'done') done++;
      else if (eff === 'failed' || eff === 'blocked') failed++;
    }
    return { total, running, done, failed, approval, workerCount: item.workers.length };
  }, [getEndpointLive]);

  const isTaskRunning = useCallback((item: CollabTaskRecord) => taskLiveMetrics(item).running > 0, [taskLiveMetrics]);

  const isTaskNeedsApproval = useCallback((item: CollabTaskRecord) => taskLiveMetrics(item).approval > 0, [taskLiveMetrics]);

  // ---- Unified Project Tree & 2-Level Virtual Groups (identical to Codex / AGY / DSH) ----
  const rawProjectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const effectiveProjects = useMemo(() => {
    const parentOf = new Map<string, string | undefined>();
    for (const p of projects) {
      const ov = projectParentOverrides[p.id];
      if (ov === ROOT_PARENT_SENTINEL) parentOf.set(p.id, undefined);
      else if (ov && ov !== p.id && rawProjectsById.has(ov)) parentOf.set(p.id, ov);
      else parentOf.set(p.id, p.parentId && rawProjectsById.has(p.parentId) ? p.parentId : undefined);
    }
    return projects.map((p) => {
      let parent = parentOf.get(p.id);
      const seen = new Set<string>([p.id]);
      let cur = parent;
      while (cur) {
        if (seen.has(cur)) { parent = p.parentId && rawProjectsById.has(p.parentId) ? p.parentId : undefined; break; }
        seen.add(cur);
        cur = parentOf.get(cur);
      }
      return parent === p.parentId ? p : { ...p, parentId: parent };
    });
  }, [projects, projectParentOverrides, rawProjectsById]);
  const effectiveProjectsById = useMemo(() => new Map(effectiveProjects.map((p) => [p.id, p])), [effectiveProjects]);
  const registeredProjects = useMemo(() => new Set(effectiveProjects.map((p) => p.id)), [effectiveProjects]);

  const effectiveProjectGroups = useMemo(() => {
    const byId = new Map<string, CollabProjectGroup>();
    for (const grp of projectGroups) {
      if (!effectiveProjectsById.has(grp.projectId)) continue;
      byId.set(grp.id, grp);
    }
    const list = [...byId.values()].map((grp) => {
      if (!grp.parentGroupId || grp.parentGroupId === grp.id) return grp.parentGroupId ? { ...grp, parentGroupId: null } : grp;
      const parent = byId.get(grp.parentGroupId);
      if (!parent || parent.projectId !== grp.projectId || parent.parentGroupId) return { ...grp, parentGroupId: null };
      return grp;
    });
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  }, [projectGroups, effectiveProjectsById]);

  const projectGroupById = useMemo(() => new Map(effectiveProjectGroups.map((g) => [g.id, g])), [effectiveProjectGroups]);
  const projectGroupByTask = useMemo(() => {
    const map = new Map<string, CollabProjectGroup>();
    for (const grp of effectiveProjectGroups) {
      for (const sid of grp.sessionIds) map.set(sid, grp);
    }
    return map;
  }, [effectiveProjectGroups]);
  const topGroupsByProject = useMemo(() => {
    const map = new Map<string, CollabProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (grp.parentGroupId) continue;
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);
  const subgroupsByParent = useMemo(() => {
    const map = new Map<string, CollabProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (!grp.parentGroupId) continue;
      const list = map.get(grp.parentGroupId) ?? [];
      list.push(grp);
      map.set(grp.parentGroupId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const term = query.trim().toLocaleLowerCase();

  const baseMatches = useMemo(() => tasks.filter((item) => {
    const isDone = item.status === 'done';
    if (isDone !== archived) return false;
    if (!term) return true;
    const att = localAttention.labels[item.id]?.text ?? '';
    return [item.title, item.projectName, item.cwd, item.goal, att].some((v) => v.toLocaleLowerCase().includes(term));
  }), [tasks, archived, term, localAttention.labels]);

  const statusCounts = useMemo(() => {
    let running = 0;
    let pinned = 0;
    let attention = 0;
    for (const item of baseMatches) {
      if (isTaskRunning(item)) running++;
      if (pinnedSet.has(item.id)) pinned++;
      if (localAttention.labels[item.id] || item.status === 'review' || isTaskNeedsApproval(item)) attention++;
    }
    return { all: baseMatches.length, running, pinned, attention };
  }, [baseMatches, isTaskRunning, pinnedSet, localAttention.labels, isTaskNeedsApproval]);

  const matches = useMemo(() => {
    if (statusFilter === 'all') return baseMatches;
    if (statusFilter === 'running') return baseMatches.filter((item) => isTaskRunning(item));
    if (statusFilter === 'pinned') return baseMatches.filter((item) => pinnedSet.has(item.id));
    return baseMatches.filter((item) => Boolean(localAttention.labels[item.id]) || item.status === 'review' || isTaskNeedsApproval(item));
  }, [baseMatches, statusFilter, isTaskRunning, pinnedSet, localAttention.labels, isTaskNeedsApproval]);

  const matchesById = useMemo(() => new Map(matches.map((m) => [m.id, m])), [matches]);

  // Group matched tasks into registered projects or standalone buckets
  const grouped = useMemo(() => {
    const map = new Map<string, CollabTaskRecord[]>();
    const byDepth = [...effectiveProjects].sort((a, b) => b.path.length - a.path.length);
    for (const item of matches) {
      const explicit = taskProjectOverrides[item.id];
      let bucket: string;
      if (explicit && registeredProjects.has(explicit)) {
        bucket = explicit;
      } else {
        const rel = workspaceRoot && item.cwd ? relativeWorkspacePath(workspaceRoot, item.cwd) : null;
        const proj = rel === null
          ? undefined
          : byDepth.find((p) => {
            const pRel = p.path.replace(/^\/+|\/+$/g, '');
            return rel === pRel || rel.startsWith(pRel + '/');
          });
        bucket = proj?.id ?? (item.cwd || workspaceRoot || 'other');
      }
      const list = map.get(bucket);
      if (list) list.push(item);
      else map.set(bucket, [item]);
    }
    return map;
  }, [matches, effectiveProjects, registeredProjects, taskProjectOverrides, workspaceRoot]);

  const activityByProject = useMemo(() => {
    const runningMap = new Map<string, Array<{ running: boolean }>>();
    for (const [k, list] of grouped) {
      runningMap.set(k, list.map((item) => ({ running: isTaskRunning(item) })));
    }
    return projectActivity(effectiveProjects, runningMap);
  }, [effectiveProjects, grouped, isTaskRunning]);

  const orderedProjects = useMemo(() => applyProjectOrder(projectOrder, effectiveProjects), [projectOrder, effectiveProjects]);
  const childrenByParent = useMemo(() => {
    const map = new Map<string | undefined, ConsoleProject[]>();
    for (const p of orderedProjects) {
      const key = p.parentId && effectiveProjectsById.has(p.parentId) ? p.parentId : undefined;
      const list = map.get(key) ?? [];
      list.push(p);
      map.set(key, list);
    }
    return map;
  }, [orderedProjects, effectiveProjectsById]);
  const rootProjects = useMemo(() => childrenByParent.get(undefined) ?? [], [childrenByParent]);
  const projectSelectOptions = useMemo(() => {
    const out: Array<{ id: string; label: string; path: string }> = [];
    const seen = new Set<string>();
    const walk = (list: ConsoleProject[], prefix: string, depth: number) => {
      for (const p of list) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const fullName = prefix ? `${prefix} / ${p.name}` : p.name;
        const indent = depth > 0 ? `${'　'.repeat(depth - 1)}└ ` : '';
        out.push({ id: p.id, label: `${indent}${fullName}`, path: p.path });
        const kids = childrenByParent.get(p.id);
        if (kids?.length) walk(kids, fullName, depth + 1);
      }
    };
    walk(rootProjects, '', 0);
    for (const p of orderedProjects) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        out.push({ id: p.id, label: p.name, path: p.path });
      }
    }
    return out;
  }, [rootProjects, childrenByParent, orderedProjects]);

  const standaloneGroups = useMemo(() => {
    const out: Array<{ key: string; list: CollabTaskRecord[] }> = [];
    for (const [key, list] of grouped) {
      if (registeredProjects.has(key)) continue;
      out.push({ key, list });
    }
    return out;
  }, [grouped, registeredProjects]);

  const sortGroupTasks = useCallback((groupKey: string, list: CollabTaskRecord[]) => {
    const order = conversationOrder[groupKey] ?? [];
    const rank = new Map(order.map((id, i) => [id, i]));
    const pinnedFirst = [...list].sort((a, b) => {
      const pa = pinnedSet.has(a.id) ? 0 : 1;
      const pb = pinnedSet.has(b.id) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined || rb !== undefined) return (ra ?? order.length) - (rb ?? order.length);
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return runningFirst(pinnedFirst.map((item) => ({ ...item, running: isTaskRunning(item) })));
  }, [conversationOrder, pinnedSet, isTaskRunning]);

  // Project / Group / Task organization mutators
  const isProjectAncestor = useCallback((candidateAncestorId: string, nodeId: string) => {
    let cur = effectiveProjectsById.get(nodeId)?.parentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === candidateAncestorId) return true;
      seen.add(cur);
      cur = effectiveProjectsById.get(cur)?.parentId;
    }
    return false;
  }, [effectiveProjectsById]);

  const setProjectParent = useCallback((projectId: string, parentId: string | undefined) => {
    const raw = rawProjectsById.get(projectId);
    if (!raw) return;
    setProjectParentOverrides((prev) => {
      const next = { ...prev };
      const defaultParent = raw.parentId && rawProjectsById.has(raw.parentId) ? raw.parentId : undefined;
      if (parentId === defaultParent) delete next[projectId];
      else next[projectId] = parentId ?? ROOT_PARENT_SENTINEL;
      saveSidebarValue(owner, 'project-parent-map', next);
      return next;
    });
    if (parentId) setNodeExpanded(parentId, true);
  }, [owner, rawProjectsById, setNodeExpanded]);

  const reorderProjects = useCallback((siblings: ConsoleProject[], draggedId: string, targetId: string, after: boolean) => {
    const base = orderedProjects.map((p) => p.id);
    const next = moveSidebarItem(base, draggedId, targetId, after);
    if (next.length === base.length && siblings.length > 0) {
      setProjectOrder(next);
      saveSidebarValue(owner, 'project-order', next);
    }
  }, [orderedProjects, owner]);

  const reorderConversation = useCallback((groupKey: string, siblingIds: string[], draggedId: string, targetId: string, after: boolean) => {
    const nextIds = moveSidebarItem(siblingIds, draggedId, targetId, after);
    setConversationOrder((prev) => {
      const next = { ...prev, [groupKey]: nextIds };
      saveSidebarValue(owner, 'conversation-order', next);
      return next;
    });
  }, [owner]);

  const assignTaskToProject = useCallback((taskId: string, projectId: string | null, insert?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    // Remove from any virtual group first
    updateProjectGroups((prev) => prev.map((g) => g.sessionIds.includes(taskId) ? { ...g, sessionIds: g.sessionIds.filter((id) => id !== taskId) } : g));
    setTaskProjectOverrides((prev) => {
      const next = { ...prev };
      if (projectId) next[taskId] = projectId;
      else delete next[taskId];
      saveSidebarValue(owner, 'task-project-map', next);
      return next;
    });
    if (projectId) setNodeExpanded(projectId, true);
    if (projectId && insert) {
      const ids = [...insert.siblingIds.filter((id) => id !== taskId), taskId];
      const ordered = moveSidebarItem(ids, taskId, insert.targetId, insert.after);
      setConversationOrder((prev) => {
        const next = { ...prev, [projectId]: ordered };
        saveSidebarValue(owner, 'conversation-order', next);
        return next;
      });
    }
  }, [owner, setNodeExpanded, updateProjectGroups]);

  const moveTaskToProjectGroup = useCallback((taskId: string, group: CollabProjectGroup, insert?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    setTaskProjectOverrides((prev) => {
      const next = { ...prev, [taskId]: group.projectId };
      saveSidebarValue(owner, 'task-project-map', next);
      return next;
    });
    updateProjectGroups((prev) => prev.map((g) => g.id === group.id
      ? { ...g, sessionIds: [taskId, ...g.sessionIds.filter((id) => id !== taskId)] }
      : { ...g, sessionIds: g.sessionIds.filter((id) => id !== taskId) }));
    setNodeExpanded(group.projectId, true);
    if (group.parentGroupId) setNodeExpanded(projectGroupNodeId(group.parentGroupId), true);
    setNodeExpanded(projectGroupNodeId(group.id), true);
    if (insert) {
      const nodeKey = projectGroupNodeId(group.id);
      const ids = [...insert.siblingIds.filter((id) => id !== taskId), taskId];
      const ordered = moveSidebarItem(ids, taskId, insert.targetId, insert.after);
      setConversationOrder((prev) => {
        const next = { ...prev, [nodeKey]: ordered };
        saveSidebarValue(owner, 'conversation-order', next);
        return next;
      });
    }
  }, [owner, setNodeExpanded, updateProjectGroups]);

  const createProjectGroup = useCallback((projectId: string, name: string, color: string | null, parentGroupId: string | null = null) => {
    const id = 'cg_' + Date.now().toString(36) + '_' + uid();
    const grp: CollabProjectGroup = { id, name: name.trim(), projectId, parentGroupId, color, sessionIds: [], createdAt: Date.now() };
    updateProjectGroups((prev) => [...prev, grp]);
    setNodeExpanded(projectId, true);
    if (parentGroupId) setNodeExpanded(projectGroupNodeId(parentGroupId), true);
    setNodeExpanded(projectGroupNodeId(id), true);
  }, [setNodeExpanded, updateProjectGroups]);

  const renameProjectGroup = useCallback((groupId: string, name: string, color: string | null) => {
    updateProjectGroups((prev) => prev.map((g) => g.id === groupId ? { ...g, name: name.trim(), color } : g));
  }, [updateProjectGroups]);

  const dissolveProjectGroup = useCallback((groupId: string) => {
    updateProjectGroups((prev) => prev
      .filter((g) => g.id !== groupId)
      .map((g) => g.parentGroupId === groupId ? { ...g, parentGroupId: null } : g));
  }, [updateProjectGroups]);

  const reparentProjectGroup = useCallback((groupId: string, projectId: string, parentGroupId: string | null) => {
    const childIds = new Set((subgroupsByParent.get(groupId) ?? []).map((c) => c.id));
    updateProjectGroups((prev) => prev.map((g) => {
      if (g.id === groupId) return { ...g, projectId, parentGroupId };
      if (childIds.has(g.id)) return { ...g, projectId };
      return g;
    }));
    // Keep member tasks aligned with target project
    const grp = projectGroupById.get(groupId);
    const allMemberIds = [
      ...(grp?.sessionIds ?? []),
      ...(subgroupsByParent.get(groupId) ?? []).flatMap((c) => c.sessionIds),
    ];
    if (allMemberIds.length) {
      setTaskProjectOverrides((prev) => {
        const next = { ...prev };
        for (const tid of allMemberIds) next[tid] = projectId;
        saveSidebarValue(owner, 'task-project-map', next);
        return next;
      });
    }
    setNodeExpanded(projectId, true);
    if (parentGroupId) setNodeExpanded(projectGroupNodeId(parentGroupId), true);
  }, [owner, projectGroupById, setNodeExpanded, subgroupsByParent, updateProjectGroups]);

  const collapseAllGroups = useCallback(() => {
    const next: Record<string, boolean> = {};
    for (const p of effectiveProjects) next[p.id] = false;
    for (const g of effectiveProjectGroups) next[projectGroupNodeId(g.id)] = false;
    setExpansion(next);
    saveSidebarValue(owner, 'project-expansion', next);
  }, [effectiveProjects, effectiveProjectGroups, owner]);

  // Match project object by cwd for native session views
  const projectForCwd = useCallback((cwd: string): ConsoleProject | undefined => {
    if (!cwd || !effectiveProjects.length || !workspaceRoot) return undefined;
    const rel = relativeWorkspacePath(workspaceRoot, cwd);
    if (rel === null) return undefined;
    const byDepth = [...effectiveProjects].sort((a, b) => b.path.length - a.path.length);
    return byDepth.find((p) => {
      const pRel = p.path.replace(/^\/+|\/+$/g, '');
      return rel === pRel || rel.startsWith(pRel + '/');
    });
  }, [effectiveProjects, workspaceRoot]);

  const resolveProject = useCallback((projId: string) => {
    const found = effectiveProjectsById.get(projId);
    const root = (workspaceRoot || '/home/hzzg/.hermes/workspace/codexweb-install/workspace').replace(/\/+$/, '');
    if (!found) return { projectId: null as string | null, projectName: t('collab.workspaceRoot'), cwd: root };
    const rel = found.path.replace(/^\/+/, '');
    return { projectId: found.id, projectName: found.name, cwd: rel ? `${root}/${rel}` : root };
  }, [effectiveProjectsById, workspaceRoot, t]);

  const { hotWorkers, coldWorkers } = useMemo(() => {
    if (!selectedTask) return { hotWorkers: [], coldWorkers: [] };
    const enriched = sortedSelectedWorkers.map((w) => {
      const live = getEndpointLive(w.engine, w.id);
      const eff = resolveEffectiveWorkerStatus(w.status, live);
      return { ref: w, live, eff };
    });
    const activeList = enriched.filter((x) => x.eff === 'approval' || x.eff === 'running' || x.eff === 'failed' || x.eff === 'blocked' || x.eff === 'review');
    const settledList = enriched.filter((x) => x.eff === 'done' || x.eff === 'idle');
    const hot = activeList.length > 0 ? activeList : settledList.slice(0, 6);
    const cold = activeList.length > 0 ? settledList : settledList.slice(6);
    return { hotWorkers: hot, coldWorkers: cold };
  }, [selectedTask, sortedSelectedWorkers, getEndpointLive]);

  const activeStageTarget = useMemo(() => {
    if (!selectedTask || channel.kind === 'overview') return null;
    if (channel.kind === 'worker') {
      const ref = selectedTask.workers.find((w) => w.engine === channel.engine && w.id === channel.id);
      return {
        engine: channel.engine,
        sessionId: channel.id,
        title: ref?.title || selectedTask.title,
        key: `${channel.engine}:${channel.id}`,
      };
    }
    if (!selectedTask.leadSessionId) return null;
    return {
      engine: selectedTask.leadEngine as CollabWorkerEngine,
      sessionId: selectedTask.leadSessionId,
      title: selectedTask.title,
      key: `${selectedTask.leadEngine}:${selectedTask.leadSessionId}`,
    };
  }, [selectedTask, channel]);

  const openNewLaunch = useCallback((
    mode: LaunchMode = 'loop',
    presetProjectId?: string,
    presetGroupId?: string | null,
    source: LoopSourceMode = 'new',
  ) => {
    setLaunchMode(mode);
    if (mode === 'loop') setLoopSource(source);
    if (presetProjectId !== undefined) {
      setNewProjectId(presetProjectId);
      setLoopAuditProjectId('__same__');
      writeStoredString(LAST_PROJ_KEY, presetProjectId);
    }
    setTargetGroupForNew(presetGroupId ?? null);
    setCreating(true);
    setCreateErr(null);
    setMobileSidebarOpen(false);
    window.setTimeout(() => chatInputRef.current?.focus(), 40);
  }, []);

  const handleLeadChange = (next: CollabLeadEngine) => {
    setNewLead(next);
    writeStoredString(LAST_LEAD_KEY, next);
  };

  const handleProjectChange = (nextId: string) => {
    setNewProjectId(nextId);
    writeStoredString(LAST_PROJ_KEY, nextId);
    setTargetGroupForNew(null);
  };

  const finalizeCreatedTask = useCallback((created: CollabTaskRecord, projId: string | null) => {
    setTasks((prev) => [created, ...prev]);
    if (projId) {
      setNodeExpanded(projId, true);
    }
    if (targetGroupForNew) {
      const grp = projectGroupById.get(targetGroupForNew);
      if (grp) moveTaskToProjectGroup(created.id, grp);
      setTargetGroupForNew(null);
    }
    skipOverviewAutoRef.current = created.id;
    setSelectedId(created.id);
    setArchived(false);
    setStatusFilter('all');
    setCreating(false);
    setChannel({ kind: 'lead' });
  }, [moveTaskToProjectGroup, projectGroupById, setNodeExpanded, targetGroupForNew]);

  const jumpToTaskParticipant = useCallback((task: CollabTaskRecord, engine: CollabLeadEngine, sessionId: string) => {
    if (task.leadEngine === engine && task.leadSessionId === sessionId) {
      setChannel({ kind: 'lead' });
    } else {
      setChannel({ kind: 'worker', engine, id: sessionId });
    }
  }, []);

  // Mode 1: Adversarial Audit Loop launch (fresh Dev + Audit sessions bound to chosen projects)
  const handleLoopLaunch = async () => {
    const goal = loopDevGoal.trim();
    if (!goal || creatingBusy) return;
    setCreatingBusy(true);
    setCreateErr(null);
    try {
      const devProj = resolveProject(newProjectId);
      const auditProj = loopAuditProjectId === '__same__' ? devProj : resolveProject(loopAuditProjectId);
      const title = loopTitle.trim() || goal.split('\n')[0]!.trim().slice(0, 48) || t('collab.untitled');
      const devRes = await dispatchWorkerSession({
        target: loopDevEngine,
        title: `${t('hub.roleBadge.dev')} · ${title}`,
        prompt: goal,
        cwd: devProj.cwd,
        workspaceRoot,
        projectId: devProj.projectId,
        isLead: true,
      });
      // Create auditor session cleanly in its chosen project without sending a prompt yet; backend loop forwards Round 1 dev output automatically
      const auditRes = await dispatchWorkerSession({
        target: loopAuditEngine,
        title: `${t('hub.roleBadge.auditor')} · ${title}`,
        prompt: '',
        cwd: auditProj.cwd,
        workspaceRoot,
        projectId: auditProj.projectId,
      });

      const created = await createServerCollabTask({
        title,
        goal,
        cwd: devProj.cwd,
        projectName: devProj.projectName,
        source: 'collab',
        leadEngine: loopDevEngine,
        leadSessionId: devRes.id,
        workers: [
          {
            id: auditRes.id,
            engine: auditRes.engine,
            title: auditRes.title,
            role: 'auditor',
            status: 'idle',
            order: 40,
          },
        ],
      });

      const withLoop = await configureServerCollabLoop(created.id, {
        devEngine: loopDevEngine,
        devSessionId: devRes.id,
        auditEngine: loopAuditEngine,
        auditSessionId: auditRes.id,
        maxRounds: loopMaxRounds,
        auditPrompt: loopAuditPrompt,
        fixPrompt: loopFixPrompt,
        startPhase: 'waiting_dev',
      });

      finalizeCreatedTask(withLoop, devProj.projectId);
      setLoopTitle('');
      setLoopDevGoal('');
      setWorkersOpen(false);
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  // Mode 2: Bind existing AGY & Codex sessions into an automatic adversarial loop
  const handleBindLoopLaunch = async () => {
    if (creatingBusy) return;
    if (!bindDevSessionId || !bindAuditSessionId) {
      setCreateErr(t('hub.loop.pickBothError'));
      return;
    }
    if (bindDevEngine === bindAuditEngine && bindDevSessionId === bindAuditSessionId) {
      setCreateErr(t('hub.loop.sameSessionError'));
      return;
    }
    setCreatingBusy(true);
    setCreateErr(null);
    try {
      const devMeta = (bindDevEngine === 'agy' ? existingPool.agy : existingPool.codex).find((s) => s.id === bindDevSessionId);
      const auditMeta = (bindAuditEngine === 'agy' ? existingPool.agy : existingPool.codex).find((s) => s.id === bindAuditSessionId);
      const proj = resolveProject(newProjectId);
      const inferredCwd = devMeta?.cwd || auditMeta?.cwd || proj.cwd;
      const inferredProj = projectForCwd(inferredCwd);
      const title = loopTitle.trim() || devMeta?.title || auditMeta?.title || t('collab.untitled');

      const created = await createServerCollabTask({
        title,
        goal: loopDevGoal.trim(),
        cwd: inferredCwd,
        projectName: inferredProj?.name || proj.projectName,
        source: 'collab',
        leadEngine: bindDevEngine,
        leadSessionId: bindDevSessionId,
        workers: [
          {
            id: bindAuditSessionId,
            engine: bindAuditEngine,
            title: auditMeta?.title || t('hub.loop.auditRole'),
            role: 'auditor',
            status: auditMeta?.running ? 'running' : 'idle',
            order: 40,
          },
        ],
      });

      const withLoop = await configureServerCollabLoop(created.id, {
        devEngine: bindDevEngine,
        devSessionId: bindDevSessionId,
        auditEngine: bindAuditEngine,
        auditSessionId: bindAuditSessionId,
        maxRounds: loopMaxRounds,
        auditPrompt: loopAuditPrompt,
        fixPrompt: loopFixPrompt,
        startPhase: bindStartPhase,
        attachExisting: true,
      });

      finalizeCreatedTask(withLoop, inferredProj?.id ?? proj.projectId);
      if (bindStartPhase === 'relay_dev_now' || bindStartPhase === 'waiting_audit') {
        setChannel({ kind: 'worker', engine: bindAuditEngine, id: bindAuditSessionId });
      }
      setLoopTitle('');
      setBindDevSessionId('');
      setBindAuditSessionId('');
      setWorkersOpen(false);
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  // Mode 3: Free multi-agent orchestration launch (AGY / Codex only)
  const handleCustomLaunch = async () => {
    const goal = customGoal.trim();
    if (!goal || creatingBusy) return;
    setCreatingBusy(true);
    setCreateErr(null);
    try {
      const proj = resolveProject(newProjectId);
      const title = customTitle.trim() || goal.split('\n')[0]!.trim().slice(0, 48) || t('collab.untitled');
      const leadRes = await dispatchWorkerSession({
        target: newLead,
        title,
        prompt: goal,
        cwd: proj.cwd,
        workspaceRoot,
        projectId: proj.projectId,
        isLead: true,
      });

      const workerResults = await Promise.all(
        customWorkers.map(async (draft) => {
          const wPrompt = draft.prompt.trim() || goal;
          const wTitle = draft.role.trim() ? `${draft.role.trim()} · ${title}` : title;
          const res = await dispatchWorkerSession({
            target: draft.target,
            title: wTitle,
            prompt: wPrompt,
            cwd: proj.cwd,
            workspaceRoot,
            projectId: proj.projectId,
          });
          return {
            id: res.id,
            engine: res.engine,
            title: res.title,
            role: draft.role.trim() || 'worker',
            runId: res.runId ?? null,
          };
        }),
      );

      const created = await createServerCollabTask({
        title,
        goal,
        cwd: proj.cwd,
        projectName: proj.projectName,
        source: 'collab',
        leadEngine: newLead,
        leadSessionId: leadRes.id,
        workers: workerResults,
      });

      finalizeCreatedTask(created, proj.projectId);
      setCustomTitle('');
      setCustomGoal('');
      setWorkersOpen(false);
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  const applyCustomTemplate = (tpl: 'agy-codex' | 'codex-agy') => {
    setLaunchMode('free');
    if (tpl === 'agy-codex') {
      handleLeadChange('agy');
      setCustomWorkers([{ uid: uid(), target: 'codex', role: t('hub.role.verify'), worktree: 'current', prompt: '' }]);
    } else {
      handleLeadChange('codex');
      setCustomWorkers([{ uid: uid(), target: 'agy', role: t('hub.role.explore'), worktree: 'current', prompt: '' }]);
    }
  };

  const handleDispatchWorker = async () => {
    if (!selectedTask || !workerPrompt.trim() || dispatching) return;
    setDispatching(true);
    setActionError(null);
    try {
      const prompt = workerPrompt.trim();
      const short = workerRole.trim()
        ? `${workerRole.trim()} · ${prompt.split('\n')[0]!.trim().slice(0, 32)}`
        : prompt.split('\n')[0]!.trim().slice(0, 44);
      const res = await dispatchWorkerSession({
        target: workerTarget,
        title: short,
        prompt,
        cwd: selectedTask.cwd,
        workspaceRoot,
      });
      const updated = await addServerCollabWorker(selectedTask.id, {
        engine: res.engine,
        id: res.id,
        title: res.title,
        role: workerRole.trim() || (res.engine === 'codex' ? t('hub.role.verify') : t('hub.role.explore')),
        runId: res.runId ?? null,
      });
      setTasks((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      setWorkerPrompt('');
      setWorkerRole('');
      setDispatchOpen(false);
      setChannel({ kind: 'worker', engine: res.engine, id: res.id });
      void pollSelectedEndpoints(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setDispatching(false);
    }
  };

  const handleRelayToLead = async (workerEngine: CollabWorkerEngine, workerId: string, workerTitle: string) => {
    if (!selectedTask || !selectedTask.leadSessionId) return;
    const key = `${workerEngine}:${workerId}`;
    setHandoffBusyKey(key);
    setActionError(null);
    try {
      let live = endpoints[key];
      if (!live || (!live.messages.length && !live.snippet)) {
        live = await fetchLiveEndpoint(workerEngine, workerId, workerTitle);
        setEndpoints((prev) => ({ ...prev, [key]: live! }));
      }
      const workerRef = selectedTask.workers.find((w) => w.engine === workerEngine && w.id === workerId);
      const lastMsg = live?.messages[live.messages.length - 1]?.text || live?.snippet || workerRef?.summary || '';
      if (!lastMsg.trim()) return;
      const clipped = lastMsg.length > 10000 ? lastMsg.slice(0, 10000) + '\n…' : lastMsg;
      const relayText = [
        `【协作回传 · 来自 ${engineLabel(workerEngine)}（${workerTitle}）】`,
        '以下是协作者刚刚完成的输出，请结合当前工作区真实文件继续推进或整合：',
        '',
        clipped,
      ].join('\n');
      await sendMessageToEndpoint(selectedTask.leadEngine, selectedTask.leadSessionId, relayText);
      setChannel({ kind: 'lead' });
      void pollSelectedEndpoints(selectedTask);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setHandoffBusyKey(null);
    }
  };

  const handleAgyChange = useCallback((snap: AgySnapshot) => {
    setEndpoints((prev) => {
      const key = `agy:${snap.sessionId}`;
      const existing = prev[key];
      const nextRunning = Boolean(snap.busy);
      const nextApproval = (snap.permissions?.length ?? 0) > 0;
      const nextTitle = snap.web?.title || snap.title || existing?.title || '';
      if (existing && existing.running === nextRunning && existing.needsApproval === nextApproval && existing.title === nextTitle) {
        return prev;
      }
      return {
        ...prev,
        [key]: {
          key,
          engine: 'agy',
          id: snap.sessionId,
          title: nextTitle,
          running: nextRunning,
          needsApproval: nextApproval,
          snippet: existing?.snippet ?? '',
          updatedAt: Date.now(),
          href: `/agy/s/${encodeURIComponent(snap.sessionId)}`,
          messages: existing?.messages ?? [],
        },
      };
    });
  }, []);

  const activeStageTargetRef = useRef(activeStageTarget);
  activeStageTargetRef.current = activeStageTarget;
  const channelKindRef = useRef(channel.kind);
  channelKindRef.current = channel.kind;

  const handleCodexStatusHint = useCallback((running: boolean, title: string) => {
    const target = activeStageTargetRef.current;
    if (!target || target.engine !== 'codex') return;
    const key = target.key;
    setEndpoints((prev) => {
      const existing = prev[key];
      if (existing && existing.running === running && existing.title === title) return prev;
      return {
        ...prev,
        [key]: {
          key,
          engine: 'codex',
          id: target.sessionId,
          title,
          running,
          needsApproval: existing?.needsApproval ?? false,
          snippet: existing?.snippet ?? '',
          updatedAt: Date.now(),
          href: `/s/${encodeURIComponent(target.sessionId)}`,
          messages: existing?.messages ?? [],
        },
      };
    });
  }, []);

  const handleStageReplaced = useCallback(async (newId: string, engine: CollabLeadEngine, newTitle?: string) => {
    const task = selectedTaskRef.current;
    if (!task) return;
    if (channelKindRef.current === 'lead') {
      const updated = await patchServerCollabTask(task.id, { leadSessionId: newId });
      setTasks((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    } else {
      const updated = await addServerCollabWorker(task.id, {
        engine,
        id: newId,
        title: newTitle || task.title,
      });
      setTasks((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      setChannel({ kind: 'worker', engine, id: newId });
    }
  }, []);

  const handleAgyReplaced = useCallback((_oldId: string, next: AgySnapshot) => {
    void handleStageReplaced(next.sessionId, 'agy', next.web?.title || next.title);
  }, [handleStageReplaced]);

  const handleAgyForked = useCallback((next: AgySnapshot) => {
    void handleStageReplaced(next.sessionId, 'agy', next.web?.title || next.title);
  }, [handleStageReplaced]);

  const handleCodexReplaced = useCallback((next: SessionInfo) => {
    void handleStageReplaced(next.id, 'codex', next.title);
  }, [handleStageReplaced]);

  const handleStageDeleted = useCallback(() => {
    if (channelKindRef.current === 'worker') setChannel({ kind: 'lead' });
  }, []);

  const handleGatewayError = useCallback((cause: unknown) => {
    setActionError(cause instanceof Error ? cause.message : String(cause));
  }, []);

  const handleRefreshSelected = useCallback(() => {
    if (selectedTaskRef.current) void pollSelectedEndpoints(selectedTaskRef.current);
  }, [pollSelectedEndpoints]);

  const activeProject = useMemo(
    () => (selectedTask?.cwd ? projectForCwd(selectedTask.cwd) : undefined),
    [selectedTask?.cwd, projectForCwd],
  );

  // ---- Renderers for Unified Project Tree Sidebar (matching AGY / Codex / DSH) ----
  function renderTaskRow(item: CollabTaskRecord, groupKey: string, siblingIds: string[]): ReactNode {
    const metrics = taskLiveMetrics(item);
    const running = metrics.running > 0;
    const pinned = pinnedSet.has(item.id);
    const attention = localAttention.labels[item.id];
    const selected = !creating && selectedId === item.id;
    const menuOpen = taskMenu?.task.id === item.id;
    const dropPos = dropTarget?.kind === 'task' && dropTarget.id === item.id ? dropTarget.position : undefined;
    const tooltipLines = [item.title];
    if (item.versionTag || item.runLabel) tooltipLines.push([item.versionTag, item.runLabel].filter(Boolean).join(' · '));
    if (item.headline) tooltipLines.push(item.headline);
    if (item.cwd) tooltipLines.push(item.cwd);
    return (
      <div
        key={item.id}
        className="agy-session-row"
        data-running={running ? 'true' : 'false'}
        data-menu-open={menuOpen ? 'true' : 'false'}
        data-drop={dropPos}
        draggable
        onDragStart={(event) => {
          if (!canStartRowDrag(event)) { event.preventDefault(); return; }
          dragItem.current = { kind: 'task', id: item.id, groupKey };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', item.id);
        }}
        onDragOver={(event) => {
          const cur = dragItem.current;
          if (!cur || cur.kind !== 'task' || cur.id === item.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const rect = event.currentTarget.getBoundingClientRect();
          const position: 'before' | 'after' = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
          setDropTarget((prev) => prev?.kind === 'task' && prev.id === item.id && prev.position === position
            ? prev : { kind: 'task', id: item.id, position });
        }}
        onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget((prev) => prev?.kind === 'task' && prev.id === item.id ? null : prev);
        }}
        onDrop={(event) => {
          const cur = dragItem.current;
          if (!cur || cur.kind !== 'task' || cur.id === item.id) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const after = event.clientY >= rect.top + rect.height / 2;
          if (cur.groupKey === groupKey) {
            reorderConversation(groupKey, siblingIds, cur.id, item.id, after);
          } else if (groupKey.startsWith('collab-pgroup-')) {
            const gid = groupKey.slice('collab-pgroup-'.length);
            const targetGrp = projectGroupById.get(gid);
            if (targetGrp) moveTaskToProjectGroup(cur.id, targetGrp, { targetId: item.id, after, siblingIds });
          } else if (registeredProjects.has(groupKey)) {
            assignTaskToProject(cur.id, groupKey, { targetId: item.id, after, siblingIds });
          } else {
            assignTaskToProject(cur.id, null);
          }
          clearDrag();
        }}
        onDragEnd={clearDrag}
        onContextMenu={(event) => {
          event.preventDefault();
          setProjectMenu(null);
          setGroupMenu(null);
          setTaskMenu({ task: item, x: event.clientX, y: event.clientY });
        }}
      >
        <button
          type="button"
          className="session-item conversation-link agy-conv-link"
          aria-current={selected ? 'true' : undefined}
          title={tooltipLines.join('\n')}
          onClick={() => {
            setSelectedId(item.id);
            setCreating(false);
            setMobileSidebarOpen(false);
          }}
        >
          <span className="agy-conv-icon" aria-hidden="true">
            {running ? <span className="spinner" />
              : pinned ? <Icon name="bookmark" size={13} />
                : <Icon name="layers" size={13} />}
          </span>
          <span className="agy-conv-text">
            <span className="agy-conv-title">{item.title || t('collab.untitled')}</span>
            <span className="hub-conv-sub">
              {item.versionTag ? <span className="hub-ver-badge">{item.versionTag}</span> : null}
              {item.runLabel ? <span className="hub-run-badge">{item.runLabel}</span> : null}
              {!item.versionTag && !item.runLabel ? (
                <span className={`hub-eng-pill hub-eng-${item.leadEngine}`}>{engineLabel(item.leadEngine)}</span>
              ) : null}
              {item.loop?.enabled ? (
                <span className="hub-loop-side-pill">{t('hub.loop.roundBadge', { round: item.loop.round, max: item.loop.maxRounds })}</span>
              ) : null}
              {metrics.running > 0 ? (
                <span className="hub-live-count">{t('hub.sidebar.runningFraction', { running: metrics.running, total: metrics.total })}</span>
              ) : metrics.failed > 0 ? (
                <span className="hub-fail-count">{t('hub.sidebar.failedCount', { count: metrics.failed })}</span>
              ) : metrics.workerCount > 0 && metrics.done === metrics.workerCount ? (
                <span className="hub-done-count">{t('hub.sidebar.doneFraction', { done: metrics.done, total: metrics.workerCount })}</span>
              ) : metrics.workerCount > 0 ? (
                <span className="hub-src-tag">+{metrics.workerCount}</span>
              ) : null}
              {attention ? (
                <span className="agy-attention-badge" title={[attention.emoji, attention.text].filter(Boolean).join(' ')}>
                  <span>{attention.emoji}</span>{attention.text ? <small>{attention.text}</small> : null}
                </span>
              ) : null}
            </span>
            {item.headline ? <span className="hub-conv-headline">{item.headline}</span> : null}
          </span>
          <span className="agy-conv-time">{fmtRelative(lang, t, item.updatedAt)}</span>
        </button>
        <button
          type="button"
          className="btn ghost icon small agy-row-more"
          aria-label={t('session.actions')}
          title={t('session.actions')}
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setProjectMenu(null);
            setGroupMenu(null);
            setTaskMenu({ task: item, x: rect.right, y: rect.bottom });
          }}
        >
          <Icon name="more" size={14} />
        </button>
      </div>
    );
  }

  function renderProjectGroup(grp: CollabProjectGroup, project: ConsoleProject, level: 1 | 2): ReactNode {
    const nodeKey = projectGroupNodeId(grp.id);
    const groupTasks = sortGroupTasks(
      nodeKey,
      grp.sessionIds.map((sid) => matchesById.get(sid)).filter((item): item is CollabTaskRecord => Boolean(item)),
    );
    const childGroups = level === 1 ? (subgroupsByParent.get(grp.id) ?? []) : [];
    const childTasks = childGroups.flatMap((c) =>
      c.sessionIds.map((sid) => matchesById.get(sid)).filter((item): item is CollabTaskRecord => Boolean(item)),
    );
    const totalCount = groupTasks.length + childTasks.length;
    const runningCount = groupTasks.reduce((acc, s) => acc + (s.running ? 1 : 0), 0)
      + childTasks.reduce((acc, s) => acc + (isTaskRunning(s) ? 1 : 0), 0);
    const nameMatchesTerm = Boolean(term && !archived && statusFilter === 'all' && (
      grp.name.toLocaleLowerCase().includes(term) || childGroups.some((c) => c.name.toLocaleLowerCase().includes(term))
    ));
    if ((statusFilter !== 'all' || archived || Boolean(term)) && totalCount === 0 && !nameMatchesTerm) return null;

    const expanded = expansion[nodeKey] !== false;
    const siblingIds = groupTasks.map((s) => s.id);
    const colorHex = (grp.color && GROUP_COLOR_HEX[grp.color]) || '#94a3b8';
    const menuOpen = groupMenu?.group.id === grp.id;
    const dropInside = dropTarget?.kind === 'group' && dropTarget.id === grp.id ? 'inside' : undefined;
    const canAcceptDraggedGroup = (cur: CollabDragItem | null) => {
      if (!cur || cur.kind !== 'group' || level !== 1 || cur.id === grp.id) return false;
      return (subgroupsByParent.get(cur.id) ?? []).length === 0;
    };

    return (
      <div
        className={`agy-group-block${level === 2 ? ' agy-subgroup-block' : ''}`}
        key={grp.id}
        data-group-level={level}
        data-menu-open={menuOpen ? 'true' : 'false'}
        style={{ '--agy-group-color': colorHex } as CSSProperties}
      >
        <div
          className="agy-group-row"
          draggable
          data-drop={dropInside}
          onDragStart={(event) => {
            if (!canStartRowDrag(event)) { event.preventDefault(); return; }
            dragItem.current = { kind: 'group', id: grp.id, projectId: project.id };
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', grp.id);
          }}
          onDragOver={(event) => {
            const cur = dragItem.current;
            if (!cur) return;
            if (cur.kind !== 'task' && !canAcceptDraggedGroup(cur)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDropTarget((prev) => prev?.kind === 'group' && prev.id === grp.id ? prev : { kind: 'group', id: grp.id, position: 'inside' });
          }}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDropTarget((prev) => prev?.kind === 'group' && prev.id === grp.id ? null : prev);
          }}
          onDrop={(event) => {
            const cur = dragItem.current;
            if (!cur) return;
            event.preventDefault();
            if (cur.kind === 'task') moveTaskToProjectGroup(cur.id, grp);
            else if (canAcceptDraggedGroup(cur)) reparentProjectGroup(cur.id, project.id, grp.id);
            clearDrag();
          }}
          onDragEnd={clearDrag}
          onContextMenu={(event) => {
            event.preventDefault();
            setTaskMenu(null);
            setProjectMenu(null);
            setGroupMenu({ group: grp, project, x: event.clientX, y: event.clientY });
          }}
        >
          <button
            type="button"
            className="btn ghost agy-group-toggle project-folder-toggle"
            aria-expanded={expanded}
            title={`${project.name} / ${grp.name}`}
            onClick={() => setNodeExpanded(nodeKey, !expanded)}
          >
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={11} />
            <span className="agy-group-dot" style={{ background: colorHex }} aria-hidden="true" />
            <Icon name="layers" size={12} />
            <span className="agy-group-title">{grp.name}</span>
            <span className="agy-folder-counts">
              {runningCount > 0 ? <span className="agy-folder-running"><span className="agy-live-dot" />{runningCount}</span> : null}
              <span className="agy-folder-total">{totalCount}</span>
            </span>
          </button>
          {!archived ? (
            <button
              type="button"
              className="btn ghost icon small agy-folder-icon-btn"
              aria-label={t('agy.group.newSession')}
              title={t('agy.group.newSession')}
              onClick={() => {
                setNodeExpanded(project.id, true);
                setNodeExpanded(nodeKey, true);
                openNewLaunch('loop', project.id, grp.id);
              }}
            >
              <Icon name="plus" size={13} />
            </button>
          ) : null}
          <button
            type="button"
            className="btn ghost icon small agy-folder-icon-btn"
            aria-label={t('agy.group.rename')}
            title={t('agy.group.rename')}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              setTaskMenu(null);
              setProjectMenu(null);
              setGroupMenu({ group: grp, project, x: rect.right, y: rect.bottom });
            }}
          >
            <Icon name="more" size={13} />
          </button>
        </div>
        <div className="agy-group-sessions" hidden={!expanded}>
          {childGroups.map((child) => renderProjectGroup(child, project, 2))}
          {groupTasks.map((item) => renderTaskRow(item, nodeKey, siblingIds))}
          {!groupTasks.length && !childGroups.length && !archived && statusFilter === 'all'
            ? <p className="muted agy-group-empty">{t('agy.group.empty')}</p> : null}
        </div>
      </div>
    );
  }

  function renderProjectTree(project: ConsoleProject, siblings: ConsoleProject[], depth: number): ReactNode {
    const children = childrenByParent.get(project.id) ?? [];
    const pGroups = topGroupsByProject.get(project.id) ?? [];
    const directTasks = sortGroupTasks(
      project.id,
      (grouped.get(project.id) ?? []).filter((item) => projectGroupByTask.get(item.id)?.projectId !== project.id),
    );
    const stats = activityByProject.get(project.id);
    const hasFilter = archived || statusFilter !== 'all' || Boolean(term);
    if (hasFilter) {
      const nameMatch = Boolean(term && (project.name.toLocaleLowerCase().includes(term) || project.path.toLocaleLowerCase().includes(term)));
      const hasAny = (stats?.total ?? 0) > 0;
      if (!hasAny && !nameMatch) return null;
    }

    const expanded = expansion[project.id] !== false;
    const controls = 'collab-proj-' + project.id;
    const siblingIds = directTasks.map((s) => s.id);
    const menuOpen = projectMenu?.project.id === project.id;
    const dropPos = dropTarget?.kind === 'project' && dropTarget.id === project.id ? dropTarget.position : undefined;

    return (
      <section
        className="agy-session-group"
        key={project.id}
        data-tree-level={depth + 1}
        data-menu-open={menuOpen ? 'true' : 'false'}
        style={{ '--agy-depth': depth } as CSSProperties}
      >
        <div
          className="agy-project-row"
          draggable
          data-drop={dropPos}
          onDragStart={(event) => {
            if (!canStartRowDrag(event)) { event.preventDefault(); return; }
            dragItem.current = { kind: 'project', id: project.id };
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', project.id);
          }}
          onDragOver={(event) => {
            const cur = dragItem.current;
            if (!cur) return;
            if (cur.kind === 'project' && (cur.id === project.id || isProjectAncestor(cur.id, project.id))) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            const position = cur.kind === 'project' ? computeProjectDropPos(event) : 'inside';
            setDropTarget((prev) => prev?.kind === 'project' && prev.id === project.id && prev.position === position
              ? prev : { kind: 'project', id: project.id, position });
          }}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDropTarget((prev) => prev?.kind === 'project' && prev.id === project.id ? null : prev);
          }}
          onDrop={(event) => {
            const cur = dragItem.current;
            if (!cur) return;
            event.preventDefault();
            const position = computeProjectDropPos(event);
            if (cur.kind === 'task') assignTaskToProject(cur.id, project.id);
            else if (cur.kind === 'group') reparentProjectGroup(cur.id, project.id, null);
            else if (cur.kind === 'project' && cur.id !== project.id && !isProjectAncestor(cur.id, project.id)) {
              if (position === 'inside') setProjectParent(cur.id, project.id);
              else {
                setProjectParent(cur.id, project.parentId);
                reorderProjects(siblings, cur.id, project.id, position === 'after');
              }
            }
            clearDrag();
          }}
          onDragEnd={clearDrag}
          onContextMenu={(event) => {
            event.preventDefault();
            setTaskMenu(null);
            setGroupMenu(null);
            setProjectMenu({ project, x: event.clientX, y: event.clientY });
          }}
        >
          <button
            type="button"
            className="btn ghost agy-project-toggle project-folder-toggle"
            aria-expanded={expanded}
            aria-controls={controls}
            title={project.path}
            onClick={() => setNodeExpanded(project.id, !expanded)}
          >
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
            <Icon name="folder" size={14} />
            <span className="agy-folder-title">{project.name}</span>
            {stats && stats.total > 0 ? (
              <span className="agy-folder-counts">
                {stats.running > 0 ? <span className="agy-folder-running"><span className="agy-live-dot" />{stats.running}</span> : null}
                <span className="agy-folder-total">{stats.total}</span>
              </span>
            ) : null}
          </button>
          {!archived ? (
            <button
              type="button"
              className="btn ghost icon small agy-folder-icon-btn"
              aria-label={t('hub.newInProject')}
              title={t('hub.newInProject')}
              onClick={() => {
                setNodeExpanded(project.id, true);
                openNewLaunch('loop', project.id, null);
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className="btn ghost icon small agy-folder-icon-btn"
            aria-label={t('projects.manage')}
            title={t('projects.manage')}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setTaskMenu(null);
              setGroupMenu(null);
              setProjectMenu({ project, x: rect.right, y: rect.bottom });
            }}
          >
            <Icon name="more" size={14} />
          </button>
        </div>
        <div id={controls} className="agy-project-sessions" hidden={!expanded}>
          {pGroups.map((grp) => renderProjectGroup(grp, project, 1))}
          {directTasks.map((item) => renderTaskRow(item, project.id, siblingIds))}
          {children.map((child) => renderProjectTree(child, children, depth + 1))}
          {!pGroups.length && !directTasks.length && !children.length
            ? <p className="muted agy-project-empty">{t('projects.empty')}</p> : null}
        </div>
      </section>
    );
  }

  if (adminLocked) {
    return (
      <div className="hub-center">
        <div className="hub-empty-card">
          <Icon name="lock" size={24} />
          <h3>{t('hub.adminTitle')}</h3>
          <p className="muted">{t('hub.adminDesc')}</p>
          <button type="button" className="btn primary" onClick={() => navigate('/admin')}>
            {t('agy.unlockAdmin')}
          </button>
        </div>
      </div>
    );
  }

  const runningWorkerCount = selectedTask ? taskLiveMetrics(selectedTask).running : 0;

  return (
    <main
      className={`console agy-console hub-console${sidebar ? '' : ' sidebar-collapsed'}`}
      data-workers-open={workersOpen}
      style={{ '--session-sidebar-width': `${panel.width}px` } as CSSProperties}
    >
      {mobileSidebarOpen ? <div className="scrim" onClick={() => setMobileSidebarOpen(false)} /> : null}
      {workersOpen ? (
        <div
          className="hub-workers-scrim"
          aria-hidden="true"
          onClick={() => { if (window.innerWidth < 1100) setWorkersOpen(false); }}
        />
      ) : null}

      {/* Column 1: Exact Unified Project Directory Sidebar (shared with Codex, AGY, DSH) */}
      <aside id="collab-sidebar" className={`sidebar${mobileSidebarOpen ? ' open' : ''}`} aria-label={t('hub.sidebarAria')}>
        <div className="sidebar-head">
          <div className="agy-sidebar-top">
            <div className="seg agy-session-filter" role="group" aria-label={t('sessions.title')}>
              <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>{t('sessions.active')}</button>
              <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>{t('hub.status.done')}</button>
            </div>
            <SidebarNewMenu
              onProject={() => setDialog({ kind: 'project' })}
              onSession={() => openNewLaunch('loop')}
            />
            <button
              type="button"
              className="btn ghost icon small"
              title={t('hub.mode.bind')}
              aria-label={t('hub.mode.bind')}
              onClick={() => openNewLaunch('loop', undefined, null, 'bind')}
            >
              <Icon name="sliders" size={14} />
            </button>
            <button
              type="button"
              className="btn ghost icon small"
              title={t('projects.collapseAll')}
              aria-label={t('projects.collapseAll')}
              onClick={collapseAllGroups}
            >
              <Icon name="compress" size={14} />
            </button>
            <button
              type="button"
              className="btn ghost icon small"
              title={t('common.refresh')}
              aria-label={t('common.refresh')}
              onClick={() => { void readProjects(); void loadTasks(false); }}
            >
              <Icon name="refresh" size={14} />
            </button>
            <button
              type="button"
              className="btn ghost icon small"
              title={t('sessions.hideSidebar')}
              aria-label={t('sessions.hideSidebar')}
              onClick={toggleSidebar}
            >
              <Icon name="panelLeft" size={14} />
            </button>
          </div>
          <div className="search">
            <Icon name="search" size={15} />
            <input
              type="search"
              value={query}
              aria-label={t('hub.searchPlaceholder')}
              placeholder={t('hub.searchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <SidebarFilters
            filters={['all', 'running', 'pinned', 'attention']}
            counts={statusCounts}
            value={statusFilter}
            onChange={setStatusFilter}
          />
        </div>

        <div className="session-list">
          {loading && tasks.length === 0 && rootProjects.length === 0 ? <Spinner label={t('common.loading')} /> : null}
          {!loading && !matches.length && !rootProjects.length ? (
            <p className="empty">{t(term ? 'sessions.emptySearch' : 'hub.emptySidebar')}</p>
          ) : null}
          {matches.length > 0 ? (
            <section className="agy-session-group hub-quick-tasks-sec">
              <h3 className="hub-quick-tasks-head">
                <span>{t('hub.sidebar.allTasks', { count: matches.length })}</span>
              </h3>
              {matches.map((item) => renderTaskRow(item, '__quick__', matches.map((m) => m.id)))}
            </section>
          ) : null}
          {rootProjects.map((project) => renderProjectTree(project, rootProjects, 0))}
          {standaloneGroups.map(({ key, list }) => {
            const nodeId = 'collab-standalone-' + key;
            const expanded = expansion[nodeId] !== false;
            const ordered = sortGroupTasks(key, list);
            const siblingIds = ordered.map((s) => s.id);
            const label = key === workspaceRoot || key === 'other' ? t('collab.workspaceRoot') : key;
            return (
              <section className="agy-session-group" key={key}>
                <h3
                  data-drop={dropTarget?.kind === 'standalone' && dropTarget.id === key ? 'inside' : undefined}
                  onDragOver={(event) => {
                    if (dragItem.current?.kind !== 'task') return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    setDropTarget((prev) => prev?.kind === 'standalone' && prev.id === key ? prev : { kind: 'standalone', id: key, position: 'inside' });
                  }}
                  onDragLeave={(event) => {
                    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                    setDropTarget((prev) => prev?.kind === 'standalone' && prev.id === key ? null : prev);
                  }}
                  onDrop={(event) => {
                    const cur = dragItem.current;
                    if (!cur || cur.kind !== 'task') return;
                    event.preventDefault();
                    assignTaskToProject(cur.id, null);
                    clearDrag();
                  }}
                >
                  <button
                    type="button"
                    className="dsh-folder-toggle"
                    aria-expanded={expanded}
                    title={key}
                    onClick={() => setNodeExpanded(nodeId, !expanded)}
                  >
                    <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
                    <Icon name="folder" size={15} />
                    <span>{label}</span>
                  </button>
                </h3>
                {expanded && ordered.map((item) => renderTaskRow(item, key, siblingIds))}
              </section>
            );
          })}
        </div>

        <PanelResizer
          edge="right"
          controls="collab-sidebar"
          label={t('layout.resizeSessions')}
          width={panel.width}
          min={panel.min}
          max={panel.max}
          onChange={panel.setWidth}
          onReset={panel.reset}
        />
      </aside>

      {/* Main Stage: Dual-Mode Launch Screen OR Full Native AGY/Codex Session + Collaborators Rail */}
      <div className="conversation-stage hub-main-stage">
        {creating || !selectedTask ? (
          <main className="hub-launch-stage">
            <header className="hub-launch-topbar">
              <button
                type="button"
                className="btn ghost icon small"
                title={t('sessions.showSidebar')}
                aria-label={t('sessions.showSidebar')}
                onClick={toggleSidebar}
              >
                <Icon name="panelLeft" />
              </button>
              <div className="hub-mode-switch" role="tablist" aria-label={t('hub.launchModeAria')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={launchMode === 'loop'}
                  className={`hub-mode-tab ${launchMode === 'loop' ? 'is-active' : ''}`}
                  onClick={() => {
                    setLaunchMode('loop');
                    setCreateErr(null);
                  }}
                >
                  <Icon name="refresh" size={14} />
                  <span>{t('hub.mode.loop')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={launchMode === 'free'}
                  className={`hub-mode-tab ${launchMode === 'free' ? 'is-active' : ''}`}
                  onClick={() => {
                    setLaunchMode('free');
                    setCreateErr(null);
                    if (loopDevGoal.trim() && !customGoal.trim()) setCustomGoal(loopDevGoal);
                  }}
                >
                  <Icon name="sliders" size={14} />
                  <span>{t('hub.mode.free')}</span>
                </button>
              </div>
              {selectedTask ? (
                <button type="button" className="btn ghost small" onClick={() => setCreating(false)}>
                  {t('common.cancel')}
                </button>
              ) : <span style={{ width: 28 }} />}
            </header>

            {launchMode === 'loop' ? (
              <div className="hub-custom-scroll">
                <div className="hub-create-card">
                  <div className="hub-create-head">
                    <div>
                      <h2>{loopSource === 'bind' ? t('hub.loop.bindTitle') : t('hub.loop.title')}</h2>
                      <p className="muted">{loopSource === 'bind' ? t('hub.loop.bindSubtitle') : t('hub.loop.subtitle')}</p>
                    </div>
                  </div>

                  <div className="hub-source-switch" role="tablist" aria-label={t('hub.loop.sourceAria')}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={loopSource === 'new'}
                      className={`hub-source-btn ${loopSource === 'new' ? 'is-active' : ''}`}
                      onClick={() => { setLoopSource('new'); setCreateErr(null); }}
                    >
                      <Icon name="plus" size={13} />
                      <span>{t('hub.loop.sourceNew')}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={loopSource === 'bind'}
                      className={`hub-source-btn ${loopSource === 'bind' ? 'is-active' : ''}`}
                      onClick={() => { setLoopSource('bind'); setCreateErr(null); }}
                    >
                      <Icon name="layers" size={13} />
                      <span>{t('hub.mode.bind')}</span>
                    </button>
                  </div>

                  <div className="hub-form-grid hub-form-grid-2">
                    <label className="hub-field">
                      <span>{t('hub.create.taskTitle')}</span>
                      <input
                        type="text"
                        value={loopTitle}
                        placeholder={t('hub.create.titlePlaceholder')}
                        onChange={(e) => setLoopTitle(e.target.value)}
                      />
                    </label>
                    <div className="hub-field">
                      <span>{t('hub.loop.maxRounds')}</span>
                      <MaxRoundsInput value={loopMaxRounds} onChange={setLoopMaxRounds} />
                    </div>
                  </div>

                  {loopSource === 'new' ? (() => {
                    const resolvedDevProj = resolveProject(newProjectId);
                    const resolvedAuditProj = loopAuditProjectId === '__same__' ? resolvedDevProj : resolveProject(loopAuditProjectId);
                    const devRelPath = workspaceRoot ? (relativeWorkspacePath(workspaceRoot, resolvedDevProj.cwd) || '.') : resolvedDevProj.cwd;
                    const auditRelPath = workspaceRoot ? (relativeWorkspacePath(workspaceRoot, resolvedAuditProj.cwd) || '.') : resolvedAuditProj.cwd;
                    return (
                      <>
                        <div className="hub-loop-pair-grid">
                          <div className="hub-loop-side-card">
                            <div className="hub-loop-side-head">
                              <strong>{t('hub.loop.devRole')}</strong>
                              <div className="hub-seg">
                                <button
                                  type="button"
                                  className={`hub-seg-btn ${loopDevEngine === 'agy' ? 'is-active' : ''}`}
                                  onClick={() => setLoopDevEngine('agy')}
                                >
                                  {t('nav.agy')}
                                </button>
                                <button
                                  type="button"
                                  className={`hub-seg-btn ${loopDevEngine === 'codex' ? 'is-active' : ''}`}
                                  onClick={() => setLoopDevEngine('codex')}
                                >
                                  {t('nav.console')}
                                </button>
                              </div>
                            </div>
                            <label className="hub-field">
                              <span>{t('hub.loop.projectPresetLabel')}</span>
                              <select value={newProjectId} onChange={(e) => handleProjectChange(e.target.value)}>
                                <option value="">{t('collab.workspaceRoot')}</option>
                                {projectSelectOptions.map((p) => (
                                  <option key={p.id} value={p.id}>{p.label}</option>
                                ))}
                              </select>
                            </label>
                            <p className="hub-loop-proj-hint" title={resolvedDevProj.cwd}>
                              {t('hub.loop.projectPresetHint', { path: devRelPath })}
                            </p>
                          </div>

                          <div className="hub-loop-side-card">
                            <div className="hub-loop-side-head">
                              <strong>{t('hub.loop.auditRole')}</strong>
                              <div className="hub-seg">
                                <button
                                  type="button"
                                  className={`hub-seg-btn ${loopAuditEngine === 'codex' ? 'is-active' : ''}`}
                                  onClick={() => setLoopAuditEngine('codex')}
                                >
                                  {t('nav.console')}
                                </button>
                                <button
                                  type="button"
                                  className={`hub-seg-btn ${loopAuditEngine === 'agy' ? 'is-active' : ''}`}
                                  onClick={() => setLoopAuditEngine('agy')}
                                >
                                  {t('nav.agy')}
                                </button>
                              </div>
                            </div>
                            <label className="hub-field">
                              <span>{t('hub.loop.projectPresetLabel')}</span>
                              <select value={loopAuditProjectId} onChange={(e) => setLoopAuditProjectId(e.target.value)}>
                                <option value="__same__">{t('hub.loop.sameAsDevProject')}</option>
                                <option value="">{t('collab.workspaceRoot')}</option>
                                {projectSelectOptions.map((p) => (
                                  <option key={p.id} value={p.id}>{p.label}</option>
                                ))}
                              </select>
                            </label>
                            <p className="hub-loop-proj-hint" title={resolvedAuditProj.cwd}>
                              {t('hub.loop.projectPresetHint', { path: auditRelPath })}
                            </p>
                          </div>
                        </div>

                        <label className="hub-field">
                          <span>{t('hub.loop.devGoalLabel')}</span>
                          <textarea
                            ref={chatInputRef}
                            className="hub-goal-input"
                            rows={4}
                            value={loopDevGoal}
                            placeholder={t('hub.loop.devGoalPlaceholder')}
                            onChange={(e) => setLoopDevGoal(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleLoopLaunch();
                              }
                            }}
                          />
                        </label>
                      </>
                    );
                  })() : (
                    <>
                      {loadingExistingPool && existingPool.agy.length === 0 && existingPool.codex.length === 0 ? (
                        <Spinner label={t('common.loading')} />
                      ) : (
                        <div className="hub-loop-pair-grid">
                          <SessionSidePicker
                            roleLabel={t('hub.loop.devRole')}
                            engine={bindDevEngine}
                            onEngineChange={setBindDevEngine}
                            sessionId={bindDevSessionId}
                            onSessionChange={setBindDevSessionId}
                            pool={existingPool}
                            selectLabel={t('hub.loop.selectDevSession')}
                            emptyLabel={t('hub.loop.noSessions')}
                            filterPlaceholder={t('hub.loop.filterSessions')}
                            engineOrder={['agy', 'codex']}
                            onRefresh={reloadExistingPool}
                            refreshing={loadingExistingPool}
                          />
                          <SessionSidePicker
                            roleLabel={t('hub.loop.auditRole')}
                            engine={bindAuditEngine}
                            onEngineChange={setBindAuditEngine}
                            sessionId={bindAuditSessionId}
                            onSessionChange={setBindAuditSessionId}
                            pool={existingPool}
                            selectLabel={t('hub.loop.selectAuditSession')}
                            emptyLabel={t('hub.loop.noSessions')}
                            filterPlaceholder={t('hub.loop.filterSessions')}
                            engineOrder={['codex', 'agy']}
                            onRefresh={reloadExistingPool}
                            refreshing={loadingExistingPool}
                          />
                        </div>
                      )}

                      <label className="hub-field">
                        <span>{t('hub.loop.startPhase')}</span>
                        <select value={bindStartPhase} onChange={(e) => setBindStartPhase(e.target.value as typeof bindStartPhase)}>
                          <option value="waiting_dev">{t('hub.loop.phaseWaitDev')}</option>
                          <option value="relay_dev_now">{t('hub.loop.phaseRelayDevNow')}</option>
                          <option value="waiting_audit">{t('hub.loop.phaseWaitAudit')}</option>
                          <option value="relay_audit_now">{t('hub.loop.phaseRelayAuditNow')}</option>
                          <option value="paused">{t('hub.loop.phasePaused')}</option>
                        </select>
                      </label>

                      <label className="hub-field">
                        <span>{t('hub.loop.devGoalLabel')}</span>
                        <textarea
                          className="hub-goal-input"
                          rows={3}
                          value={loopDevGoal}
                          placeholder={t('hub.loop.editGoalPlaceholder')}
                          onChange={(e) => setLoopDevGoal(e.target.value)}
                        />
                      </label>
                    </>
                  )}

                  <details
                    className="hub-loop-adv"
                    open={loopShowAdvanced}
                    onToggle={(e) => setLoopShowAdvanced(e.currentTarget.open)}
                  >
                    <summary>{t('hub.loop.advancedPrompts')}</summary>
                    <div className="hub-loop-adv-body">
                      <label className="hub-field">
                        <span>{t('hub.loop.auditPromptLabel')}</span>
                        <textarea rows={4} value={loopAuditPrompt} onChange={(e) => setLoopAuditPrompt(e.target.value)} />
                      </label>
                      <label className="hub-field">
                        <span>{t('hub.loop.fixPromptLabel')}</span>
                        <textarea rows={3} value={loopFixPrompt} onChange={(e) => setLoopFixPrompt(e.target.value)} />
                      </label>
                    </div>
                  </details>

                  {createErr ? <p className="hub-error">{createErr}</p> : null}

                  <div className="hub-create-foot">
                    {loopSource === 'new' ? (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={!loopDevGoal.trim() || creatingBusy}
                        onClick={() => void handleLoopLaunch()}
                      >
                        <Icon name="play" size={14} />
                        <span>{creatingBusy ? t('collab.orca.dispatching') : t('hub.loop.launchBtn')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={!bindDevSessionId || !bindAuditSessionId || creatingBusy}
                        onClick={() => void handleBindLoopLaunch()}
                      >
                        <Icon name="play" size={14} />
                        <span>{creatingBusy ? t('collab.orca.dispatching') : t('hub.loop.bindBtn')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="hub-custom-scroll">
                <div className="hub-create-card">
                  <div className="hub-create-head">
                    <div>
                      <h2>{t('hub.custom.title')}</h2>
                      <p className="muted">{t('hub.custom.subtitle')}</p>
                    </div>
                  </div>

                  <div className="hub-tpl-strip">
                    <button type="button" className="hub-starter-chip" onClick={() => applyCustomTemplate('agy-codex')}>
                      {t('hub.tpl.agyCodex')}
                    </button>
                    <button type="button" className="hub-starter-chip" onClick={() => applyCustomTemplate('codex-agy')}>
                      {t('hub.tpl.codexAgy')}
                    </button>
                  </div>

                  <div className="hub-form-grid">
                    <label className="hub-field">
                      <span>{t('hub.create.taskTitle')}</span>
                      <input
                        type="text"
                        value={customTitle}
                        placeholder={t('hub.create.titlePlaceholder')}
                        onChange={(e) => setCustomTitle(e.target.value)}
                      />
                    </label>
                    <label className="hub-field">
                      <span>{t('collab.create.project')}</span>
                      <select value={newProjectId} onChange={(e) => handleProjectChange(e.target.value)}>
                        <option value="">{t('collab.workspaceRoot')}</option>
                        {projectSelectOptions.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="hub-field">
                      <span>{t('hub.create.leadEngine')}</span>
                      <select value={newLead} onChange={(e) => handleLeadChange(e.target.value as CollabLeadEngine)}>
                        <option value="agy">{t('coord.target.agy')}</option>
                        <option value="codex">{t('coord.target.codex')}</option>
                      </select>
                    </label>
                  </div>

                  <label className="hub-field">
                    <span>{t('hub.custom.goalLabel')}</span>
                    <textarea
                      className="hub-goal-input"
                      rows={4}
                      value={customGoal}
                      placeholder={t('hub.create.goalPlaceholder')}
                      onChange={(e) => setCustomGoal(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                          e.preventDefault();
                          void handleCustomLaunch();
                        }
                      }}
                    />
                  </label>

                  <div className="hub-custom-workers">
                    <div className="hub-custom-workers-head">
                      <span>{t('hub.custom.workersTitle', { count: customWorkers.length })}</span>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setCustomWorkers((prev) => [
                          ...prev,
                          { uid: uid(), target: newLead === 'agy' ? 'codex' : 'agy', role: '', worktree: 'current', prompt: '' },
                        ])}
                      >
                        <Icon name="plus" size={12} />
                        <span>{t('hub.custom.addWorker')}</span>
                      </button>
                    </div>

                    {customWorkers.length === 0 ? (
                      <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>{t('hub.create.workerNone')}</p>
                    ) : (
                      <div className="hub-custom-worker-list">
                        {customWorkers.map((w, idx) => (
                          <div key={w.uid} className="hub-custom-worker-row">
                            <div className="hub-custom-worker-top">
                              <select
                                value={w.target}
                                onChange={(e) => {
                                  const val = e.target.value as DispatchTarget;
                                  setCustomWorkers((prev) => prev.map((item) => item.uid === w.uid ? { ...item, target: val } : item));
                                }}
                              >
                                <option value="codex">{t('coord.target.codex')}</option>
                                <option value="agy">{t('coord.target.agy')}</option>
                              </select>
                              <input
                                type="text"
                                value={w.role}
                                placeholder={t('hub.custom.rolePlaceholder', { index: idx + 1 })}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCustomWorkers((prev) => prev.map((item) => item.uid === w.uid ? { ...item, role: val } : item));
                                }}
                              />
                              <button
                                type="button"
                                className="btn ghost icon small"
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                                onClick={() => setCustomWorkers((prev) => prev.filter((item) => item.uid !== w.uid))}
                              >
                                <Icon name="x" size={14} />
                              </button>
                            </div>
                            <textarea
                              rows={2}
                              value={w.prompt}
                              placeholder={t('hub.custom.workerPromptPlaceholder')}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCustomWorkers((prev) => prev.map((item) => item.uid === w.uid ? { ...item, prompt: val } : item));
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {createErr ? <p className="hub-error">{createErr}</p> : null}

                  <div className="hub-create-foot">
                    <button type="button" className="btn" onClick={() => setLaunchMode('loop')}>
                      {t('hub.mode.loop')}
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!customGoal.trim() || creatingBusy}
                      onClick={() => void handleCustomLaunch()}
                    >
                      <Icon name="play" size={14} />
                      <span>{creatingBusy ? t('collab.orca.dispatching') : t('hub.create.launch')}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </main>
        ) : (
          <div className="hub-workspace">
            <div className="hub-stage-col">
              <div className="hub-task-bar">
                <div className="hub-task-bar-left">
                  <button
                    type="button"
                    className="btn ghost icon small"
                    title={t('sessions.showSidebar')}
                    aria-label={t('sessions.showSidebar')}
                    onClick={toggleSidebar}
                  >
                    <Icon name="panelLeft" size={15} />
                  </button>
                  <select
                    className="hub-task-switcher"
                    aria-label={t('hub.taskSwitcherAria')}
                    value={selectedTask.id}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      if (nextId) {
                        setSelectedId(nextId);
                        setCreating(false);
                      }
                    }}
                  >
                    {tasks.map((item) => {
                      const liveRun = isTaskRunning(item);
                      const loopTag = item.loop?.enabled
                        ? ` · ${t('hub.loop.roundBadge', { round: item.loop.round, max: item.loop.maxRounds })}`
                        : '';
                      const doneTag = item.status === 'done' ? ` · ${statusLabel('done')}` : '';
                      return (
                        <option key={item.id} value={item.id}>
                          {`${liveRun ? '● ' : ''}${item.title || t('collab.untitled')}${loopTag}${doneTag}`}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="hub-task-bar-right">
                  <button
                    type="button"
                    className="btn primary small hub-new-dual-btn"
                    title={t('hub.newDualBtn')}
                    onClick={() => openNewLaunch('loop', activeProject?.id)}
                  >
                    <Icon name="plus" size={13} />
                    <span>{t('hub.newDualBtn')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon small hub-delete-task-btn"
                    title={t('collab.delete.title')}
                    aria-label={t('collab.delete.title')}
                    onClick={() => setDeleteTarget(selectedTask)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>

              <div className="hub-ribbon">
                <div className="hub-ribbon-channels" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={channel.kind === 'overview'}
                    className={`hub-chan-pill hub-chan-overview ${channel.kind === 'overview' ? 'is-active' : ''}`}
                    onClick={() => setChannel({ kind: 'overview' })}
                  >
                    <Icon name="file" size={12} />
                    <span>{t('hub.channel.overview')}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={channel.kind === 'lead'}
                    className={`hub-chan-pill ${channel.kind === 'lead' ? 'is-active' : ''}`}
                    onClick={() => setChannel({ kind: 'lead' })}
                  >
                    {(() => {
                      const leadLive = selectedTask.leadSessionId ? getEndpointLive(selectedTask.leadEngine, selectedTask.leadSessionId) : null;
                      const st = resolveEffectiveWorkerStatus(undefined, leadLive);
                      return <span className={`hub-dot hub-st-${st}`} />;
                    })()}
                    <span className={`hub-eng-dot hub-eng-dot-${selectedTask.leadEngine}`} aria-hidden="true" />
                    <span className="hub-chan-role">{t('hub.roleBadge.lead')}</span>
                    <span className="hub-chan-label">{engineLabel(selectedTask.leadEngine)}</span>
                  </button>
                  {sortedSelectedWorkers.map((w) => {
                    const live = getEndpointLive(w.engine, w.id);
                    const eff = resolveEffectiveWorkerStatus(w.status, live);
                    const isCur = channel.kind === 'worker' && channel.engine === w.engine && channel.id === w.id;
                    const badge = roleBadgeLabel(w.role);
                    const shortName = workerShortTitle(w);
                    const tooltip = [
                      `${badge ? `[${badge}] ` : ''}${w.title || w.id} (${engineLabel(w.engine)})`,
                      visualStatusLabel(eff),
                      w.summary || '',
                    ].filter(Boolean).join(' · ');
                    return (
                      <button
                        key={`${w.engine}:${w.id}`}
                        type="button"
                        role="tab"
                        title={tooltip}
                        aria-selected={isCur}
                        className={`hub-chan-pill hub-chan-st-${eff} ${isCur ? 'is-active' : ''}`}
                        onClick={() => setChannel({ kind: 'worker', engine: w.engine, id: w.id })}
                      >
                        <span className={`hub-dot hub-st-${eff}`} />
                        <span className={`hub-eng-dot hub-eng-dot-${w.engine}`} aria-hidden="true" />
                        {badge ? <span className="hub-chan-role">{badge}</span> : null}
                        <span className="hub-chan-label">{shortName}</span>
                        {w.summary ? <span className="hub-chan-sum">{w.summary.slice(0, 22)}</span> : null}
                      </button>
                    );
                  })}
                </div>

                <div className="hub-ribbon-actions">
                  {sortedSelectedWorkers.length > 8 ? (
                    <select
                      className="hub-jump-select"
                      aria-label={t('hub.channel.quickJump')}
                      value={
                        channel.kind === 'overview'
                          ? '__overview__'
                          : channel.kind === 'lead'
                            ? '__lead__'
                            : `${channel.engine}:${channel.id}`
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__overview__') { setChannel({ kind: 'overview' }); return; }
                        if (val === '__lead__') { setChannel({ kind: 'lead' }); return; }
                        const idx = val.indexOf(':');
                        if (idx > 0) {
                          const eng = val.slice(0, idx) as CollabWorkerEngine;
                          const wid = val.slice(idx + 1);
                          setChannel({ kind: 'worker', engine: eng, id: wid });
                        }
                      }}
                    >
                      {selectedHasDocs ? <option value="__overview__">{t('hub.channel.overview')}</option> : null}
                      <option value="__lead__">{t('hub.channel.lead', { engine: engineLabel(selectedTask.leadEngine) })}</option>
                      {sortedSelectedWorkers.map((w) => {
                        const badge = roleBadgeLabel(w.role);
                        const sum = w.summary ? ` · ${w.summary.slice(0, 18)}` : '';
                        return (
                          <option key={`${w.engine}:${w.id}`} value={`${w.engine}:${w.id}`}>
                            {`${badge ? `[${badge}] ` : ''}${workerShortTitle(w)} (${engineLabel(w.engine)})${sum}`}
                          </option>
                        );
                      })}
                    </select>
                  ) : null}
                  <select
                    className="hub-status-select"
                    aria-label={t('hub.statusSelectAria')}
                    value={selectedTask.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value as CollabTaskStatus;
                      void patchServerCollabTask(selectedTask.id, { status: nextStatus }).then((u) => {
                        setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)));
                      });
                    }}
                  >
                    <option value="active">{statusLabel('active')}</option>
                    <option value="review">{statusLabel('review')}</option>
                    <option value="done">{statusLabel('done')}</option>
                    <option value="paused">{statusLabel('paused')}</option>
                  </select>
                  {!selectedTask.loop ? (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        title={t('hub.loop.editGoalTitle')}
                        onClick={() => setGoalEditOpen(true)}
                      >
                        <Icon name="edit" size={12} />
                        <span className="hide-mobile">{t('hub.loop.editGoalBtn')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        title={t('hub.loop.setupBtn')}
                        onClick={() => setLoopSettingsOpen(true)}
                      >
                        <Icon name="refresh" size={13} />
                        <span className="hide-mobile">{t('hub.loop.setupBtn')}</span>
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    className={`btn small hub-workers-toggle ${workersOpen ? 'is-on' : ''}`}
                    aria-expanded={workersOpen}
                    onClick={() => setWorkersOpen((v) => !v)}
                  >
                    <Icon name="layers" size={14} />
                    <span>{selectedTask.workers.length}</span>
                    {runningWorkerCount > 0 ? <span className="hub-dot is-live" /> : null}
                  </button>
                </div>
              </div>

              {selectedTask.loop ? (
                <CollabLoopBar
                  task={selectedTask}
                  onTaskUpdated={(u) => setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)))}
                  onJumpChannel={(eng, sid) => jumpToTaskParticipant(selectedTask, eng, sid)}
                  onEditGoal={() => setGoalEditOpen(true)}
                  onOpenSettings={() => setLoopSettingsOpen(true)}
                />
              ) : null}

              {actionError ? <div className="hub-error-bar">{actionError}</div> : null}

              {channel.kind === 'overview' ? (
                <CollabOverviewDocStage
                  task={selectedTask}
                  workspaceRoot={workspaceRoot}
                  active={active}
                  onToggleSidebar={toggleSidebar}
                  onTaskUpdated={(u) => setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)))}
                />
              ) : activeStageTarget ? (
                <CollabNativeStage
                  engine={activeStageTarget.engine}
                  sessionId={activeStageTarget.sessionId}
                  title={activeStageTarget.title}
                  cwd={selectedTask.cwd}
                  active={active}
                  project={activeProject}
                  workspaceRoot={workspaceRoot}
                  models={codexModels}
                  agyImagesAllowed={agyImagesAllowed}
                  sidebarExpanded={sidebar}
                  live={endpoints[activeStageTarget.key] ?? null}
                  onToggleSidebar={toggleSidebar}
                  onAgyChange={handleAgyChange}
                  onAgyReplaced={handleAgyReplaced}
                  onAgyForked={handleAgyForked}
                  onCodexReplaced={handleCodexReplaced}
                  onSessionDeleted={handleStageDeleted}
                  onGatewayError={handleGatewayError}
                  onRefresh={handleRefreshSelected}
                  onCodexStatusHint={handleCodexStatusHint}
                />
              ) : (
                <div className="hub-native-placeholder">
                  <p className="muted">{t('hub.emptyChat')}</p>
                </div>
              )}
            </div>

            <aside className="hub-workers-col" aria-label={t('hub.workersAria')}>
              <header className="hub-workers-head">
                <div className="hub-workers-title">
                  <Icon name="layers" size={14} />
                  <strong>{t('hub.workersTitle')}</strong>
                  <span className="muted">{selectedTask.workers.length}</span>
                </div>
                <div className="hub-workers-head-actions">
                  <button
                    type="button"
                    className={`btn small ${dispatchOpen ? 'primary' : ''}`}
                    onClick={() => setDispatchOpen((v) => !v)}
                  >
                    <Icon name="plus" size={12} />
                    <span>{t('hub.dispatchWorker')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn ghost icon small"
                    title={t('common.close')}
                    aria-label={t('common.close')}
                    onClick={() => setWorkersOpen(false)}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              </header>

              {dispatchOpen ? (
                <div className="hub-dispatch-form">
                  <p className="muted" style={{ margin: 0, fontSize: 12 }}>{t('hub.dispatchHint')}</p>
                  <div className="hub-target-row">
                    {([
                      ['codex', t('coord.target.codex')],
                      ['agy', t('coord.target.agy')],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={`hub-target-chip ${workerTarget === key ? 'is-active' : ''}`}
                        onClick={() => setWorkerTarget(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    className="hub-dispatch-role"
                    value={workerRole}
                    placeholder={t('hub.custom.roleShortPlaceholder')}
                    onChange={(e) => setWorkerRole(e.target.value)}
                  />
                  <textarea
                    rows={3}
                    value={workerPrompt}
                    placeholder={t('coord.dispatchPlaceholder')}
                    onChange={(e) => setWorkerPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleDispatchWorker();
                      }
                    }}
                  />
                  <div className="hub-dispatch-actions">
                    <button
                      type="button"
                      className="btn primary small"
                      disabled={!workerPrompt.trim() || dispatching}
                      onClick={() => void handleDispatchWorker()}
                    >
                      <Icon name="play" size={12} />
                      <span>{dispatching ? t('collab.orca.dispatching') : t('coord.dispatchSend')}</span>
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="hub-workers-scroll">
                {selectedTask.workers.length === 0 ? (
                  <div className="hub-empty-workers">
                    <p className="muted">{t('hub.emptyWorkers')}</p>
                    <button type="button" className="btn small" onClick={() => setDispatchOpen(true)}>
                      <Icon name="plus" size={12} /> {t('hub.dispatchWorker')}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="hub-sec-label">{t('coord.hotZone')}</div>
                    <div className="hub-worker-list">
                      {hotWorkers.map(({ ref, live, eff }) => {
                        const key = `${ref.engine}:${ref.id}`;
                        const isCur = channel.kind === 'worker' && channel.engine === ref.engine && channel.id === ref.id;
                        const badge = roleBadgeLabel(ref.role);
                        const summaryText = ref.summary || live?.snippet || '';
                        return (
                          <div
                            key={key}
                            className={`hub-worker-card hub-worker-st-${eff} ${isCur ? 'is-selected' : ''} ${eff === 'running' ? 'is-running' : ''}`}
                            onClick={() => {
                              setChannel({ kind: 'worker', engine: ref.engine, id: ref.id });
                              if (window.innerWidth < 1100) setWorkersOpen(false);
                            }}
                          >
                            <div className="hub-worker-top">
                              <span className={`hub-dot hub-st-${eff}`} />
                              {badge ? <span className="hub-chan-role">{badge}</span> : null}
                              <span className="hub-worker-name">{workerShortTitle(ref)}</span>
                              <span className={`hub-eng-pill hub-eng-${ref.engine}`}>{engineLabel(ref.engine)}</span>
                            </div>
                            {summaryText ? (
                              <p className={`hub-worker-snip ${ref.summary ? 'is-metric' : ''}`}>{summaryText}</p>
                            ) : null}
                            <div className="hub-worker-foot">
                              <span className={`hub-status-txt hub-status-txt-${eff}`}>
                                {visualStatusLabel(eff)}
                              </span>
                              {selectedTask.leadSessionId && eff !== 'running' ? (
                                <button
                                  type="button"
                                  className="hub-relay-btn"
                                  disabled={handoffBusyKey === key}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRelayToLead(ref.engine, ref.id, live?.title || ref.title);
                                  }}
                                >
                                  <Icon name="undo" size={11} />
                                  <span>{t('hub.relayToLead')}</span>
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {coldWorkers.length > 0 ? (
                      <div className="hub-cold-sec">
                        <button
                          type="button"
                          className="hub-cold-btn"
                          onClick={() => setShowColdWorkers((v) => !v)}
                        >
                          <Icon name={showColdWorkers ? 'chevronDown' : 'chevronRight'} size={12} />
                          <span>{t('coord.coldZone', { count: coldWorkers.length })}</span>
                        </button>
                        {showColdWorkers ? (
                          <div className="hub-worker-list">
                            {coldWorkers.map(({ ref, live, eff }) => {
                              const key = `${ref.engine}:${ref.id}`;
                              const isCur = channel.kind === 'worker' && channel.engine === ref.engine && channel.id === ref.id;
                              const badge = roleBadgeLabel(ref.role);
                              const summaryText = ref.summary || live?.snippet || '';
                              return (
                                <div
                                  key={key}
                                  className={`hub-worker-card hub-worker-st-${eff} ${isCur ? 'is-selected' : ''}`}
                                  onClick={() => {
                                    setChannel({ kind: 'worker', engine: ref.engine, id: ref.id });
                                    if (window.innerWidth < 1100) setWorkersOpen(false);
                                  }}
                                >
                                  <div className="hub-worker-top">
                                    <span className={`hub-dot hub-st-${eff}`} />
                                    {badge ? <span className="hub-chan-role">{badge}</span> : null}
                                    <span className="hub-worker-name">{workerShortTitle(ref)}</span>
                                    <span className={`hub-eng-pill hub-eng-${ref.engine}`}>{engineLabel(ref.engine)}</span>
                                  </div>
                                  {summaryText ? (
                                    <p className={`hub-worker-snip ${ref.summary ? 'is-metric' : ''}`}>{summaryText}</p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </aside>
          </div>
        )}
      </div>

      {/* Shared Project, Group, Attention & Rename Dialogs */}
      {goalEditOpen && selectedTask ? (
        <CollabGoalModal
          task={selectedTask}
          onClose={() => setGoalEditOpen(false)}
          onTaskUpdated={(u) => setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)))}
        />
      ) : null}
      {loopSettingsOpen && selectedTask ? (
        <CollabLoopModal
          task={selectedTask}
          onClose={() => setLoopSettingsOpen(false)}
          onTaskUpdated={(u) => setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)))}
        />
      ) : null}
      {dialog?.kind === 'project' ? (
        <AddProjectDialog
          parentProject={dialog.parent}
          onClose={() => setDialog(null)}
          onAdded={(project) => {
            setProjects((cur) => [...cur.filter((item) => item.id !== project.id), project]);
            setNodeExpanded(project.id, true);
            setArchived(false);
            setQuery('');
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'rename-project' ? (
        <RenameProjectDialog
          project={dialog.project}
          onClose={() => setDialog(null)}
          onRenamed={(updated) => {
            setProjects((cur) => cur.map((item) => (item.id === updated.id ? { ...item, name: updated.name } : item)));
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'project-settings' ? (
        <ProjectSettingsDialog
          project={dialog.project}
          onClose={() => setDialog(null)}
          onAddSubproject={() => setDialog({ kind: 'project', parent: dialog.project })}
          onRenamed={(updated) => {
            setProjects((cur) => cur.map((item) => (item.id === updated.id ? { ...item, name: updated.name } : item)));
          }}
          onRemoved={() => {
            setProjects((cur) => cur.filter((item) => item.id !== dialog.project.id));
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'attention' ? (
        <AgyAttentionDialog
          current={localAttention.labels[dialog.task.id]}
          onClose={() => setDialog(null)}
          onSave={async (label) => { localAttention.save(dialog.task.id, label); }}
        />
      ) : null}
      {dialog?.kind === 'rename-task' ? (
        <Modal title={t('session.rename')} onClose={() => setDialog(null)}>
          <form
            className="agy-form"
            onSubmit={(event) => {
              event.preventDefault();
              const next = renameDraft.trim();
              if (!next) return;
              const targetId = dialog.task.id;
              void patchServerCollabTask(targetId, { title: next }).then((u) => {
                setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)));
              });
              setDialog(null);
            }}
          >
            <input
              aria-label={t('session.rename')}
              value={renameDraft}
              maxLength={200}
              onChange={(e) => setRenameDraft(e.target.value)}
              autoFocus
            />
            <button className="btn primary" type="submit" disabled={!renameDraft.trim()}>
              {t('common.save')}
            </button>
          </form>
        </Modal>
      ) : null}
      {dialog?.kind === 'create-group' ? (
        <AgyGroupDialog
          projectName={dialog.project.name}
          parentGroupName={dialog.parentGroup?.name}
          defaultColor={dialog.parentGroup?.color}
          onClose={() => setDialog(null)}
          onSave={({ name, color }) => createProjectGroup(dialog.project.id, name, color, dialog.parentGroup?.id ?? null)}
        />
      ) : null}
      {dialog?.kind === 'rename-group' ? (
        <AgyGroupDialog
          projectName={dialog.project.name}
          initial={{ name: dialog.group.name, color: dialog.group.color }}
          onClose={() => setDialog(null)}
          onSave={({ name, color }) => renameProjectGroup(dialog.group.id, name, color)}
        />
      ) : null}
      {dialog?.kind === 'dissolve-group' ? (
        <ConfirmDialog
          title={t('agy.group.dissolve')}
          message={t('agy.group.dissolveConfirm', { name: dialog.group.name })}
          confirmLabel={t('agy.group.dissolve')}
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            dissolveProjectGroup(dialog.group.id);
            setDialog(null);
          }}
        />
      ) : null}

      {/* Unified Context Menus (Project, Group, Task) */}
      {projectMenu ? (
        <ContextMenu x={projectMenu.x} y={projectMenu.y} label={t('projects.manage')} onClose={() => setProjectMenu(null)}>
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setNodeExpanded(p.id, true);
            openNewLaunch('loop', p.id, null);
          }}>
            <Icon name="plus" size={14} />{t('hub.newInProject')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setNodeExpanded(p.id, true);
            openNewLaunch('loop', p.id, null, 'bind');
          }}>
            <Icon name="layers" size={14} />{t('hub.mode.bind')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setDialog({ kind: 'create-group', project: p });
          }}>
            <Icon name="layers" size={14} />{t('agy.group.create')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setDialog({ kind: 'project', parent: p });
          }}>
            <Icon name="folderPlus" size={14} />{t('projects.addSubproject')}
          </button>
          {projectMenu.project.parentId ? (
            <button type="button" role="menuitem" onClick={() => {
              const p = projectMenu.project;
              setProjectMenu(null);
              setProjectParent(p.id, undefined);
            }}>
              <Icon name="arrowUp" size={14} />{t('agy.projectMoveToRoot')}
            </button>
          ) : null}
          {projectParentOverrides[projectMenu.project.id] !== undefined ? (
            <button type="button" role="menuitem" onClick={() => {
              const p = projectMenu.project;
              setProjectMenu(null);
              const raw = rawProjectsById.get(p.id);
              setProjectParent(p.id, raw?.parentId);
            }}>
              <Icon name="undo" size={14} />{t('agy.projectResetParent')}
            </button>
          ) : null}
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setDialog({ kind: 'rename-project', project: p });
          }}>
            <Icon name="edit" size={14} />{t('projects.rename')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const p = projectMenu.project;
            setProjectMenu(null);
            setDialog({ kind: 'project-settings', project: p });
          }}>
            <Icon name="settings" size={14} />{t('projects.manage')}
          </button>
        </ContextMenu>
      ) : null}

      {groupMenu ? (
        <ContextMenu x={groupMenu.x} y={groupMenu.y} label={t('agy.group.rename')} onClose={() => setGroupMenu(null)}>
          <button type="button" role="menuitem" onClick={() => {
            const { group, project } = groupMenu;
            setGroupMenu(null);
            openNewLaunch('loop', project.id, group.id);
          }}>
            <Icon name="plus" size={14} />{t('agy.group.newSession')}
          </button>
          {!groupMenu.group.parentGroupId ? (
            <button type="button" role="menuitem" onClick={() => {
              const { group, project } = groupMenu;
              setGroupMenu(null);
              setDialog({ kind: 'create-group', project, parentGroup: group });
            }}>
              <Icon name="layers" size={14} />{t('agy.group.createSub')}
            </button>
          ) : (
            <button type="button" role="menuitem" onClick={() => {
              const { group, project } = groupMenu;
              setGroupMenu(null);
              reparentProjectGroup(group.id, project.id, null);
            }}>
              <Icon name="arrowUp" size={14} />{t('agy.group.promote')}
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => {
            const { group, project } = groupMenu;
            setGroupMenu(null);
            setDialog({ kind: 'rename-group', group, project });
          }}>
            <Icon name="edit" size={14} />{t('agy.group.rename')}
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => {
            const { group } = groupMenu;
            setGroupMenu(null);
            setDialog({ kind: 'dissolve-group', group });
          }}>
            <Icon name="trash" size={14} />{t('agy.group.dissolve')}
          </button>
        </ContextMenu>
      ) : null}

      {taskMenu ? (
        <ContextMenu x={taskMenu.x} y={taskMenu.y} label={t('session.actions')} onClose={() => setTaskMenu(null)}>
          <button type="button" role="menuitem" onClick={() => {
            const target = taskMenu.task;
            setTaskMenu(null);
            setSelectedId(target.id);
            setCreating(false);
          }}>
            <Icon name="message" size={14} />{t('common.open')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const target = taskMenu.task;
            setTaskMenu(null);
            setRenameDraft(target.title);
            setDialog({ kind: 'rename-task', task: target });
          }}>
            <Icon name="edit" size={14} />{t('session.rename')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const target = taskMenu.task;
            setTaskMenu(null);
            togglePinned(target.id);
          }}>
            <Icon name="bookmark" size={14} />{t(pinnedSet.has(taskMenu.task.id) ? 'agy.unpin' : 'agy.pin')}
          </button>
          <button type="button" role="menuitem" onClick={() => {
            const target = taskMenu.task;
            setTaskMenu(null);
            setDialog({ kind: 'attention', task: target });
          }}>
            <Icon name="sparkle" size={14} />{t('attention.title')}
          </button>
          {projectGroupByTask.has(taskMenu.task.id) ? (
            <button type="button" role="menuitem" onClick={() => {
              const tid = taskMenu.task.id;
              setTaskMenu(null);
              updateProjectGroups((prev) => prev.map((g) => g.sessionIds.includes(tid)
                ? { ...g, sessionIds: g.sessionIds.filter((id) => id !== tid) } : g));
            }}>
              <Icon name="x" size={14} />{t('agy.group.removeMember')}
            </button>
          ) : null}
          {taskProjectOverrides[taskMenu.task.id] ? (
            <button type="button" role="menuitem" onClick={() => {
              const tid = taskMenu.task.id;
              setTaskMenu(null);
              assignTaskToProject(tid, null);
            }}>
              <Icon name="undo" size={14} />{t('agy.sessionResetProject')}
            </button>
          ) : null}
          <button type="button" role="menuitem" onClick={() => {
            const target = taskMenu.task;
            const nextStatus: CollabTaskStatus = target.status === 'done' ? 'active' : 'done';
            setTaskMenu(null);
            void patchServerCollabTask(target.id, { status: nextStatus }).then((u) => {
              setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)));
            });
          }}>
            <Icon name="archive" size={14} />{targetStatusActionLabel(taskMenu.task.status, t)}
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => {
            const target = taskMenu.task;
            setTaskMenu(null);
            setDeleteTarget(target);
          }}>
            <Icon name="trash" size={14} />{t('common.delete')}
          </button>
        </ContextMenu>
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={t('collab.delete.title')}
          message={t('collab.delete.body', { title: deleteTarget.title })}
          confirmLabel={t('common.delete')}
          danger
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            const id = deleteTarget.id;
            await deleteServerCollabTask(id);
            setTasks((prev) => {
              const next = prev.filter((x) => x.id !== id);
              if (selectedId === id) {
                setSelectedId(next[0]?.id ?? null);
                if (next.length === 0) setCreating(true);
              }
              return next;
            });
          }}
        />
      ) : null}
    </main>
  );
}

function targetStatusActionLabel(status: CollabTaskStatus, t: ReturnType<typeof useI18n>['t']): string {
  return status === 'done' ? t('session.unarchive') : t('hub.status.done');
}
