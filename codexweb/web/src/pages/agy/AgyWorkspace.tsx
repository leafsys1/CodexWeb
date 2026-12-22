import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import type { ConsoleProject } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { useSignedInKey } from '../../auth';
import { ContextMenu } from '../../components/ContextMenu';
import { SidebarFilters, SidebarNewMenu } from '../../components/SidebarActions';
import { useCollabSidebarFilter } from '../collab/useCollabSidebarFilter';
import { PanelResizer } from '../../components/PanelResizer';
import { useSessionSidebarWidth } from '../../components/panelSizing';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../../components/ui';
import { flashReadingTarget } from '../../readingKnowledge';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { useLocation, useNavigate } from '../../router';
import { AddProjectDialog, ProjectSettingsDialog, RenameProjectDialog } from '../console/ProjectDialogs';
import { applyProjectNameOverrides, subscribeProjectRename } from '../console/projectRename';
import {
  applyProjectOrder, moveSidebarItem, projectActivity, readConversationOrder, readExpansion,
  readProjectIds, readSidebarValue, runningFirst, saveSidebarValue,
} from '../console/sidebarState';
import { AGY_GROUP_COLORS, AgyAttentionDialog, AgyCollectionDialog, AgyGroupDialog } from './AgyOrgDialogs';
import { AgySecurityPresetButton } from './AgySecurityPreset';
import { AgySessionView } from './AgySessionView';
import { hasPendingAgyQuestion } from './agyQuestions';
import { readLocalSideChatParents } from './AgySideChatPanel';
import { prefetchAgySession } from './useAgySession';
import {
  agyRequest, agySessionId, agySessionPath, agySessionUrl, relativeWorkspacePath,
  type AgyCollection, type AgyDirectory, type AgySession, type AgySnapshot,
} from './api';
import { CodexHandoffDialog } from './CodexHandoff';

interface AgyProjectGroup {
  id: string;
  name: string;
  projectId: string;
  parentGroupId?: string | null;
  color?: string | null;
  sessionIds: string[];
  createdAt: number;
}

type StatusFilter = 'all' | 'running' | 'pinned' | 'attention';

type CreateDialog =
  | { kind: 'project'; parent?: ConsoleProject }
  | { kind: 'session'; project?: ConsoleProject; groupId?: string }
  | { kind: 'project-settings' | 'rename-project'; project: ConsoleProject }
  | { kind: 'rename-session'; session: AgySession }
  | { kind: 'delete-session'; session: AgySession }
  | { kind: 'attention'; session: AgySession }
  | { kind: 'collect'; ids: string[] }
  | { kind: 'rename-collection'; folder: AgyCollection }
  | { kind: 'dissolve-collection'; folder: AgyCollection }
  | { kind: 'create-group'; project: ConsoleProject; parentGroup?: AgyProjectGroup }
  | { kind: 'rename-group'; group: AgyProjectGroup; project: ConsoleProject }
  | { kind: 'dissolve-group'; group: AgyProjectGroup };

const collectionNodeId = (id: string) => 'agy-collection-' + id;
const projectGroupNodeId = (id: string) => 'agy-pgroup-' + id;
const ROOT_PARENT_SENTINEL = '__root__';

const GROUP_COLOR_HEX: Record<string, string> = Object.fromEntries(
  AGY_GROUP_COLORS.filter(c => c.id !== null).map(c => [c.id!, c.hex]),
);

function readProjectGroups(owner: string): AgyProjectGroup[] {
  const raw = readSidebarValue<unknown>(owner, 'project-groups', []);
  if (!Array.isArray(raw)) return [];
  const out: AgyProjectGroup[] = [];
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

type AgyDragItem =
  | { kind: 'project'; id: string }
  | { kind: 'group'; id: string; projectId: string }
  | { kind: 'session'; id: string; groupKey: string };

type AgyDropTarget = {
  kind: 'project' | 'session' | 'collection' | 'group' | 'standalone';
  id: string;
  position: 'before' | 'inside' | 'after';
};

function readStringMap(owner: string, area: string): Record<string, string> {
  const raw = readSidebarValue<unknown>(owner, area, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([k, v]) => k.length <= 120 && typeof v === 'string' && v.length > 0 && v.length <= 120)
      .slice(0, 5000),
  );
}

function groupedSessions(
  rows: AgySession[],
  projects: ConsoleProject[],
  root: string | null,
  sessionProjectOverrides: Record<string, string>,
) {
  const groups = new Map<string, AgySession[]>();
  const projectIds = new Set(projects.map(p => p.id));
  const byDepth = [...projects].sort((a, b) => b.path.length - a.path.length);
  for (const row of rows) {
    const explicit = row.web?.projectId ?? sessionProjectOverrides[row.sessionId];
    let group: string;
    if (explicit && projectIds.has(explicit)) {
      group = explicit;
    } else {
      const relative = root ? relativeWorkspacePath(root, row.cwd) : null;
      const project = relative === null ? undefined : byDepth.find(item => relative === item.path || relative.startsWith(item.path + '/'));
      group = project?.id ?? row.cwd;
    }
    const sessions = groups.get(group);
    if (sessions) sessions.push(row);
    else groups.set(group, [row]);
  }
  return groups;
}

function NewAgySession({ root, projects, project, onClose, onCreate, onError }: {
  root: string | null; projects: ConsoleProject[]; project?: ConsoleProject; onClose: () => void;
  onCreate: (session: AgySnapshot) => void; onError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [listing, setListing] = useState<AgyDirectory | null>(null);
  const [cwd, setCwd] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const directory = project && root ? root + '/' + project.path : cwd;
  const projectDirectoryReady = !project || Boolean(root && listing && relativeWorkspacePath(root, listing.cwd) === project.path);

  useEffect(() => {
    if (project && !root) return;
    const controller = new AbortController();
    setLoading(true);
    void agyRequest<AgyDirectory>('/workspaces' + qs({ path: directory }), undefined, controller.signal).then(next => {
      setListing(next);
      setError(null);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(cause);
      onError(cause);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [directory, onError, project, root]);

  const availableProjects = root && listing ? projects.map(item => ({
    ...item, cwd: root + '/' + item.path,
  })).filter(item => relativeWorkspacePath(listing.root, item.cwd) !== null) : [];

  async function create() {
    if (!listing || loading || creating || error || !projectDirectoryReady) return;
    setCreating(true);
    setError(null);
    try { onCreate(await agyRequest<AgySnapshot>('/sessions', { cwd: listing.cwd, title: title.trim() })); }
    catch (cause) { setError(cause); onError(cause); setCreating(false); }
  }

  return <Modal title={t('sessions.new')} onClose={creating ? () => {} : onClose} closeOnBackdropClick={!creating}>
    <form className="agy-form" onSubmit={event => { event.preventDefault(); void create(); }}>
      <ErrorAlert error={error} />
      <label>{t('newSession.name')}
        <input type="text" value={title} maxLength={200} disabled={creating}
          onChange={event => setTitle(event.target.value)} />
      </label>
      {project ? <p className="agy-project-context"><Icon name="folder" size={15} />{project.name}</p> : null}
      {!project && availableProjects.length ? <label>{t('agy.project')}
        <select value={availableProjects.some(item => item.cwd === cwd) ? cwd : ''}
          disabled={creating} onChange={event => setCwd(event.target.value)}>
          <option value="">{t('files.root')}</option>
          {availableProjects.map(item => <option key={item.id} value={item.cwd}>{item.name}</option>)}
        </select>
      </label> : null}
      {loading ? <Spinner /> : null}
      {listing ? <>
        <span className="mono agy-path">{listing.cwd}</span>
        {!project ? <div className="agy-directory">
          {listing.parent !== null ? <button type="button" className="btn ghost small" disabled={loading || creating}
            onClick={() => setCwd(listing.parent!)}><Icon name="arrowUp" size={15} />{t('common.back')}</button> : null}
          {listing.directories.map(dir => <button type="button" className="btn ghost small" disabled={loading || creating}
            key={dir.path} onClick={() => setCwd(dir.path)}><Icon name="folder" size={15} />{dir.name}</button>)}
        </div> : null}
      </> : !loading && cwd ? <button type="button" className="btn" onClick={() => setCwd('')}>{t('files.root')}</button> : null}
      <button type="submit" className="btn primary" disabled={!listing || loading || creating || Boolean(error) || !projectDirectoryReady}>{t('sessions.new')}</button>
    </form>
  </Modal>;
}

export function AgyWorkspace({ active: tabActive = true, version, email, imagesAllowed, onAccount, onGatewayError }: {
  active?: boolean; version: string | null; email?: string | null; imagesAllowed: boolean; onAccount: () => void; onGatewayError: (cause: unknown) => void;
}) {
  const navigate = useNavigate();
  const { t, lang } = useI18n();
  const key = useSignedInKey();
  const owner = `agy.${key?.id ?? 'default'}`;
  const panel = useSessionSidebarWidth();
  const location = useLocation();
  const [pathname, queryString] = location.split('?');
  const active = agySessionId(pathname ?? '');
  const params = new URLSearchParams(queryString);
  const projectId = params.get('project');
  const sourceId = params.get('handoff');

  const [rows, setRows] = useState<AgySession[] | null>(null);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [collections, setCollections] = useState<AgyCollection[]>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expandedLists, setExpandedLists] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<CreateDialog | null>(null);
  const FOLDER_SESSION_CAP = 10;
  const sliceFolderSessions = (listKey: string, list: AgySession[]) => {
    if (query.trim() || expandedLists[listKey] || list.length <= FOLDER_SESSION_CAP) {
      return { visible: list, hidden: 0 };
    }
    const visible = list.slice(0, FOLDER_SESSION_CAP);
    if (active && !visible.some(s => s.sessionId === active)) {
      const activeItem = list.find(s => s.sessionId === active);
      if (activeItem) visible.push(activeItem);
    }
    return { visible, hidden: Math.max(0, list.length - visible.length) };
  };
  const locateCurrentSession = () => {
    if (!active) return;
    const targetProject = projectBySessionId.get(active);
    if (targetProject) {
      let cur: ConsoleProject | undefined = targetProject;
      while (cur) {
        setNodeExpanded(cur.id, true);
        cur = cur.parentId ? effectiveProjectsById.get(cur.parentId) : undefined;
      }
    }
    const targetGroup = effectiveProjectGroups.find(g => g.sessionIds.includes(active));
    if (targetGroup) {
      setNodeExpanded(`pg:${targetGroup.id}`, true);
      if (targetGroup.parentGroupId) setNodeExpanded(`pg:${targetGroup.parentGroupId}`, true);
    }
    window.setTimeout(() => {
      const node = document.querySelector<HTMLElement>('#agy-sidebar .session-list [aria-current="true"]');
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        flashReadingTarget(node);
      }
    }, 60);
  };
  const [renameDraft, setRenameDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [sidebar, setSidebar] = useState(() => {
    try { return localStorage.getItem('codexweb.agy.sidebar.collapsed') !== 'true'; } catch { return true; }
  });
  const [expansion, setExpansion] = useState<Record<string, boolean>>(() => readExpansion(owner));
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readProjectIds(owner, 'project-order'));
  const [conversationOrder, setConversationOrder] = useState<Record<string, string[]>>(() => readConversationOrder(owner));
  const [projectParentOverrides, setProjectParentOverrides] = useState<Record<string, string>>(() => readStringMap(owner, 'project-parent-map'));
  const [sessionProjectOverrides, setSessionProjectOverrides] = useState<Record<string, string>>(() => readStringMap(owner, 'session-project-map'));
  const [localProjectGroups, setLocalProjectGroups] = useState<AgyProjectGroup[]>(() => readProjectGroups(owner));
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<{ session: AgySession; x: number; y: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ project: ConsoleProject; x: number; y: number } | null>(null);
  const [collectionMenu, setCollectionMenu] = useState<{ folder: AgyCollection; x: number; y: number } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ group: AgyProjectGroup; project: ConsoleProject; x: number; y: number } | null>(null);
  const [retainedIds, setRetainedIds] = useState<string[]>(() => (active ? [active] : []));
  const retainedLru = useRef<string[]>(active ? [active] : []);

  useEffect(() => {
    if (!active) return;
    retainedLru.current = [active, ...retainedLru.current.filter(id => id !== active)];
    setRetainedIds(prev => {
      if (prev.includes(active)) return prev; // Keep DOM order stable so switching never moves DOM nodes or resets scrollTop!
      const next = [...prev, active];
      if (next.length > 6) {
        const keep = new Set(retainedLru.current.slice(0, 6));
        return next.filter(id => keep.has(id));
      }
      return next;
    });
  }, [active]);

  const dragItem = useRef<AgyDragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<AgyDropTarget | null>(null);
  const clearDrag = useCallback(() => {
    dragItem.current = null;
    setDropTarget(null);
  }, []);
  const hoverPrefetchTimer = useRef<number | null>(null);
  const requestId = useRef(0);
  const lastListAt = useRef(0);
  const listInFlight = useRef(false);
  const lastPollMono = useRef(0);
  const routeRef = useRef({ active, projectId, sourceId });
  routeRef.current = { active, projectId, sourceId };

  useEffect(() => {
    try { localStorage.setItem('codexweb.agy.sidebar.collapsed', String(!sidebar)); } catch { /* ignore */ }
  }, [sidebar]);

  const setNodeExpanded = useCallback((id: string, expanded: boolean) => {
    setExpansion(prev => {
      if (prev[id] === expanded) return prev;
      const next = { ...prev, [id]: expanded };
      saveSidebarValue(owner, 'project-expansion', next);
      return next;
    });
  }, [owner]);

  const collapseAllGroups = useCallback(() => {
    setExpansion(prev => {
      const next: Record<string, boolean> = { ...prev };
      for (const project of projects) next[project.id] = false;
      for (const folder of collections) next[collectionNodeId(folder.id)] = false;
      for (const grp of localProjectGroups) next[projectGroupNodeId(grp.id)] = false;
      saveSidebarValue(owner, 'project-expansion', next);
      return next;
    });
  }, [owner, projects, collections, localProjectGroups]);

  const readList = useCallback(async (signal?: AbortSignal, force = false, background = false) => {
    const now = performance.now();
    if (background && !force && (listInFlight.current || (lastPollMono.current > 0 && now - lastPollMono.current < 3_000))) return;
    listInFlight.current = true;
    lastPollMono.current = now;
    const id = ++requestId.current;
    try {
      const [sessionsRes, collectionsRes] = await Promise.all([
        agyRequest<{ sessions: AgySession[] }>(force ? '/sessions?refresh=1' : '/sessions', undefined, signal),
        agyRequest<{ collections: AgyCollection[] }>('/collections', undefined, signal).catch(() => ({ collections: [] })),
      ]);
      if (id !== requestId.current || signal?.aborted) return;
      lastListAt.current = Date.now();
      const localSides = readLocalSideChatParents();
      setRows(sessionsRes.sessions.filter(item => !item.web?.sideChatParentId && !localSides[item.sessionId]));
      setCollections(collectionsRes.collections);
      setError(null);
    } catch (cause) {
      if (id !== requestId.current || signal?.aborted) return;
      onGatewayError(cause);
      setError(cause);
    } finally {
      if (id === requestId.current) listInFlight.current = false;
    }
  }, [onGatewayError]);

  const readProjects = useCallback(async () => {
    try {
      const data = await get<{ projects: ConsoleProject[]; workspaceRoot: string }>('/api/projects');
      setProjects(applyProjectNameOverrides(data.projects));
      setRoot(data.workspaceRoot);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => subscribeProjectRename(updated => {
    setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
  }), []);

  useEffect(() => {
    if (!tabActive) return;
    const controller = new AbortController();
    if (Date.now() - lastListAt.current > 15_000 || lastListAt.current === 0) {
      void readList(controller.signal);
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void readList(controller.signal, false, true);
    }, 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [readList, tabActive]);

  useEffect(() => { void readProjects(); }, [readProjects]);

  const updateSession = useCallback((state: AgySnapshot) => {
    if (state.web?.sideChatParentId) return;
    setRows(current => {
      if (!current) return current;
      const prior = current.find(row => row.sessionId === state.sessionId);
      const needsApproval = Boolean(state.permissions?.length || hasPendingAgyQuestion(state.messages, state.busy));
      if (prior && prior.title === state.title && prior.running === state.busy && prior.needsApproval === needsApproval &&
          prior.web?.title === state.web?.title && prior.web?.pinned === state.web?.pinned &&
          prior.web?.archived === state.web?.archived &&
          JSON.stringify(prior.web?.attentionLabel ?? null) === JSON.stringify(state.web?.attentionLabel ?? null))
        return current;
      const updated: AgySession = {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, web: state.web,
        running: state.busy, needsApproval, updatedAt: prior?.updatedAt ?? new Date().toISOString(),
      };
      return prior ? current.map(row => row.sessionId === state.sessionId ? updated : row) : [updated, ...current];
    });
  }, []);

  const updateLocalProjectGroups = useCallback((updater: (prev: AgyProjectGroup[]) => AgyProjectGroup[]) => {
    setLocalProjectGroups(prev => {
      const next = updater(prev);
      saveSidebarValue(owner, 'project-groups', next);
      return next;
    });
  }, [owner]);

  const sessionCreated = useCallback((state: AgySnapshot, targetGroupId?: string) => {
    updateSession(state);
    if (targetGroupId) {
      updateLocalProjectGroups(prev => prev.map(grp => grp.id === targetGroupId
        ? { ...grp, sessionIds: [state.sessionId, ...grp.sessionIds.filter(id => id !== state.sessionId)] }
        : { ...grp, sessionIds: grp.sessionIds.filter(id => id !== state.sessionId) }));
      setNodeExpanded(projectGroupNodeId(targetGroupId), true);
      void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'move', id: targetGroupId, sessionIds: [state.sessionId] })
        .then(res => setCollections(res.collections))
        .catch(() => {});
    }
    setArchived(false);
    setStatusFilter('all');
    setQuery('');
    setDialog(null);
    setMobile(false);
    const { projectId: pid, sourceId: sid } = routeRef.current;
    navigate(agySessionUrl(state.sessionId), Boolean(pid || sid));
    void readList();
  }, [navigate, readList, setNodeExpanded, updateLocalProjectGroups, updateSession]);

  const sessionReplaced = useCallback((oldId: string, state: AgySnapshot) => {
    requestId.current++;
    const nextRow: AgySession = {
      sessionId: state.sessionId,
      cwd: state.cwd,
      title: state.title,
      web: state.web,
      running: state.busy,
      needsApproval: Boolean(state.permissions?.length || hasPendingAgyQuestion(state.messages, state.busy)),
      updatedAt: new Date().toISOString(),
    };
    setRows(current => {
      if (!current) return [nextRow];
      const hasOld = current.some(row => row.sessionId === oldId);
      if (hasOld) return current.map(row => row.sessionId === oldId ? nextRow : row);
      return [nextRow, ...current];
    });
    setCollections(prev => prev.map(folder =>
      folder.sessionIds.includes(oldId)
        ? { ...folder, sessionIds: folder.sessionIds.map(sid => sid === oldId ? state.sessionId : sid) }
        : folder,
    ));
    updateLocalProjectGroups(prev => prev.some(g => g.sessionIds.includes(oldId))
      ? prev.map(g => g.sessionIds.includes(oldId)
          ? { ...g, sessionIds: g.sessionIds.map(sid => sid === oldId ? state.sessionId : sid) }
          : g)
      : prev);
    setConversationOrder(prev => {
      let touched = false;
      const next: Record<string, string[]> = {};
      for (const [k, ids] of Object.entries(prev)) {
        if (ids.includes(oldId)) {
          touched = true;
          next[k] = ids.map(sid => sid === oldId ? state.sessionId : sid);
        } else {
          next[k] = ids;
        }
      }
      if (touched) saveSidebarValue(owner, 'conversation-order', next);
      return touched ? next : prev;
    });
    retainedLru.current = [state.sessionId, ...retainedLru.current.filter(item => item !== oldId && item !== state.sessionId)];
    setRetainedIds(prev => prev.includes(oldId)
      ? prev.map(item => item === oldId ? state.sessionId : item)
      : [...prev.filter(item => item !== state.sessionId), state.sessionId]);
    setSelectedIds(prev => {
      if (!prev.has(oldId)) return prev;
      const next = new Set(prev);
      next.delete(oldId);
      next.add(state.sessionId);
      return next;
    });
    setMobile(false);
    navigate(agySessionUrl(state.sessionId), true);
    void readList();
  }, [navigate, owner, readList, updateLocalProjectGroups]);

  const sessionDeleted = useCallback((id: string) => {
    requestId.current++;
    setRows(current => current?.filter(row => row.sessionId !== id) ?? current);
    updateLocalProjectGroups(prev => prev.some(g => g.sessionIds.includes(id))
      ? prev.map(g => ({ ...g, sessionIds: g.sessionIds.filter(sid => sid !== id) }))
      : prev);
    setRetainedIds(prev => prev.filter(item => item !== id));
    setSelectedIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    if (routeRef.current.active === id) navigate('/agy', true);
    void readList();
  }, [navigate, readList, updateLocalProjectGroups]);

  const updateMetadata = useCallback(async (sessionId: string, patch: Record<string, unknown>) => {
    const res = await agyRequest<{ web?: AgySession['web'] }>(agySessionPath(sessionId, 'metadata'), patch);
    setRows(current => current?.map(row => row.sessionId === sessionId ? { ...row, web: res.web ?? { ...row.web, ...patch } } : row) ?? current);
  }, []);

  const collabFilter = useCollabSidebarFilter('agy', tabActive);
  const term = query.trim().toLocaleLowerCase();
  const rawBaseMatches = useMemo(() => (rows ?? []).filter(row => Boolean(row.web?.archived) === archived && (
    !term || [row.web?.title ?? row.title, row.cwd, row.web?.attentionLabel?.text ?? ''].some(value => value.toLocaleLowerCase().includes(term))
  )), [rows, archived, term]);

  const collabWorkerCount = useMemo(
    () => rawBaseMatches.filter(row => {
      const meta = collabFilter.linkedMap[row.sessionId];
      return Boolean(meta && !meta.isLead);
    }).length,
    [rawBaseMatches, collabFilter.linkedMap],
  );

  const baseMatches = useMemo(
    () => rawBaseMatches.filter(row => !collabFilter.shouldHide(row.sessionId, Boolean(row.needsApproval), row.sessionId === active)),
    [rawBaseMatches, collabFilter.shouldHide, active],
  );

  const statusCounts = useMemo(() => {
    let running = 0;
    let pinned = 0;
    let attention = 0;
    for (const row of baseMatches) {
      if (row.running) running++;
      if (row.web?.pinned) pinned++;
      if (row.web?.attentionLabel || row.needsApproval) attention++;
    }
    return { all: baseMatches.length, running, pinned, attention };
  }, [baseMatches]);

  const matches = useMemo(() => {
    if (statusFilter === 'all') return baseMatches;
    if (statusFilter === 'running') return baseMatches.filter(row => Boolean(row.running));
    if (statusFilter === 'pinned') return baseMatches.filter(row => Boolean(row.web?.pinned));
    return baseMatches.filter(row => Boolean(row.web?.attentionLabel || row.needsApproval));
  }, [baseMatches, statusFilter]);

  const rawProjectsById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const effectiveProjects = useMemo(() => {
    const parentOf = new Map<string, string | undefined>();
    for (const p of projects) {
      const ov = projectParentOverrides[p.id];
      if (ov === ROOT_PARENT_SENTINEL) parentOf.set(p.id, undefined);
      else if (ov && ov !== p.id && rawProjectsById.has(ov)) parentOf.set(p.id, ov);
      else parentOf.set(p.id, p.parentId && rawProjectsById.has(p.parentId) ? p.parentId : undefined);
    }
    // Break any cycle safely so tree rendering always terminates
    return projects.map(p => {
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

  const effectiveProjectsById = useMemo(() => new Map(effectiveProjects.map(p => [p.id, p])), [effectiveProjects]);

  const effectiveProjectGroups = useMemo(() => {
    const serverById = new Map(collections.map(folder => [folder.id, folder]));
    const byId = new Map<string, AgyProjectGroup>();
    for (const folder of collections) {
      if (folder.projectId && effectiveProjectsById.has(folder.projectId)) {
        byId.set(folder.id, {
          id: folder.id,
          name: folder.name,
          projectId: folder.projectId,
          parentGroupId: folder.parentGroupId ?? null,
          color: folder.color ?? null,
          sessionIds: folder.sessionIds,
          createdAt: folder.createdAt || 0,
        });
      }
    }
    for (const local of localProjectGroups) {
      if (!effectiveProjectsById.has(local.projectId)) continue;
      const server = byId.get(local.id) ?? serverById.get(local.id);
      if (server) {
        byId.set(local.id, {
          id: local.id,
          name: local.name,
          projectId: local.projectId,
          parentGroupId: local.parentGroupId !== undefined ? local.parentGroupId : (server.parentGroupId ?? null),
          color: local.color ?? server.color ?? null,
          sessionIds: [...new Set([...local.sessionIds, ...server.sessionIds])],
          createdAt: server.createdAt || local.createdAt || 0,
        });
      } else {
        byId.set(local.id, local);
      }
    }
    // Enforce max 2 levels and same-project parent integrity
    const list = [...byId.values()].map(grp => {
      if (!grp.parentGroupId || grp.parentGroupId === grp.id) return grp.parentGroupId ? { ...grp, parentGroupId: null } : grp;
      const parent = byId.get(grp.parentGroupId);
      if (!parent || parent.projectId !== grp.projectId || parent.parentGroupId) {
        return { ...grp, parentGroupId: null };
      }
      return grp;
    });
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  }, [collections, localProjectGroups, effectiveProjectsById]);

  const effectiveProjectGroupIds = useMemo(
    () => new Set(effectiveProjectGroups.map(g => g.id)),
    [effectiveProjectGroups],
  );

  const topCollections = useMemo(
    () => collections.filter(folder =>
      !effectiveProjectGroupIds.has(folder.id) &&
      (!folder.projectId || !effectiveProjectsById.has(folder.projectId)),
    ),
    [collections, effectiveProjectGroupIds, effectiveProjectsById],
  );

  const projectGroupsByProject = useMemo(() => {
    const map = new Map<string, AgyProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const topGroupsByProject = useMemo(() => {
    const map = new Map<string, AgyProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (grp.parentGroupId) continue;
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const subgroupsByParent = useMemo(() => {
    const map = new Map<string, AgyProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (!grp.parentGroupId) continue;
      const list = map.get(grp.parentGroupId) ?? [];
      list.push(grp);
      map.set(grp.parentGroupId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const projectGroupById = useMemo(() => new Map(effectiveProjectGroups.map(g => [g.id, g])), [effectiveProjectGroups]);

  const projectGroupBySession = useMemo(() => {
    const map = new Map<string, AgyProjectGroup>();
    for (const grp of effectiveProjectGroups) {
      for (const sid of grp.sessionIds) map.set(sid, grp);
    }
    return map;
  }, [effectiveProjectGroups]);

  const collectionBySession = useMemo(() => {
    const map = new Map<string, AgyCollection>();
    for (const folder of topCollections) {
      for (const sid of folder.sessionIds) map.set(sid, folder);
    }
    return map;
  }, [topCollections]);

  const uncollected = useMemo(
    () => matches.filter(row => !collectionBySession.has(row.sessionId) && !projectGroupBySession.has(row.sessionId)),
    [matches, collectionBySession, projectGroupBySession],
  );
  const groups = useMemo(
    () => groupedSessions(uncollected, effectiveProjects, root, sessionProjectOverrides),
    [uncollected, effectiveProjects, root, sessionProjectOverrides],
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string | undefined, ConsoleProject[]>();
    for (const project of effectiveProjects) {
      const parent = project.parentId && effectiveProjectsById.has(project.parentId) ? project.parentId : undefined;
      const list = map.get(parent) ?? [];
      list.push(project);
      map.set(parent, list);
    }
    for (const [parent, list] of map.entries()) {
      map.set(parent, applyProjectOrder(projectOrder, list));
    }
    return map;
  }, [effectiveProjects, effectiveProjectsById, projectOrder]);

  const matchesById = useMemo(() => new Map(matches.map(row => [row.sessionId, row])), [matches]);

  const activity = useMemo(() => {
    const normalized = new Map<string, Array<{ running: boolean }>>();
    for (const [gid, list] of groups.entries()) {
      normalized.set(gid, list.map(item => ({ running: Boolean(item.running) })));
    }
    for (const grp of effectiveProjectGroups) {
      const target = normalized.get(grp.projectId) ?? [];
      for (const sid of grp.sessionIds) {
        const row = matchesById.get(sid);
        if (row) target.push({ running: Boolean(row.running) });
      }
      normalized.set(grp.projectId, target);
    }
    return projectActivity(effectiveProjects, normalized);
  }, [effectiveProjects, groups, effectiveProjectGroups, matchesById]);

  const isProjectAncestor = useCallback((possibleAncestorId: string, nodeId: string): boolean => {
    if (possibleAncestorId === nodeId) return true;
    const seen = new Set<string>();
    let cur = effectiveProjectsById.get(nodeId)?.parentId;
    while (cur && !seen.has(cur)) {
      if (cur === possibleAncestorId) return true;
      seen.add(cur);
      cur = effectiveProjectsById.get(cur)?.parentId;
    }
    return false;
  }, [effectiveProjectsById]);

  const setProjectParent = useCallback((projectIdToMove: string, targetParentId: string | undefined, reset = false) => {
    if (!reset && targetParentId && isProjectAncestor(projectIdToMove, targetParentId)) return;
    setProjectParentOverrides(prev => {
      const next = { ...prev };
      const nativeParent = rawProjectsById.get(projectIdToMove)?.parentId;
      if (reset || targetParentId === nativeParent) {
        delete next[projectIdToMove];
      } else {
        next[projectIdToMove] = targetParentId ?? ROOT_PARENT_SENTINEL;
      }
      saveSidebarValue(owner, 'project-parent-map', next);
      return next;
    });
    if (targetParentId) setNodeExpanded(targetParentId, true);
  }, [isProjectAncestor, rawProjectsById, owner, setNodeExpanded]);

  const createProjectGroup = useCallback((targetProjectId: string, name: string, color: string | null, parentGroupId?: string | null) => {
    const id = 'grp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const createdAt = Date.now();
    const safeParent = parentGroupId && !projectGroupById.get(parentGroupId)?.parentGroupId ? parentGroupId : null;
    const created: AgyProjectGroup = { id, name, projectId: targetProjectId, parentGroupId: safeParent, color, sessionIds: [], createdAt };
    updateLocalProjectGroups(prev => [...prev, created]);
    setNodeExpanded(targetProjectId, true);
    if (safeParent) setNodeExpanded(projectGroupNodeId(safeParent), true);
    setNodeExpanded(projectGroupNodeId(id), true);
    void agyRequest<{ collections: AgyCollection[] }>('/collections', {
      action: 'create', id, name, projectId: targetProjectId, parentGroupId: safeParent, color,
    }).then(res => setCollections(res.collections))
      .catch(() => { /* local group persists immediately even before backend restart */ });
  }, [projectGroupById, updateLocalProjectGroups, setNodeExpanded]);

  const renameProjectGroup = useCallback((groupId: string, name: string, color: string | null) => {
    updateLocalProjectGroups(prev => {
      if (prev.some(g => g.id === groupId)) {
        return prev.map(g => g.id === groupId ? { ...g, name, color } : g);
      }
      const existing = projectGroupById.get(groupId);
      if (!existing) return prev;
      return [...prev, { ...existing, name, color }];
    });
    void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'rename', id: groupId, name, color })
      .then(res => setCollections(res.collections))
      .catch(() => {});
  }, [projectGroupById, updateLocalProjectGroups]);

  const reparentProjectGroup = useCallback((groupId: string, targetProjectId: string, targetParentGroupId: string | null) => {
    const moving = projectGroupById.get(groupId);
    if (!moving) return;
    const childList = subgroupsByParent.get(groupId) ?? [];
    // Cannot nest a group that already has child subgroups (strictly max 2 levels), or nest into itself / a level-2 group.
    if (targetParentGroupId) {
      const targetParent = projectGroupById.get(targetParentGroupId);
      if (!targetParent || targetParent.id === groupId || targetParent.parentGroupId || childList.length > 0) return;
    }
    const nextProjectId = targetParentGroupId ? (projectGroupById.get(targetParentGroupId)?.projectId ?? targetProjectId) : targetProjectId;
    const childIds = new Set(childList.map(c => c.id));
    updateLocalProjectGroups(prev => {
      const hasMoving = prev.some(g => g.id === groupId);
      const base = hasMoving ? prev : [...prev, moving];
      return base.map(g => {
        if (g.id === groupId) return { ...g, projectId: nextProjectId, parentGroupId: targetParentGroupId };
        if (childIds.has(g.id)) return { ...g, projectId: nextProjectId };
        return g;
      });
    });
    setNodeExpanded(nextProjectId, true);
    if (targetParentGroupId) setNodeExpanded(projectGroupNodeId(targetParentGroupId), true);
    void agyRequest<{ collections: AgyCollection[] }>('/collections', {
      action: 'rename', id: groupId, name: moving.name, projectId: nextProjectId, parentGroupId: targetParentGroupId,
    }).then(res => setCollections(res.collections)).catch(() => {});
  }, [projectGroupById, subgroupsByParent, updateLocalProjectGroups, setNodeExpanded]);

  const dissolveProjectGroup = useCallback((groupId: string) => {
    // Promote any child subgroups safely to level-1 groups; conversations return to the project.
    updateLocalProjectGroups(prev => prev
      .filter(g => g.id !== groupId)
      .map(g => g.parentGroupId === groupId ? { ...g, parentGroupId: null } : g));
    void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'dissolve', id: groupId })
      .then(res => setCollections(res.collections))
      .catch(() => {});
  }, [updateLocalProjectGroups]);

  const removeSessionFromProjectGroup = useCallback((sessionId: string) => {
    const existing = projectGroupBySession.get(sessionId);
    updateLocalProjectGroups(prev => prev.some(g => g.sessionIds.includes(sessionId))
      ? prev.map(g => ({ ...g, sessionIds: g.sessionIds.filter(sid => sid !== sessionId) }))
      : prev);
    if (existing) {
      void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'remove-member', id: existing.id, sessionId })
        .then(res => setCollections(res.collections))
        .catch(() => {});
    }
  }, [projectGroupBySession, updateLocalProjectGroups]);

  const moveSessionToProjectGroup = useCallback((sessionId: string, group: AgyProjectGroup, insertRelative?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    const oldFolder = collectionBySession.get(sessionId);
    if (oldFolder) {
      void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'remove-member', id: oldFolder.id, sessionId })
        .then(res => setCollections(res.collections))
        .catch(() => {});
    }
    updateLocalProjectGroups(prev => {
      const stripped = prev.map(g => ({ ...g, sessionIds: g.sessionIds.filter(sid => sid !== sessionId) }));
      if (stripped.some(g => g.id === group.id)) {
        return stripped.map(g => g.id === group.id ? { ...g, sessionIds: [sessionId, ...g.sessionIds] } : g);
      }
      return [...stripped, { ...group, sessionIds: [sessionId, ...group.sessionIds.filter(sid => sid !== sessionId)] }];
    });
    setSessionProjectOverrides(prev => {
      if (prev[sessionId] === group.projectId) return prev;
      const next = { ...prev, [sessionId]: group.projectId };
      saveSidebarValue(owner, 'session-project-map', next);
      return next;
    });
    setNodeExpanded(group.projectId, true);
    setNodeExpanded(projectGroupNodeId(group.id), true);
    const nodeKey = projectGroupNodeId(group.id);
    if (insertRelative) {
      setConversationOrder(prev => {
        const base = insertRelative.siblingIds.filter(id => id !== sessionId);
        const idx = base.indexOf(insertRelative.targetId);
        if (idx >= 0) base.splice(idx + Number(insertRelative.after), 0, sessionId);
        else base.unshift(sessionId);
        const next = { ...prev, [nodeKey]: base };
        saveSidebarValue(owner, 'conversation-order', next);
        return next;
      });
    }
    void agyRequest<{ collections: AgyCollection[] }>('/collections', {
      action: 'move',
      id: group.id,
      name: group.name,
      projectId: group.projectId,
      parentGroupId: group.parentGroupId ?? null,
      color: group.color ?? null,
      sessionIds: [sessionId],
    }).then(res => setCollections(res.collections)).catch(() => {});
  }, [collectionBySession, owner, setNodeExpanded, updateLocalProjectGroups]);

  const archiveGroupSessions = useCallback(async (group: AgyProjectGroup) => {
    const childGroups = subgroupsByParent.get(group.id) ?? [];
    const allIds = [...new Set([...group.sessionIds, ...childGroups.flatMap(c => c.sessionIds)])];
    const ids = allIds.filter(sid => {
      const row = rows?.find(r => r.sessionId === sid);
      return row && !row.web?.archived;
    });
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      await agyRequest('/sessions/batch-metadata', { ids, archived: true, pinned: false });
      const idSet = new Set(ids);
      setRows(current => current?.map(row => idSet.has(row.sessionId)
        ? { ...row, web: { ...row.web, archived: true, pinned: false } } : row) ?? current);
    } catch (cause) {
      setError(cause);
    } finally {
      setBatchBusy(false);
    }
  }, [rows, batchBusy, subgroupsByParent]);

  const assignSessionToProject = useCallback((sessionId: string, targetProjectId: string | null, insertRelative?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    removeSessionFromProjectGroup(sessionId);
    const oldFolder = collectionBySession.get(sessionId);
    if (oldFolder) {
      void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'remove-member', id: oldFolder.id, sessionId })
        .then(res => setCollections(res.collections))
        .catch(() => {});
    }
    setSessionProjectOverrides(prev => {
      const next = { ...prev };
      if (targetProjectId) next[sessionId] = targetProjectId;
      else delete next[sessionId];
      saveSidebarValue(owner, 'session-project-map', next);
      return next;
    });
    setRows(current => current?.map(row => row.sessionId === sessionId
      ? { ...row, web: { ...row.web, projectId: targetProjectId } }
      : row) ?? current);
    void updateMetadata(sessionId, { projectId: targetProjectId }).catch(() => { /* local override already applied */ });
    if (targetProjectId) {
      setNodeExpanded(targetProjectId, true);
      setConversationOrder(prev => {
        const base = (insertRelative?.siblingIds ?? prev[targetProjectId] ?? []).filter(id => id !== sessionId);
        if (insertRelative) {
          const idx = base.indexOf(insertRelative.targetId);
          if (idx >= 0) base.splice(idx + Number(insertRelative.after), 0, sessionId);
          else base.unshift(sessionId);
        } else {
          base.unshift(sessionId);
        }
        const next = { ...prev, [targetProjectId]: base };
        saveSidebarValue(owner, 'conversation-order', next);
        return next;
      });
    }
  }, [removeSessionFromProjectGroup, collectionBySession, owner, updateMetadata, setNodeExpanded]);

  const moveSessionToCollection = useCallback((sessionId: string, folderId: string, insertRelative?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    removeSessionFromProjectGroup(sessionId);
    setNodeExpanded(collectionNodeId(folderId), true);
    if (insertRelative) {
      const key = collectionNodeId(folderId);
      setConversationOrder(prev => {
        const base = insertRelative.siblingIds.filter(id => id !== sessionId);
        const idx = base.indexOf(insertRelative.targetId);
        if (idx >= 0) base.splice(idx + Number(insertRelative.after), 0, sessionId);
        else base.unshift(sessionId);
        const next = { ...prev, [key]: base };
        saveSidebarValue(owner, 'conversation-order', next);
        return next;
      });
    }
    void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'move', id: folderId, sessionIds: [sessionId] })
      .then(res => setCollections(res.collections))
      .catch(setError);
  }, [removeSessionFromProjectGroup, owner, setNodeExpanded]);

  const sortGroupSessions = useCallback((groupKey: string, list: AgySession[]) => {
    const saved = conversationOrder[groupKey] ?? [];
    const base = [...list].sort((a, b) =>
      Number(!!b.web?.pinned) - Number(!!a.web?.pinned) ||
      (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const ordered = saved.length
      ? applyProjectOrder(saved, base.map(s => ({ ...s, id: s.sessionId }))).map(({ id: _id, ...rest }) => rest as AgySession)
      : base;
    return runningFirst(ordered.map(s => ({ ...s, running: Boolean(s.running) })));
  }, [conversationOrder]);

  const reorderConversation = useCallback((groupKey: string, currentIds: string[], id: string, target: string, after: boolean) => {
    const nextIds = moveSidebarItem(currentIds, id, target, after);
    setConversationOrder(prev => {
      const next = { ...prev, [groupKey]: nextIds };
      saveSidebarValue(owner, 'conversation-order', next);
      return next;
    });
  }, [owner]);

  const reorderProjects = useCallback((siblings: ConsoleProject[], id: string, target: string, after: boolean) => {
    const ids = siblings.map(p => p.id);
    const list = ids.includes(id) ? ids : [...ids, id];
    const reordered = moveSidebarItem(list, id, target, after);
    setProjectOrder(prev => {
      const rest = prev.filter(item => !reordered.includes(item));
      const next = [...reordered, ...rest];
      saveSidebarValue(owner, 'project-order', next);
      return next;
    });
  }, [owner]);

  const projectVisible = useCallback((project: ConsoleProject): boolean => {
    if ((activity.get(project.id)?.total ?? 0) > 0) return true;
    if (statusFilter !== 'all') return (childrenByParent.get(project.id) ?? []).some(projectVisible);
    if (!archived && (!term || [project.name, project.path].some(v => v.toLocaleLowerCase().includes(term))
      || (projectGroupsByProject.get(project.id) ?? []).some(g => g.name.toLocaleLowerCase().includes(term)))) return true;
    return (childrenByParent.get(project.id) ?? []).some(projectVisible);
  }, [activity, statusFilter, archived, term, childrenByParent, projectGroupsByProject]);

  const rootProjects = (childrenByParent.get(undefined) ?? []).filter(projectVisible);
  const registeredProjects = useMemo(() => new Set(projects.map(p => p.id)), [projects]);
  const standalone = [...groups].filter(([group]) => !registeredProjects.has(group));

  const projectTarget = projectId && root ? projects.find(project => project.id === projectId) : undefined;
  const sessionProject = dialog?.kind === 'session' ? dialog.project : projectTarget;

  const newMenu = () => <SidebarNewMenu onProject={() => setDialog({ kind: 'project' })}
    onSession={() => setDialog({ kind: 'session' })} />;

  function toggleSelect(sessionId: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  }

  async function batchArchive(targetArchived: boolean) {
    const ids = [...selectedIds];
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      await agyRequest('/sessions/batch-metadata', { ids, archived: targetArchived, ...(targetArchived ? { pinned: false } : {}) });
      setRows(current => current?.map(row => selectedIds.has(row.sessionId)
        ? { ...row, web: { ...row.web, archived: targetArchived, ...(targetArchived ? { pinned: false } : {}) } } : row) ?? current);
      setSelectedIds(new Set());
      setSelecting(false);
    } catch (cause) {
      setError(cause);
    } finally {
      setBatchBusy(false);
    }
  }

  const canStartRowDrag = (event: DragEvent) => {
    const child = (event.target as HTMLElement).closest('button, input');
    return !child || child.matches('.conversation-link, .project-folder-toggle');
  };

  function renderSession(session: AgySession, groupKey: string, siblingIds: string[]) {
    const href = agySessionUrl(session.sessionId);
    const title = session.web?.title || session.title;
    const label = session.needsApproval ? t('sessions.needsYou') : session.running ? t('sessions.running')
      : fmtRelative(lang, t, session.updatedAt ? Date.parse(session.updatedAt) : null);
    const attention = session.web?.attentionLabel;
    const checked = selectedIds.has(session.sessionId);
    const menuOpen = sessionMenu?.session.sessionId === session.sessionId;
    const dropPos = dropTarget?.kind === 'session' && dropTarget.id === session.sessionId ? dropTarget.position : undefined;
    const dragProps = selecting ? {} : {
      draggable: true,
      'data-drop': dropPos,
      onDragStart: (event: DragEvent) => {
        if (!canStartRowDrag(event)) { event.preventDefault(); return; }
        dragItem.current = { kind: 'session', id: session.sessionId, groupKey };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', session.sessionId);
      },
      onDragOver: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur || cur.kind !== 'session' || cur.id === session.sessionId) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const rect = event.currentTarget.getBoundingClientRect();
        const position: 'before' | 'after' = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
        setDropTarget(prev => prev?.kind === 'session' && prev.id === session.sessionId && prev.position === position
          ? prev : { kind: 'session', id: session.sessionId, position });
      },
      onDragLeave: (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropTarget(prev => prev?.kind === 'session' && prev.id === session.sessionId ? null : prev);
      },
      onDrop: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur || cur.kind !== 'session' || cur.id === session.sessionId) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= rect.top + rect.height / 2;
        if (cur.groupKey === groupKey) {
          reorderConversation(groupKey, siblingIds, cur.id, session.sessionId, after);
        } else if (groupKey.startsWith('agy-pgroup-')) {
          const gid = groupKey.slice('agy-pgroup-'.length);
          const targetGrp = projectGroupById.get(gid);
          if (targetGrp) moveSessionToProjectGroup(cur.id, targetGrp, { targetId: session.sessionId, after, siblingIds });
        } else if (registeredProjects.has(groupKey)) {
          assignSessionToProject(cur.id, groupKey, { targetId: session.sessionId, after, siblingIds });
        } else if (groupKey.startsWith('agy-collection-')) {
          const folderId = groupKey.slice('agy-collection-'.length);
          moveSessionToCollection(cur.id, folderId, { targetId: session.sessionId, after, siblingIds });
        } else {
          assignSessionToProject(cur.id, null);
        }
        clearDrag();
      },
      onDragEnd: clearDrag,
    };
    return <div key={session.sessionId} className="agy-session-row" data-running={session.running ? 'true' : 'false'}
      data-menu-open={menuOpen ? 'true' : 'false'} {...dragProps}
      onContextMenu={event => {
        event.preventDefault();
        setSessionMenu({ session, x: event.clientX, y: event.clientY });
      }}>
      {selecting ? <input type="checkbox" className="agy-select-box" checked={checked} aria-label={title}
        onChange={() => toggleSelect(session.sessionId)} /> : null}
      <a className="session-item conversation-link agy-conv-link" href={href}
        aria-current={active === session.sessionId ? 'true' : undefined} title={title}
        onPointerEnter={() => {
          if (selecting || active === session.sessionId) return;
          if (hoverPrefetchTimer.current !== null) window.clearTimeout(hoverPrefetchTimer.current);
          hoverPrefetchTimer.current = window.setTimeout(() => {
            hoverPrefetchTimer.current = null;
            prefetchAgySession(session.sessionId);
          }, 90);
        }}
        onPointerLeave={() => {
          if (hoverPrefetchTimer.current !== null) {
            window.clearTimeout(hoverPrefetchTimer.current);
            hoverPrefetchTimer.current = null;
          }
        }}
        onPointerDown={event => {
          if (selecting || event.button !== 0 || active === session.sessionId) return;
          prefetchAgySession(session.sessionId);
        }}
        onClick={event => {
          if (selecting) { event.preventDefault(); toggleSelect(session.sessionId); return; }
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          event.preventDefault(); setMobile(false); navigate(href);
        }}>
        <span className="agy-conv-icon" aria-hidden="true">
          {session.running ? <span className="spinner" />
            : session.web?.pinned ? <Icon name="bookmark" size={13} />
              : <Icon name="message" size={13} />}
        </span>
        <span className="agy-conv-text">
          <span className="agy-conv-title">{title}</span>
          {attention ? <span className="agy-attention-badge" title={[attention.emoji, attention.text].filter(Boolean).join(' ')}>
            <span>{attention.emoji}</span>{attention.text ? <small>{attention.text}</small> : null}
          </span> : null}
        </span>
        <span className="agy-conv-time">{label}</span>
      </a>
      {!selecting ? <button type="button" className="btn ghost icon small agy-row-more"
        aria-label={t('session.actions')} title={t('session.actions')}
        onClick={event => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setSessionMenu({ session, x: rect.right, y: rect.bottom });
        }}><Icon name="more" size={14} /></button> : null}
    </div>;
  }

  function renderProjectGroup(grp: AgyProjectGroup, project: ConsoleProject, level: 1 | 2): ReactNode {
    const nodeKey = projectGroupNodeId(grp.id);
    const groupSessions = sortGroupSessions(
      nodeKey,
      grp.sessionIds.map(sid => matchesById.get(sid)).filter((item): item is AgySession => Boolean(item)),
    );
    const childGroups = level === 1 ? (subgroupsByParent.get(grp.id) ?? []) : [];
    const childMatchSessions = childGroups.flatMap(c =>
      c.sessionIds.map(sid => matchesById.get(sid)).filter((item): item is AgySession => Boolean(item)),
    );
    const totalCount = groupSessions.length + childMatchSessions.length;
    const runningCount = groupSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0)
      + childMatchSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0);
    const needsAttention = groupSessions.some(s => s.needsApproval) || childMatchSessions.some(s => s.needsApproval);
    const nameMatchesTerm = Boolean(term && !archived && statusFilter === 'all' && (
      grp.name.toLocaleLowerCase().includes(term)
      || childGroups.some(c => c.name.toLocaleLowerCase().includes(term))
    ));
    const filteredOut = (statusFilter !== 'all' || archived || Boolean(term)) && totalCount === 0 && !nameMatchesTerm;
    if (filteredOut) return null;
    const expanded = expansion[nodeKey] !== false;
    const siblingIds = groupSessions.map(s => s.sessionId);
    const colorHex = (grp.color && GROUP_COLOR_HEX[grp.color]) || '#94a3b8';
    const menuOpen = groupMenu?.group.id === grp.id;
    const dropInside = dropTarget?.kind === 'group' && dropTarget.id === grp.id ? 'inside' : undefined;
    const canAcceptDraggedGroup = (cur: AgyDragItem | null) => {
      if (!cur || cur.kind !== 'group' || level !== 1 || cur.id === grp.id) return false;
      const draggedChildren = subgroupsByParent.get(cur.id) ?? [];
      return draggedChildren.length === 0;
    };
    return <div className={`agy-group-block${level === 2 ? ' agy-subgroup-block' : ''}`} key={grp.id}
      data-group-level={level} data-menu-open={menuOpen ? 'true' : 'false'}
      style={{ '--agy-group-color': colorHex } as CSSProperties}>
      <div className="agy-group-row" draggable data-drop={dropInside}
        onDragStart={event => {
          if (!canStartRowDrag(event)) { event.preventDefault(); return; }
          dragItem.current = { kind: 'group', id: grp.id, projectId: project.id };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', grp.id);
        }}
        onDragOver={event => {
          const cur = dragItem.current;
          if (!cur) return;
          if (cur.kind !== 'session' && !canAcceptDraggedGroup(cur)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropTarget(prev => prev?.kind === 'group' && prev.id === grp.id ? prev : { kind: 'group', id: grp.id, position: 'inside' });
        }}
        onDragLeave={event => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget(prev => prev?.kind === 'group' && prev.id === grp.id ? null : prev);
        }}
        onDrop={event => {
          const cur = dragItem.current;
          if (!cur) return;
          event.preventDefault();
          if (cur.kind === 'session') {
            moveSessionToProjectGroup(cur.id, grp);
          } else if (canAcceptDraggedGroup(cur)) {
            reparentProjectGroup(cur.id, project.id, grp.id);
          }
          clearDrag();
        }}
        onDragEnd={clearDrag}
        onContextMenu={event => {
          event.preventDefault();
          setGroupMenu({ group: grp, project, x: event.clientX, y: event.clientY });
        }}>
        <button type="button" className="btn ghost agy-group-toggle project-folder-toggle" aria-expanded={expanded}
          title={`${project.name} / ${grp.name}`} onClick={() => setNodeExpanded(nodeKey, !expanded)}>
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={11} />
          <span className="agy-group-dot" style={{ background: colorHex }} aria-hidden="true" />
          <Icon name="layers" size={12} />
          <span className="agy-group-title">{grp.name}</span>
          <span className="agy-folder-counts">
            {runningCount > 0 ? <span className="agy-folder-running"><span className="agy-live-dot" />{runningCount}</span> : null}
            {needsAttention ? <span className="agy-group-warn-dot" title={t('sessions.needsYou')} /> : null}
            <span className="agy-folder-total">{totalCount}</span>
          </span>
        </button>
        {!archived ? <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.newSession')} title={t('agy.group.newSession')}
          onClick={() => { setNodeExpanded(project.id, true); setNodeExpanded(nodeKey, true); setDialog({ kind: 'session', project, groupId: grp.id }); }}>
          <Icon name="plus" size={13} />
        </button> : null}
        <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.rename')} title={t('agy.group.rename')}
          onClick={event => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setGroupMenu({ group: grp, project, x: rect.right, y: rect.bottom });
          }}>
          <Icon name="more" size={13} />
        </button>
      </div>
      <div className="agy-group-sessions" hidden={!expanded}>
        {childGroups.map(child => renderProjectGroup(child, project, 2))}
        {(() => {
          const { visible, hidden } = sliceFolderSessions(nodeKey, groupSessions);
          return <>
            {visible.map(session => renderSession(session, nodeKey, siblingIds))}
            {hidden > 0 ? <button type="button" className="btn ghost small sidebar-more-btn"
              onClick={() => setExpandedLists(prev => ({ ...prev, [nodeKey]: true }))}>
              {t('sidebar.showMore', { count: hidden })}
            </button> : expandedLists[nodeKey] && groupSessions.length > FOLDER_SESSION_CAP && !query.trim() ? (
              <button type="button" className="btn ghost small sidebar-more-btn"
                onClick={() => setExpandedLists(prev => ({ ...prev, [nodeKey]: false }))}>
                {t('sidebar.showLess')}
              </button>
            ) : null}
          </>;
        })()}
        {!groupSessions.length && !childGroups.length && !archived && statusFilter === 'all' ? <p className="muted agy-group-empty">{t('agy.group.empty')}</p> : null}
      </div>
    </div>;
  }

  function renderProjectTree(project: ConsoleProject, siblings: ConsoleProject[], depth: number): ReactNode {
    const sessions = sortGroupSessions(project.id, groups.get(project.id) ?? []);
    const siblingIds = sessions.map(s => s.sessionId);
    const pGroups = topGroupsByProject.get(project.id) ?? [];
    const children = (childrenByParent.get(project.id) ?? []).filter(projectVisible);
    const expanded = expansion[project.id] !== false;
    const controls = 'agy-project-sessions-' + project.id;
    const stats = activity.get(project.id);
    const menuOpen = projectMenu?.project.id === project.id;
    const dropPos = dropTarget?.kind === 'project' && dropTarget.id === project.id ? dropTarget.position : undefined;
    const computeProjectDropPos = (event: DragEvent): 'before' | 'inside' | 'after' => {
      if (dragItem.current?.kind === 'session' || dragItem.current?.kind === 'group') return 'inside';
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
      if (ratio < 0.25) return 'before';
      if (ratio > 0.75) return 'after';
      return 'inside';
    };
    const dragProps = {
      draggable: true,
      'data-drop': dropPos,
      onDragStart: (event: DragEvent) => {
        if (!canStartRowDrag(event)) { event.preventDefault(); return; }
        dragItem.current = { kind: 'project', id: project.id };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', project.id);
      },
      onDragOver: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur) return;
        if (cur.kind === 'project' && (cur.id === project.id || isProjectAncestor(cur.id, project.id))) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const position = computeProjectDropPos(event);
        setDropTarget(prev => prev?.kind === 'project' && prev.id === project.id && prev.position === position
          ? prev : { kind: 'project', id: project.id, position });
      },
      onDragLeave: (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropTarget(prev => prev?.kind === 'project' && prev.id === project.id ? null : prev);
      },
      onDrop: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur) return;
        event.preventDefault();
        const position = computeProjectDropPos(event);
        if (cur.kind === 'session') {
          assignSessionToProject(cur.id, project.id);
        } else if (cur.kind === 'group') {
          reparentProjectGroup(cur.id, project.id, null);
        } else if (cur.kind === 'project' && cur.id !== project.id && !isProjectAncestor(cur.id, project.id)) {
          if (position === 'inside') {
            setProjectParent(cur.id, project.id);
          } else {
            const targetParent = project.parentId;
            setProjectParent(cur.id, targetParent);
            reorderProjects(siblings, cur.id, project.id, position === 'after');
          }
        }
        clearDrag();
      },
      onDragEnd: clearDrag,
    };
    return <section className="agy-session-group" key={project.id} data-tree-level={depth + 1}
      data-menu-open={menuOpen ? 'true' : 'false'} style={{ '--agy-depth': depth } as CSSProperties}>
      <div className="agy-project-row" {...dragProps}
        onContextMenu={event => {
          event.preventDefault();
          setProjectMenu({ project, x: event.clientX, y: event.clientY });
        }}>
        <button type="button" className="btn ghost agy-project-toggle project-folder-toggle" aria-expanded={expanded} aria-controls={controls}
          title={project.path} onClick={() => setNodeExpanded(project.id, !expanded)}>
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
          <Icon name="folder" size={14} />
          <span className="agy-folder-title">{project.name}</span>
          {stats ? <span className="agy-folder-counts">
            {stats.running > 0 ? <span className="agy-folder-running"><span className="agy-live-dot" />{stats.running}</span> : null}
            <span className="agy-folder-total">{stats.total}</span>
          </span> : null}
        </button>
        {!archived ? <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.newSessionInProject', { name: project.name })} title={t('agy.newSessionInProject', { name: project.name })}
          onClick={() => { setNodeExpanded(project.id, true); setDialog({ kind: 'session', project }); }}>
          <Icon name="plus" size={14} />
        </button> : null}
        <button type="button" className="btn ghost icon small agy-folder-icon-btn" aria-label={t('projects.manage')} title={t('projects.manage')}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setProjectMenu({ project, x: rect.right, y: rect.bottom });
          }}>
          <Icon name="more" size={14} />
        </button>
      </div>
      <div id={controls} className="agy-project-sessions" hidden={!expanded}>
        {pGroups.map(grp => renderProjectGroup(grp, project, 1))}
        {(() => {
          const { visible, hidden } = sliceFolderSessions(project.id, sessions);
          return <>
            {visible.map(session => renderSession(session, project.id, siblingIds))}
            {hidden > 0 ? <button type="button" className="btn ghost small sidebar-more-btn"
              onClick={() => setExpandedLists(prev => ({ ...prev, [project.id]: true }))}>
              {t('sidebar.showMore', { count: hidden })}
            </button> : expandedLists[project.id] && sessions.length > FOLDER_SESSION_CAP && !query.trim() ? (
              <button type="button" className="btn ghost small sidebar-more-btn"
                onClick={() => setExpandedLists(prev => ({ ...prev, [project.id]: false }))}>
                {t('sidebar.showLess')}
              </button>
            ) : null}
          </>;
        })()}
        {children.map(child => renderProjectTree(child, children, depth + 1))}
        {rows && !pGroups.length && !sessions.length && !children.length ? <p className="muted agy-project-empty">{t('projects.empty')}</p> : null}
      </div>
    </section>;
  }

  const toggleMobile = useCallback(() => {
    if (window.matchMedia('(max-width:860px)').matches) setMobile(value => !value);
    else setSidebar(value => !value);
  }, []);

  const projectBySessionId = useMemo(() => {
    const map = new Map<string, ConsoleProject>();
    if (!rows || !root || !effectiveProjects.length) return map;
    const byDepth = [...effectiveProjects].sort((a, b) => b.path.length - a.path.length);
    for (const row of rows) {
      const explicit = row.web?.projectId ?? sessionProjectOverrides[row.sessionId];
      if (explicit && effectiveProjectsById.has(explicit)) {
        map.set(row.sessionId, effectiveProjectsById.get(explicit)!);
        continue;
      }
      const rel = relativeWorkspacePath(root, row.cwd);
      if (rel === null) continue;
      const found = byDepth.find(p => rel === p.path || rel.startsWith(p.path + '/'));
      if (found) map.set(row.sessionId, found);
    }
    return map;
  }, [rows, effectiveProjects, effectiveProjectsById, root, sessionProjectOverrides]);

  return <main className={`console agy-console${sidebar ? '' : ' sidebar-collapsed'}`}
    style={{ '--session-sidebar-width': `${panel.width}px`, '--session-sidebar-min': `${panel.min}px` } as CSSProperties}>
    {mobile ? <div className="scrim" onClick={() => setMobile(false)} /> : null}
    <aside id="agy-sidebar" className={`sidebar${mobile ? ' open' : ''}`} aria-label={t('sessions.title')}>
      <div className="sidebar-head">
        <div className="agy-sidebar-top session-sidebar-toolbar" ref={panel.toolbarRef}>
          <div className="seg agy-session-filter" role="group" aria-label={t('sessions.title')}>
            <button type="button" aria-pressed={!archived} onClick={() => { setArchived(false); setSelectedIds(new Set()); }}>{t('sessions.active')}</button>
            <button type="button" aria-pressed={archived} onClick={() => { setArchived(true); setSelectedIds(new Set()); }}>{t('sessions.archived')}</button>
          </div>
          {newMenu()}
          <button type="button" className="btn ghost icon small" aria-pressed={selecting}
            title={t(selecting ? 'agy.selectDone' : 'agy.selectMode')} aria-label={t(selecting ? 'agy.selectDone' : 'agy.selectMode')}
            onClick={() => { setSelecting(v => !v); setSelectedIds(new Set()); }}>
            <Icon name="listCheck" size={14} />
          </button>
          <button type="button" className="btn ghost icon small" title={t('projects.collapseAll')} aria-label={t('projects.collapseAll')}
            onClick={collapseAllGroups}><Icon name="compress" size={14} /></button>
          <button type="button" className="btn ghost icon small" title={t('common.refresh')} aria-label={t('common.refresh')}
            onClick={() => void readList(undefined, true)}><Icon name="refresh" size={14} /></button>
        </div>
        <div className="search"><Icon name="search" size={15} />
          <input type="search" value={query} aria-label={t('sessions.search')} placeholder={t('sessions.search')}
            onChange={event => setQuery(event.target.value)} /></div>
        <SidebarFilters filters={['all', 'running', 'pinned', 'attention']} counts={statusCounts}
          value={statusFilter} onChange={setStatusFilter} onLocate={active ? locateCurrentSession : undefined}
          collabDenoise={{ active: collabFilter.hideWorkers, count: collabWorkerCount, onToggle: collabFilter.toggleHideWorkers }} />
        {selecting && selectedIds.size > 0 ? <div className="agy-batch-bar">
          <button type="button" className="btn small" disabled={batchBusy}
            onClick={() => setDialog({ kind: 'collect', ids: [...selectedIds] })}>
            <Icon name="folder" size={13} />{t('collections.move')}
          </button>
          <button type="button" className="btn small" disabled={batchBusy}
            onClick={() => void batchArchive(!archived)}>
            <Icon name="archive" size={13} />{t(archived ? 'agy.batchUnarchive' : 'agy.batchArchive', { count: selectedIds.size })}
          </button>
        </div> : null}
        <ErrorAlert error={error} />
      </div>
      <div className="session-list">
        {!rows && !error ? <Spinner label={t('common.loading')} /> : null}
        {rows && !matches.length && !rootProjects.length ? <p className="empty">{t(term ? 'sessions.emptySearch' : 'sessions.empty')}</p> : null}
        {topCollections.map(folder => {
          const folderSessions = sortGroupSessions(
            collectionNodeId(folder.id),
            matches.filter(row => folder.sessionIds.includes(row.sessionId)),
          );
          if (!folderSessions.length && (archived || term || statusFilter !== 'all')) return null;
          const expanded = expansion[collectionNodeId(folder.id)] !== false;
          const siblingIds = folderSessions.map(s => s.sessionId);
          return <section className="agy-session-group" key={folder.id}>
            <div className="agy-project-row"
              data-drop={dropTarget?.kind === 'collection' && dropTarget.id === folder.id ? 'inside' : undefined}
              onDragOver={event => {
                if (dragItem.current?.kind !== 'session') return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDropTarget(prev => prev?.kind === 'collection' && prev.id === folder.id ? prev : { kind: 'collection', id: folder.id, position: 'inside' });
              }}
              onDragLeave={event => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                setDropTarget(prev => prev?.kind === 'collection' && prev.id === folder.id ? null : prev);
              }}
              onDrop={event => {
                const cur = dragItem.current;
                if (!cur || cur.kind !== 'session') return;
                event.preventDefault();
                moveSessionToCollection(cur.id, folder.id);
                clearDrag();
              }}
              onContextMenu={event => {
                event.preventDefault();
                setCollectionMenu({ folder, x: event.clientX, y: event.clientY });
              }}>
              <button type="button" className="btn ghost agy-project-toggle" aria-expanded={expanded}
                onClick={() => setNodeExpanded(collectionNodeId(folder.id), !expanded)}>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
                <Icon name="layers" size={15} />
                <span>{folder.name}</span>
              </button>
              <button type="button" className="btn ghost icon small agy-row-more"
                aria-label={t('collections.actionsNamed', { name: folder.name })} title={t('collections.actionsNamed', { name: folder.name })}
                onClick={event => {
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setCollectionMenu({ folder, x: rect.right, y: rect.bottom });
                }}><Icon name="more" size={14} /></button>
            </div>
            <div className="agy-project-sessions" hidden={!expanded}>
              {folderSessions.map(session => renderSession(session, collectionNodeId(folder.id), siblingIds))}
              {!folderSessions.length ? <p className="muted agy-project-empty">{t('projects.empty')}</p> : null}
            </div>
          </section>;
        })}
        {rootProjects.map(project => renderProjectTree(project, rootProjects, 0))}
        {standalone.map(([group, sessions]) => {
          const ordered = sortGroupSessions(group, sessions);
          const siblingIds = ordered.map(s => s.sessionId);
          return <section className="agy-session-group" key={group}>
            <h3 title={sessions[0]!.cwd}
              data-drop={dropTarget?.kind === 'standalone' && dropTarget.id === group ? 'inside' : undefined}
              onDragOver={event => {
                if (dragItem.current?.kind !== 'session') return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDropTarget(prev => prev?.kind === 'standalone' && prev.id === group ? prev : { kind: 'standalone', id: group, position: 'inside' });
              }}
              onDragLeave={event => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                setDropTarget(prev => prev?.kind === 'standalone' && prev.id === group ? null : prev);
              }}
              onDrop={event => {
                const cur = dragItem.current;
                if (!cur || cur.kind !== 'session') return;
                event.preventDefault();
                assignSessionToProject(cur.id, null);
                clearDrag();
              }}><Icon name="folder" size={15} />{group === root ? t('projects.otherSessions') : group}</h3>
            {ordered.map(session => renderSession(session, group, siblingIds))}
          </section>;
        })}
      </div>
      <div className="sidebar-foot agy-sidebar-foot">
        <div className="agy-sidebar-title">
          <span className="muted">{t('agy.engineName')} {version}</span><span className="spacer" />
          <button type="button" className="btn ghost small agy-account-btn" onClick={onAccount} title={email || t('agy.googleAccount')}>
            <Icon name="user" size={15} />
            <span className="agy-account-label">{email || t('agy.googleAccount')}</span>
          </button>
        </div>
      </div>
      <PanelResizer edge="right" controls="agy-sidebar" label={t('layout.resizeSessions')}
        width={panel.width} min={panel.min} max={panel.max} onChange={panel.setWidth} onReset={panel.reset} />
    </aside>
    <div className="conversation-stage agy-stage">
      {retainedIds.map(sid => {
        const current = sid === active;
        return <div key={sid} className="retained-conversation agy-retained" data-current={current ? 'true' : 'false'}
          aria-hidden={current ? undefined : true} inert={!current}>
          <AgySessionView id={sid} root={root} project={projectBySessionId.get(sid)} imagesAllowed={imagesAllowed}
            isCurrent={current} subscribed={tabActive && current} onChange={updateSession} onForked={sessionCreated}
            onReplaced={sessionReplaced} onDeleted={sessionDeleted} onGatewayError={onGatewayError} toggleSidebar={toggleMobile} />
        </div>;
      })}
      {!active ? (
      <section className="main">
        <header className="session-head">
          <button className="btn ghost icon small" type="button" aria-label={t('sessions.showSidebar')} onClick={toggleMobile}>
            <Icon name="panelLeft" /></button>
          <div className="titles"><h2>{t('agy.engineName')}</h2></div>
          <AgySecurityPresetButton onGatewayError={onGatewayError} />
        </header>
        <div className="center-page agy-empty">
          <div>
            <p className="muted">{t('session.pick')}</p>
            {newMenu()}
          </div>
        </div>
      </section>
      ) : null}
    </div>
    {sourceId && /^ses_[\w-]{1,40}$/.test(sourceId) ? <CodexHandoffDialog key={sourceId} sourceId={sourceId}
      onClose={() => navigate('/agy', true)} onCreated={sessionCreated} onGatewayError={onGatewayError} /> : null}
    {dialog?.kind === 'project' ? <AddProjectDialog parentProject={dialog.parent} onClose={() => setDialog(null)} onAdded={project => {
      setProjects(current => [...current.filter(item => item.id !== project.id), project]);
      setNodeExpanded(project.id, true);
      setArchived(false);
      setQuery('');
      setDialog(null);
    }} /> : null}
    {dialog?.kind === 'rename-project' ? <RenameProjectDialog project={dialog.project} onClose={() => setDialog(null)}
      onRenamed={updated => {
        setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
        setDialog(null);
      }} /> : null}
    {dialog?.kind === 'project-settings' ? <ProjectSettingsDialog project={dialog.project} onClose={() => setDialog(null)}
      onAddSubproject={() => setDialog({ kind: 'project', parent: dialog.project })}
      onRenamed={updated => {
        setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
      }}
      onRemoved={() => { setProjects(current => current.filter(item => item.id !== dialog.project.id)); setDialog(null); }} /> : null}
    {dialog?.kind === 'session' || (!dialog && projectTarget) ? <NewAgySession key={`${sessionProject?.id ?? 'new'}:${dialog?.kind === 'session' ? dialog.groupId ?? '' : ''}`} root={root} projects={projects}
      project={sessionProject} onClose={() => {
        setDialog(null);
        if (projectId) navigate(pathname ?? '/agy', true);
      }}
      onCreate={snap => sessionCreated(snap, dialog?.kind === 'session' ? dialog.groupId : undefined)} onError={onGatewayError} /> : null}
    {dialog?.kind === 'create-group' ? <AgyGroupDialog projectName={dialog.project.name}
      parentGroupName={dialog.parentGroup?.name}
      defaultColor={dialog.parentGroup?.color}
      onClose={() => setDialog(null)}
      onSave={({ name, color }) => createProjectGroup(dialog.project.id, name, color, dialog.parentGroup?.id ?? null)} /> : null}
    {dialog?.kind === 'rename-group' ? <AgyGroupDialog projectName={dialog.project.name}
      initial={{ name: dialog.group.name, color: dialog.group.color }}
      onClose={() => setDialog(null)}
      onSave={({ name, color }) => renameProjectGroup(dialog.group.id, name, color)} /> : null}
    {dialog?.kind === 'dissolve-group' ? <ConfirmDialog title={t('agy.group.dissolve')}
      message={t('agy.group.dissolveConfirm', { name: dialog.group.name })}
      confirmLabel={t('agy.group.dissolve')} danger onClose={() => setDialog(null)}
      onConfirm={async () => {
        dissolveProjectGroup(dialog.group.id);
        setDialog(null);
      }} /> : null}
    {dialog?.kind === 'attention' ? <AgyAttentionDialog current={dialog.session.web?.attentionLabel}
      onClose={() => setDialog(null)}
      onSave={async label => { await updateMetadata(dialog.session.sessionId, { attentionLabel: label }); }} /> : null}
    {dialog?.kind === 'collect' ? <AgyCollectionDialog collections={collections} sessionIds={dialog.ids}
      onClose={() => setDialog(null)}
      onSaved={(next, folderId) => {
        setCollections(next);
        if (folderId) setNodeExpanded(collectionNodeId(folderId), true);
        setSelecting(false);
        setSelectedIds(new Set());
      }} /> : null}
    {dialog?.kind === 'rename-collection' ? <AgyCollectionDialog collections={collections} sessionIds={[]} rename={dialog.folder}
      onClose={() => setDialog(null)} onSaved={next => setCollections(next)} /> : null}
    {dialog?.kind === 'dissolve-collection' ? <ConfirmDialog title={t('collections.dissolve')}
      message={t('collections.dissolveDescription', { name: dialog.folder.name })}
      confirmLabel={t('collections.dissolve')} danger onClose={() => setDialog(null)}
      onConfirm={async () => {
        const res = await agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'dissolve', id: dialog.folder.id });
        setCollections(res.collections);
        setDialog(null);
      }} /> : null}
    {dialog?.kind === 'rename-session' ? <Modal title={t('session.rename')} onClose={() => setDialog(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        if (renameBusy || !renameDraft.trim()) return;
        setRenameBusy(true);
        void updateMetadata(dialog.session.sessionId, { title: renameDraft.trim() })
          .then(() => setDialog(null))
          .catch(setError)
          .finally(() => setRenameBusy(false));
      }}>
        <input aria-label={t('session.rename')} value={renameDraft} maxLength={200} onChange={event => setRenameDraft(event.target.value)} autoFocus />
        <button className="btn primary" type="submit" disabled={renameBusy || !renameDraft.trim()}>{t('common.save')}</button>
      </form>
    </Modal> : null}
    {dialog?.kind === 'delete-session' ? <ConfirmDialog title={t('session.delete')}
      message={t('agy.deleteConfirm', { title: dialog.session.web?.title || dialog.session.title })}
      confirmLabel={t('common.delete')} danger onClose={() => setDialog(null)}
      onConfirm={async () => {
        await agyRequest(agySessionPath(dialog.session.sessionId, 'delete'), {});
        sessionDeleted(dialog.session.sessionId);
        setDialog(null);
      }} /> : null}
    {sessionMenu ? <ContextMenu x={sessionMenu.x} y={sessionMenu.y} label={t('session.actions')} onClose={() => setSessionMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setRenameDraft(target.web?.title || target.title);
        setDialog({ kind: 'rename-session', session: target });
      }}><Icon name="edit" size={14} />{t('session.rename')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        void updateMetadata(target.sessionId, { pinned: !target.web?.pinned }).catch(setError);
      }}><Icon name="bookmark" size={14} />{t(sessionMenu.session.web?.pinned ? 'agy.unpin' : 'agy.pin')}</button>
      <button type="button" role="menuitem" disabled={Boolean(sessionMenu.session.running)} onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        void agyRequest<AgySnapshot>(agySessionPath(target.sessionId, 'fork'), {})
          .then(sessionCreated).catch(setError);
      }}><Icon name="fork" size={14} />{t('session.fork')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setDialog({ kind: 'attention', session: target });
      }}><Icon name="sparkle" size={14} />{t('attention.title')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setDialog({ kind: 'collect', ids: [target.sessionId] });
      }}><Icon name="layers" size={14} />{t('collections.move')}</button>
      {projectGroupBySession.has(sessionMenu.session.sessionId) ? <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        removeSessionFromProjectGroup(target.sessionId);
      }}><Icon name="x" size={14} />{t('agy.group.removeMember')}</button> : null}
      {collectionBySession.has(sessionMenu.session.sessionId) ? <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        const folder = collectionBySession.get(target.sessionId)!;
        setSessionMenu(null);
        void agyRequest<{ collections: AgyCollection[] }>('/collections', { action: 'remove-member', id: folder.id, sessionId: target.sessionId })
          .then(res => setCollections(res.collections)).catch(setError);
      }}><Icon name="x" size={14} />{t('collections.removeMember')}</button> : null}
      {sessionMenu.session.web?.projectId || sessionProjectOverrides[sessionMenu.session.sessionId] ? <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        assignSessionToProject(target.sessionId, null);
      }}><Icon name="undo" size={14} />{t('agy.sessionResetProject')}</button> : null}
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        const nextArchived = !target.web?.archived;
        void updateMetadata(target.sessionId, { archived: nextArchived, ...(nextArchived ? { pinned: false } : {}) }).catch(setError);
      }}><Icon name="archive" size={14} />{t(sessionMenu.session.web?.archived ? 'session.unarchive' : 'session.archive')}</button>
      <button type="button" role="menuitem" className="danger-text" disabled={Boolean(sessionMenu.session.running)} onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setDialog({ kind: 'delete-session', session: target });
      }}><Icon name="trash" size={14} />{t('session.delete')}</button>
    </ContextMenu> : null}
    {projectMenu ? <ContextMenu x={projectMenu.x} y={projectMenu.y} label={t('projects.manage')} onClose={() => setProjectMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setNodeExpanded(project.id, true);
        setDialog({ kind: 'session', project });
      }}><Icon name="plus" size={14} />{t('agy.newSessionInProject', { name: projectMenu.project.name })}</button>
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setNodeExpanded(project.id, true);
        setDialog({ kind: 'create-group', project });
      }}><Icon name="layers" size={14} />{t('agy.group.create')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setDialog({ kind: 'project', parent: project });
      }}><Icon name="folderPlus" size={14} />{t('projects.addSubproject')}</button>
      {projectMenu.project.parentId ? <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setProjectParent(project.id, undefined);
      }}><Icon name="arrowUp" size={14} />{t('agy.projectMoveToRoot')}</button> : null}
      {projectParentOverrides[projectMenu.project.id] ? <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setProjectParent(project.id, undefined, true);
      }}><Icon name="undo" size={14} />{t('agy.projectResetParent')}</button> : null}
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setDialog({ kind: 'rename-project', project });
      }}><Icon name="edit" size={14} />{t('projects.rename')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setDialog({ kind: 'project-settings', project });
      }}><Icon name="sliders" size={14} />{t('projects.manage')}</button>
    </ContextMenu> : null}
    {groupMenu ? <ContextMenu x={groupMenu.x} y={groupMenu.y} label={groupMenu.group.name} onClose={() => setGroupMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const { group, project } = groupMenu;
        setGroupMenu(null);
        setNodeExpanded(project.id, true);
        setNodeExpanded(projectGroupNodeId(group.id), true);
        setDialog({ kind: 'session', project, groupId: group.id });
      }}><Icon name="plus" size={14} />{t('agy.group.newSession')}</button>
      {!groupMenu.group.parentGroupId ? <button type="button" role="menuitem" onClick={() => {
        const { group, project } = groupMenu;
        setGroupMenu(null);
        setNodeExpanded(project.id, true);
        setNodeExpanded(projectGroupNodeId(group.id), true);
        setDialog({ kind: 'create-group', project, parentGroup: group });
      }}><Icon name="layers" size={14} />{t('agy.group.createSub')}</button> : <button type="button" role="menuitem" onClick={() => {
        const { group, project } = groupMenu;
        setGroupMenu(null);
        reparentProjectGroup(group.id, project.id, null);
      }}><Icon name="arrowUp" size={14} />{t('agy.group.promote')}</button>}
      <button type="button" role="menuitem" onClick={() => {
        const { group, project } = groupMenu;
        setGroupMenu(null);
        setDialog({ kind: 'rename-group', group, project });
      }}><Icon name="edit" size={14} />{t('agy.group.rename')}</button>
      {[...groupMenu.group.sessionIds, ...(subgroupsByParent.get(groupMenu.group.id) ?? []).flatMap(c => c.sessionIds)].some(sid => {
        const r = rows?.find(item => item.sessionId === sid);
        return r && !r.web?.archived;
      }) ? <button type="button" role="menuitem" disabled={batchBusy} onClick={() => {
        const { group } = groupMenu;
        setGroupMenu(null);
        void archiveGroupSessions(group);
      }}><Icon name="archive" size={14} />{t('agy.group.archiveAll')}</button> : null}
      <button type="button" role="menuitem" className="danger-text" onClick={() => {
        const { group } = groupMenu;
        setGroupMenu(null);
        setDialog({ kind: 'dissolve-group', group });
      }}><Icon name="trash" size={14} />{t('agy.group.dissolve')}</button>
    </ContextMenu> : null}
    {collectionMenu ? <ContextMenu x={collectionMenu.x} y={collectionMenu.y} label={t('collections.title')} onClose={() => setCollectionMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const folder = collectionMenu.folder;
        setCollectionMenu(null);
        setDialog({ kind: 'rename-collection', folder });
      }}><Icon name="edit" size={14} />{t('collections.rename')}</button>
      <button type="button" role="menuitem" className="danger-text" onClick={() => {
        const folder = collectionMenu.folder;
        setCollectionMenu(null);
        setDialog({ kind: 'dissolve-collection', folder });
      }}><Icon name="trash" size={14} />{t('collections.dissolve')}</button>
    </ContextMenu> : null}
  </main>;
}
