import {
  useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
  type CSSProperties, type DragEvent, type ReactNode, type Ref,
} from 'react';
import type { ConsoleProject, DshIntegrationStatus } from '../../../shared/api.js';
import { get } from '../api';
import { useSignedInKey } from '../auth';
import { ContextMenu } from '../components/ContextMenu';
import { SidebarFilters, SidebarNewMenu } from '../components/SidebarActions';
import { PanelResizer } from '../components/PanelResizer';
import { usePanelWidth } from '../components/panelSizing';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../components/ui';
import { fmtRelative } from '../format';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { useLocation, useNavigate } from '../router';
import { AGY_GROUP_COLORS, AgyAttentionDialog, AgyGroupDialog } from './agy/AgyOrgDialogs';
import { relativeWorkspacePath } from './agy/api';
import { AddProjectDialog, ProjectSettingsDialog, RenameProjectDialog } from './console/ProjectDialogs';
import { applyProjectNameOverrides, subscribeProjectRename } from './console/projectRename';
import { useLocalAttentionLabels } from './console/localAttentionLabels';
import {
  applyProjectOrder, moveSidebarItem, projectActivity, readConversationOrder, readExpansion,
  readProjectIds, readSidebarValue, runningFirst, saveSidebarValue,
} from './console/sidebarState';
import { DshFileLinks } from './DshFileLinks';
import { openDshControl, type DshControl } from './dshControls';
import { syncDshIframeTheme } from './dshTheme';
import { dshFolder } from './dshFolders';
import './agy/agy.css';

function dshSessionId(path: string) {
  return /^\/dsh\/s\/([\w-]{1,200})$/.exec(path)?.[1] ?? null;
}

export type DshPageHandle = { openControl: (control: DshControl) => Promise<void> };

interface DshCatalogSession {
  id: string;
  title: string;
  cwd: string;
  workspaceId: string | null;
  updatedAt: number;
  running: boolean;
  blank: boolean;
  archived: boolean;
  pinned: boolean;
}

interface DshProjectGroup {
  id: string;
  name: string;
  projectId: string;
  parentGroupId?: string | null;
  color?: string | null;
  sessionIds: string[];
  createdAt: number;
}

type DshStatusFilter = 'all' | 'running' | 'pinned' | 'attention';
type DshDragItem =
  | { kind: 'project'; id: string }
  | { kind: 'group'; id: string; projectId: string }
  | { kind: 'session'; id: string; groupKey: string };
type DshDropTarget = {
  kind: 'project' | 'session' | 'group' | 'standalone';
  id: string;
  position: 'before' | 'inside' | 'after';
};

type DshDialog =
  | { kind: 'project'; parent?: ConsoleProject }
  | { kind: 'project-settings' | 'rename-project'; project: ConsoleProject }
  | { kind: 'rename-session'; session: DshCatalogSession }
  | { kind: 'attention'; session: DshCatalogSession }
  | { kind: 'create-group'; project: ConsoleProject; parentGroup?: DshProjectGroup }
  | { kind: 'rename-group'; group: DshProjectGroup; project: ConsoleProject }
  | { kind: 'dissolve-group'; group: DshProjectGroup };

const ROOT_PARENT_SENTINEL = '__root__';
const projectGroupNodeId = (id: string) => 'dsh-pgroup-' + id;

const GROUP_COLOR_HEX: Record<string, string> = Object.fromEntries(
  AGY_GROUP_COLORS.filter(c => c.id !== null).map(c => [c.id!, c.hex]),
);

function readStringMap(owner: string, area: string): Record<string, string> {
  const raw = readSidebarValue<unknown>(owner, area, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([k, v]) => k.length <= 120 && typeof v === 'string' && v.length > 0 && v.length <= 120)
      .slice(0, 5000),
  );
}

function readDshProjectGroups(owner: string): DshProjectGroup[] {
  const raw = readSidebarValue<unknown>(owner, 'project-groups', []);
  if (!Array.isArray(raw)) return [];
  const out: DshProjectGroup[] = [];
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

function groupDshSessions(
  rows: DshCatalogSession[],
  projects: ConsoleProject[],
  root: string | null,
  sessionProjectOverrides: Record<string, string>,
) {
  const groups = new Map<string, DshCatalogSession[]>();
  const projectIds = new Set(projects.map(p => p.id));
  const byDepth = [...projects].sort((a, b) => b.path.length - a.path.length);
  for (const row of rows) {
    const explicit = sessionProjectOverrides[row.id];
    let group: string;
    if (explicit && projectIds.has(explicit)) {
      group = explicit;
    } else {
      const relative = root && row.cwd ? relativeWorkspacePath(root, row.cwd) : null;
      const project = relative === null ? undefined : byDepth.find(item => relative === item.path || relative.startsWith(item.path + '/'));
      group = project?.id ?? (row.cwd || root || 'other');
    }
    const list = groups.get(group);
    if (list) list.push(row);
    else groups.set(group, [row]);
  }
  return groups;
}

export function DshPage({ active, ref }: { active: boolean; ref?: Ref<DshPageHandle> }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [path, queryString] = location.split('?');
  const session = dshSessionId(path ?? '');
  const projectIdParam = new URLSearchParams(queryString).get('project');
  const key = useSignedInKey();
  const owner = `dsh.${key?.id ?? 'default'}`;
  const localAttention = useLocalAttentionLabels(owner);
  const panel = usePanelWidth('sessions');

  const [status, setStatus] = useState<DshIntegrationStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [bridge, setBridge] = useState(false);
  const [catalogReady, setCatalogReady] = useState(false);
  const [bridgeDelayed, setBridgeDelayed] = useState(false);
  const [openingProject, setOpeningProject] = useState(false);
  const [notice, setNotice] = useState<'missingSession' | 'projectError' | 'controlsUnavailable' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [rows, setRows] = useState<DshCatalogSession[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(session);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [statusFilter, setStatusFilter] = useState<DshStatusFilter>('all');
  const [mobile, setMobile] = useState(false);
  const [sidebar, setSidebar] = useState(() => {
    try { return localStorage.getItem('codexweb.dsh.sidebar.collapsed') !== 'true'; } catch { return true; }
  });
  const [showNativeSidebar, setShowNativeSidebar] = useState(false);

  const [expansion, setExpansion] = useState<Record<string, boolean>>(() => readExpansion(owner));
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readProjectIds(owner, 'project-order'));
  const [conversationOrder, setConversationOrder] = useState<Record<string, string[]>>(() => readConversationOrder(owner));
  const [projectParentOverrides, setProjectParentOverrides] = useState<Record<string, string>>(() => readStringMap(owner, 'project-parent-map'));
  const [sessionProjectOverrides, setSessionProjectOverrides] = useState<Record<string, string>>(() => readStringMap(owner, 'session-project-map'));
  const [projectGroups, setProjectGroups] = useState<DshProjectGroup[]>(() => readDshProjectGroups(owner));

  const [dialog, setDialog] = useState<DshDialog | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [sessionMenu, setSessionMenu] = useState<{ session: DshCatalogSession; x: number; y: number } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ project: ConsoleProject; x: number; y: number } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ group: DshProjectGroup; project: ConsoleProject; x: number; y: number } | null>(null);

  const dragItem = useRef<DshDragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<DshDropTarget | null>(null);
  const clearDrag = useCallback(() => { dragItem.current = null; setDropTarget(null); }, []);

  const frame = useRef<HTMLIFrameElement>(null);
  const controlRequest = useRef<AbortController | null>(null);
  const pending = useRef<string | null>(null);
  const selected = useRef<string | null>(null);
  const pendingNewSessionTarget = useRef<Map<string, { projectId?: string; groupId?: string }>>(new Map());
  const last = useRef({ active, session, projectId: projectIdParam });
  last.current = { active, session, projectId: projectIdParam };

  useEffect(() => {
    try { localStorage.setItem('codexweb.dsh.sidebar.collapsed', String(!sidebar)); } catch { /* ignore */ }
  }, [sidebar]);

  const ownerRef = useRef(owner);
  useEffect(() => {
    if (ownerRef.current === owner) return;
    ownerRef.current = owner;
    setExpansion(readExpansion(owner));
    setProjectOrder(readProjectIds(owner, 'project-order'));
    setConversationOrder(readConversationOrder(owner));
    setProjectParentOverrides(readStringMap(owner, 'project-parent-map'));
    setSessionProjectOverrides(readStringMap(owner, 'session-project-map'));
    setProjectGroups(readDshProjectGroups(owner));
  }, [owner]);

  const triggerControl = useCallback(async (control: DshControl) => {
    if (controlRequest.current) return;
    if (!frame.current) {
      setNotice('controlsUnavailable');
      return;
    }
    if (notice === 'controlsUnavailable') setNotice(null);
    const request = new AbortController();
    controlRequest.current = request;
    try {
      if (!await openDshControl(frame.current, control, request.signal) && !request.signal.aborted) {
        setNotice('controlsUnavailable');
      }
    } finally {
      if (controlRequest.current === request) controlRequest.current = null;
    }
  }, [notice]);

  useImperativeHandle(ref, () => ({
    async openControl(control) {
      if (!active) return;
      await triggerControl(control);
    },
  }), [active, triggerControl]);

  useEffect(() => () => {
    controlRequest.current?.abort();
    controlRequest.current = null;
  }, [active]);

  const send = useCallback((action: string, value?: unknown) => {
    frame.current?.contentWindow?.postMessage({ source: 'codexweb', action, value }, window.location.origin);
  }, []);

  const refresh = useCallback(async () => {
    try { setStatus(await get<DshIntegrationStatus>('/api/integrations/dsh/status')); setError(null); }
    catch (value) { setError(value); }
  }, []);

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

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void readProjects(); }, [readProjects]);
  useEffect(() => {
    if (!active || status?.state === 'ready') return;
    const interval = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(interval);
  }, [active, refresh, status?.state]);

  // Sync DSH native sidebar visibility inside iframe whenever catalogBridge or toggle changes
  useEffect(() => {
    if (!bridge) return;
    send('set-hide-sidebar', catalogReady && !showNativeSidebar);
  }, [bridge, catalogReady, showNativeSidebar, send]);

  // Keep embedded DSH iframe synced with CodexWeb's warm paper theme
  useEffect(() => {
    syncDshIframeTheme(frame.current);
    const observer = new MutationObserver(() => syncDshIframeTheme(frame.current));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [active, bridge, status?.state]);

  const setNodeExpanded = useCallback((id: string, expanded: boolean) => {
    setExpansion(prev => {
      if (prev[id] === expanded) return prev;
      const next = { ...prev, [id]: expanded };
      saveSidebarValue(owner, 'project-expansion', next);
      return next;
    });
  }, [owner]);

  const updateProjectGroups = useCallback((updater: (prev: DshProjectGroup[]) => DshProjectGroup[]) => {
    setProjectGroups(prev => {
      const next = updater(prev);
      saveSidebarValue(owner, 'project-groups', next);
      return next;
    });
  }, [owner]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow ||
          event.data?.source !== 'codexweb-dsh') return;
      const { event: kind, value } = event.data;
      const current = last.current;
      if (kind === 'ready') {
        setBridge(true);
        if (current.active && current.session && current.session !== selected.current) {
          pending.current = current.session;
          send('open', current.session);
        }
      } else if (kind === 'catalog' && value && Array.isArray(value.sessions)) {
        setCatalogReady(true);
        const list = value.sessions as DshCatalogSession[];
        setRows(list);
        try {
          sessionStorage.setItem('cc.dsh.catalog.v1.' + owner, JSON.stringify({ updatedAt: Date.now(), sessions: list.slice(0, 200) }));
          window.dispatchEvent(new CustomEvent('cc:dsh-catalog', { detail: list }));
        } catch { /* ignore storage limits */ }
        if (typeof value.currentSessionId === 'string' || value.currentSessionId === null) {
          setActiveId(value.currentSessionId);
        }
      } else if (kind === 'session-created' && value && typeof value.sessionId === 'string') {
        const sid = value.sessionId as string;
        const reqId = typeof value.requestId === 'string' ? value.requestId : null;
        const target = reqId ? pendingNewSessionTarget.current.get(reqId) : undefined;
        if (reqId) pendingNewSessionTarget.current.delete(reqId);
        if (target?.projectId) {
          setSessionProjectOverrides(prev => {
            const next = { ...prev, [sid]: target.projectId! };
            saveSidebarValue(owner, 'session-project-map', next);
            return next;
          });
          setNodeExpanded(target.projectId, true);
        } else if (reqId && target) {
          setNodeExpanded(dshFolder('other', null).id, true);
        }
        if (target?.groupId) {
          updateProjectGroups(prev => prev.map(g => g.id === target.groupId
            ? { ...g, sessionIds: [sid, ...g.sessionIds.filter(id => id !== sid)] }
            : { ...g, sessionIds: g.sessionIds.filter(id => id !== sid) }));
          setNodeExpanded(projectGroupNodeId(target.groupId), true);
        }
        setActiveId(sid);
        setArchived(false);
        setStatusFilter('all');
        setMobile(false);
        if (current.active) navigate('/dsh/s/' + sid, true);
      } else if (kind === 'action-error' && value && typeof value.message === 'string') {
        setActionError(value.message);
      } else if (kind === 'unavailable' && pending.current === value) {
        pending.current = null;
        if (current.active && current.session === value) {
          setNotice('missingSession');
          navigate(selected.current ? '/dsh/s/' + selected.current : '/dsh', true);
        }
      } else if (kind === 'project-error') {
        setOpeningProject(false);
        setNotice('projectError');
      } else if (kind === 'project-opened') {
        setOpeningProject(false);
        last.current.projectId = null;
        if (current.active) navigate('/dsh', true);
      } else if (kind === 'selection' && (value === null || (typeof value === 'string' && /^[\w-]{1,200}$/.test(value)))) {
        selected.current = value;
        setActiveId(value);
        if (!current.active || current.projectId || (pending.current && value !== pending.current)) return;
        const explicit = pending.current !== null;
        pending.current = null;
        if (value !== current.session) navigate(value ? '/dsh/s/' + value : '/dsh', explicit || current.session === null);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [navigate, owner, send, setNodeExpanded, updateProjectGroups]);

  useEffect(() => {
    if (!active || !bridge || !session || session === selected.current || session === pending.current) return;
    pending.current = session;
    send('open', session);
  }, [active, bridge, send, session]);

  const rawProjectsById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const effectiveProjects = useMemo(() => {
    const parentOf = new Map<string, string | undefined>();
    for (const p of projects) {
      const ov = projectParentOverrides[p.id];
      if (ov === ROOT_PARENT_SENTINEL) parentOf.set(p.id, undefined);
      else if (ov && ov !== p.id && rawProjectsById.has(ov)) parentOf.set(p.id, ov);
      else parentOf.set(p.id, p.parentId && rawProjectsById.has(p.parentId) ? p.parentId : undefined);
    }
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
    const byId = new Map<string, DshProjectGroup>();
    for (const grp of projectGroups) {
      if (!effectiveProjectsById.has(grp.projectId)) continue;
      byId.set(grp.id, grp);
    }
    const list = [...byId.values()].map(grp => {
      if (!grp.parentGroupId || grp.parentGroupId === grp.id) return grp.parentGroupId ? { ...grp, parentGroupId: null } : grp;
      const parent = byId.get(grp.parentGroupId);
      if (!parent || parent.projectId !== grp.projectId || parent.parentGroupId) return { ...grp, parentGroupId: null };
      return grp;
    });
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  }, [projectGroups, effectiveProjectsById]);

  const projectGroupById = useMemo(() => new Map(effectiveProjectGroups.map(g => [g.id, g])), [effectiveProjectGroups]);
  const projectGroupBySession = useMemo(() => {
    const map = new Map<string, DshProjectGroup>();
    for (const grp of effectiveProjectGroups) {
      for (const sid of grp.sessionIds) map.set(sid, grp);
    }
    return map;
  }, [effectiveProjectGroups]);
  const projectGroupsByProject = useMemo(() => {
    const map = new Map<string, DshProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);
  const topGroupsByProject = useMemo(() => {
    const map = new Map<string, DshProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (grp.parentGroupId) continue;
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);
  const subgroupsByParent = useMemo(() => {
    const map = new Map<string, DshProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (!grp.parentGroupId) continue;
      const list = map.get(grp.parentGroupId) ?? [];
      list.push(grp);
      map.set(grp.parentGroupId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const term = query.trim().toLocaleLowerCase();
  const baseMatches = useMemo(() => (rows ?? []).filter(row => Boolean(row.archived) === archived && (
    !term || [row.title, row.cwd, localAttention.labels[row.id]?.text ?? ''].some(v => v.toLocaleLowerCase().includes(term))
  )), [rows, archived, term, localAttention.labels]);

  const statusCounts = useMemo(() => {
    let running = 0;
    let pinned = 0;
    let attention = 0;
    for (const row of baseMatches) {
      if (row.running) running++;
      if (row.pinned) pinned++;
      if (localAttention.labels[row.id]) attention++;
    }
    return { all: baseMatches.length, running, pinned, attention };
  }, [baseMatches, localAttention.labels]);

  const matches = useMemo(() => {
    if (statusFilter === 'all') return baseMatches;
    if (statusFilter === 'running') return baseMatches.filter(r => r.running);
    if (statusFilter === 'pinned') return baseMatches.filter(r => r.pinned);
    return baseMatches.filter(r => Boolean(localAttention.labels[r.id]));
  }, [baseMatches, statusFilter, localAttention.labels]);

  const matchesById = useMemo(() => new Map(matches.map(r => [r.id, r])), [matches]);

  const ungrouped = useMemo(
    () => matches.filter(r => !projectGroupBySession.has(r.id)),
    [matches, projectGroupBySession],
  );
  const groups = useMemo(
    () => groupDshSessions(ungrouped, effectiveProjects, root, sessionProjectOverrides),
    [ungrouped, effectiveProjects, root, sessionProjectOverrides],
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string | undefined, ConsoleProject[]>();
    for (const project of effectiveProjects) {
      const parent = project.parentId && effectiveProjectsById.has(project.parentId) ? project.parentId : undefined;
      const list = map.get(parent) ?? [];
      list.push(project);
      map.set(parent, list);
    }
    for (const [parent, list] of map.entries()) map.set(parent, applyProjectOrder(projectOrder, list));
    return map;
  }, [effectiveProjects, effectiveProjectsById, projectOrder]);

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
      if (reset || targetParentId === nativeParent) delete next[projectIdToMove];
      else next[projectIdToMove] = targetParentId ?? ROOT_PARENT_SENTINEL;
      saveSidebarValue(owner, 'project-parent-map', next);
      return next;
    });
    if (targetParentId) setNodeExpanded(targetParentId, true);
  }, [isProjectAncestor, rawProjectsById, owner, setNodeExpanded]);

  const createProjectGroup = useCallback((targetProjectId: string, name: string, color: string | null, parentGroupId?: string | null) => {
    const id = 'dgrp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const safeParent = parentGroupId && !projectGroupById.get(parentGroupId)?.parentGroupId ? parentGroupId : null;
    const created: DshProjectGroup = { id, name, projectId: targetProjectId, parentGroupId: safeParent, color, sessionIds: [], createdAt: Date.now() };
    updateProjectGroups(prev => [...prev, created]);
    setNodeExpanded(targetProjectId, true);
    if (safeParent) setNodeExpanded(projectGroupNodeId(safeParent), true);
    setNodeExpanded(projectGroupNodeId(id), true);
  }, [projectGroupById, updateProjectGroups, setNodeExpanded]);

  const renameProjectGroup = useCallback((groupId: string, name: string, color: string | null) => {
    updateProjectGroups(prev => prev.map(g => g.id === groupId ? { ...g, name, color } : g));
  }, [updateProjectGroups]);

  const reparentProjectGroup = useCallback((groupId: string, targetProjectId: string, targetParentGroupId: string | null) => {
    const moving = projectGroupById.get(groupId);
    if (!moving) return;
    const childList = subgroupsByParent.get(groupId) ?? [];
    if (targetParentGroupId) {
      const targetParent = projectGroupById.get(targetParentGroupId);
      if (!targetParent || targetParent.id === groupId || targetParent.parentGroupId || childList.length > 0) return;
    }
    const nextProjectId = targetParentGroupId ? (projectGroupById.get(targetParentGroupId)?.projectId ?? targetProjectId) : targetProjectId;
    const childIds = new Set(childList.map(c => c.id));
    updateProjectGroups(prev => prev.map(g => {
      if (g.id === groupId) return { ...g, projectId: nextProjectId, parentGroupId: targetParentGroupId };
      if (childIds.has(g.id)) return { ...g, projectId: nextProjectId };
      return g;
    }));
    setNodeExpanded(nextProjectId, true);
    if (targetParentGroupId) setNodeExpanded(projectGroupNodeId(targetParentGroupId), true);
  }, [projectGroupById, subgroupsByParent, updateProjectGroups, setNodeExpanded]);

  const dissolveProjectGroup = useCallback((groupId: string) => {
    updateProjectGroups(prev => prev
      .filter(g => g.id !== groupId)
      .map(g => g.parentGroupId === groupId ? { ...g, parentGroupId: null } : g));
  }, [updateProjectGroups]);

  const removeSessionFromProjectGroup = useCallback((sessionId: string) => {
    updateProjectGroups(prev => prev.some(g => g.sessionIds.includes(sessionId))
      ? prev.map(g => ({ ...g, sessionIds: g.sessionIds.filter(sid => sid !== sessionId) }))
      : prev);
  }, [updateProjectGroups]);

  const moveSessionToProjectGroup = useCallback((sessionId: string, group: DshProjectGroup, insertRelative?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    updateProjectGroups(prev => prev.map(g => {
      const cleaned = g.sessionIds.filter(sid => sid !== sessionId);
      return g.id === group.id ? { ...g, sessionIds: [sessionId, ...cleaned] } : { ...g, sessionIds: cleaned };
    }));
    setSessionProjectOverrides(prev => {
      if (prev[sessionId] === group.projectId) return prev;
      const next = { ...prev, [sessionId]: group.projectId };
      saveSidebarValue(owner, 'session-project-map', next);
      return next;
    });
    setNodeExpanded(group.projectId, true);
    if (group.parentGroupId) setNodeExpanded(projectGroupNodeId(group.parentGroupId), true);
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
  }, [owner, setNodeExpanded, updateProjectGroups]);

  const assignSessionToProject = useCallback((sessionId: string, targetProjectId: string | null, insertRelative?: { targetId: string; after: boolean; siblingIds: string[] }) => {
    removeSessionFromProjectGroup(sessionId);
    setSessionProjectOverrides(prev => {
      const next = { ...prev };
      if (targetProjectId) next[sessionId] = targetProjectId;
      else delete next[sessionId];
      saveSidebarValue(owner, 'session-project-map', next);
      return next;
    });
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
  }, [removeSessionFromProjectGroup, owner, setNodeExpanded]);

  const startNewDshSession = useCallback((targetProject?: ConsoleProject, groupId?: string) => {
    const cwd = targetProject && root ? `${root}/${targetProject.path}` : (root || '/');
    const requestId = 'req_' + crypto.randomUUID().slice(0, 12);
    pendingNewSessionTarget.current.set(requestId, { projectId: targetProject?.id, groupId });
    setActionError(null);
    send('new-session', { cwd, requestId });
  }, [root, send]);

  const archiveGroupSessions = useCallback((group: DshProjectGroup) => {
    const childGroups = subgroupsByParent.get(group.id) ?? [];
    const allIds = [...new Set([...group.sessionIds, ...childGroups.flatMap(c => c.sessionIds)])];
    for (const sid of allIds) {
      const row = rows?.find(r => r.id === sid);
      if (row && !row.archived && !row.running) {
        send('archive', { sessionId: sid, archived: true });
      }
    }
  }, [rows, subgroupsByParent, send]);

  const sortGroupSessions = useCallback((groupKey: string, list: DshCatalogSession[]) => {
    const saved = conversationOrder[groupKey] ?? [];
    const base = [...list].sort((a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (b.updatedAt - a.updatedAt));
    const ordered = saved.length ? applyProjectOrder(saved, base) : base;
    return runningFirst(ordered);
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

  const standalone = useMemo(() => [...groups].filter(([group]) => !effectiveProjectsById.has(group))
    .map(([group, list]) => ({ group, list, ...dshFolder(group, root) })), [groups, effectiveProjectsById, root]);

  const collapseAllGroups = useCallback(() => {
    setExpansion(prev => {
      const next: Record<string, boolean> = { ...prev };
      for (const project of projects) next[project.id] = false;
      for (const folder of standalone) next[folder.id] = false;
      for (const grp of effectiveProjectGroups) next[projectGroupNodeId(grp.id)] = false;
      saveSidebarValue(owner, 'project-expansion', next);
      return next;
    });
  }, [owner, projects, effectiveProjectGroups, standalone]);

  const projectVisible = useCallback((project: ConsoleProject): boolean => {
    if ((activity.get(project.id)?.total ?? 0) > 0) return true;
    if (statusFilter !== 'all') return (childrenByParent.get(project.id) ?? []).some(projectVisible);
    if (!archived && (!term || [project.name, project.path].some(v => v.toLocaleLowerCase().includes(term))
      || (projectGroupsByProject.get(project.id) ?? []).some(g => g.name.toLocaleLowerCase().includes(term)))) return true;
    return (childrenByParent.get(project.id) ?? []).some(projectVisible);
  }, [activity, statusFilter, archived, term, childrenByParent, projectGroupsByProject]);

  const rootProjects = (childrenByParent.get(undefined) ?? []).filter(projectVisible);
  const registeredProjects = useMemo(() => new Set(projects.map(p => p.id)), [projects]);

  const projectBannerTarget = projectIdParam ? effectiveProjectsById.get(projectIdParam) : undefined;

  const canStartRowDrag = (event: DragEvent) => {
    const child = (event.target as HTMLElement).closest('button, input');
    return !child || child.matches('.conversation-link, .project-folder-toggle');
  };

  function openSession(id: string) {
    setActiveId(id);
    setMobile(false);
    pending.current = id;
    send('open', id);
    navigate('/dsh/s/' + id);
  }

  function renderSession(item: DshCatalogSession, groupKey: string, siblingIds: string[]) {
    const label = item.running ? t('sessions.running') : fmtRelative(lang, t, item.updatedAt || null);
    const attention = localAttention.labels[item.id];
    const menuOpen = sessionMenu?.session.id === item.id;
    const dropPos = dropTarget?.kind === 'session' && dropTarget.id === item.id ? dropTarget.position : undefined;
    const dragProps = {
      draggable: true,
      'data-drop': dropPos,
      onDragStart: (event: DragEvent) => {
        if (!canStartRowDrag(event)) { event.preventDefault(); return; }
        dragItem.current = { kind: 'session', id: item.id, groupKey };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', item.id);
      },
      onDragOver: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur || cur.kind !== 'session' || cur.id === item.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const rect = event.currentTarget.getBoundingClientRect();
        const position: 'before' | 'after' = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
        setDropTarget(prev => prev?.kind === 'session' && prev.id === item.id && prev.position === position
          ? prev : { kind: 'session', id: item.id, position });
      },
      onDragLeave: (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropTarget(prev => prev?.kind === 'session' && prev.id === item.id ? null : prev);
      },
      onDrop: (event: DragEvent) => {
        const cur = dragItem.current;
        if (!cur || cur.kind !== 'session' || cur.id === item.id) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        const after = event.clientY >= rect.top + rect.height / 2;
        if (cur.groupKey === groupKey) {
          reorderConversation(groupKey, siblingIds, cur.id, item.id, after);
        } else if (groupKey.startsWith('dsh-pgroup-')) {
          const gid = groupKey.slice('dsh-pgroup-'.length);
          const targetGrp = projectGroupById.get(gid);
          if (targetGrp) moveSessionToProjectGroup(cur.id, targetGrp, { targetId: item.id, after, siblingIds });
        } else if (registeredProjects.has(groupKey)) {
          assignSessionToProject(cur.id, groupKey, { targetId: item.id, after, siblingIds });
        } else {
          assignSessionToProject(cur.id, null);
        }
        clearDrag();
      },
      onDragEnd: clearDrag,
    };
    return <div key={item.id} className="agy-session-row" data-running={item.running ? 'true' : 'false'}
      data-menu-open={menuOpen ? 'true' : 'false'} {...dragProps}
      onContextMenu={event => {
        event.preventDefault();
        setProjectMenu(null);
        setGroupMenu(null);
        setSessionMenu({ session: item, x: event.clientX, y: event.clientY });
      }}>
      <button type="button" className="session-item conversation-link agy-conv-link"
        aria-current={activeId === item.id ? 'true' : undefined}
        title={item.cwd ? `${item.title}\n${item.cwd}` : item.title}
        onClick={() => openSession(item.id)}>
        <span className="agy-conv-icon" aria-hidden="true">
          {item.running ? <span className="spinner" />
            : item.pinned ? <Icon name="bookmark" size={13} />
              : <Icon name="message" size={13} />}
        </span>
        <span className="agy-conv-text">
          <span className="agy-conv-title">{item.title || t('sessions.untitled')}</span>
          {attention ? <span className="agy-attention-badge" title={[attention.emoji, attention.text].filter(Boolean).join(' ')}>
            <span>{attention.emoji}</span>{attention.text ? <small>{attention.text}</small> : null}
          </span> : null}
        </span>
        <span className="agy-conv-time">{label}</span>
      </button>
      <button type="button" className="btn ghost icon small agy-row-more"
        aria-label={t('session.actions')} title={t('session.actions')}
        onClick={event => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setProjectMenu(null);
          setGroupMenu(null);
          setSessionMenu({ session: item, x: rect.right, y: rect.bottom });
        }}><Icon name="more" size={14} /></button>
    </div>;
  }

  function renderProjectGroup(grp: DshProjectGroup, project: ConsoleProject, level: 1 | 2): ReactNode {
    const nodeKey = projectGroupNodeId(grp.id);
    const groupSessions = sortGroupSessions(
      nodeKey,
      grp.sessionIds.map(sid => matchesById.get(sid)).filter((item): item is DshCatalogSession => Boolean(item)),
    );
    const childGroups = level === 1 ? (subgroupsByParent.get(grp.id) ?? []) : [];
    const childMatchSessions = childGroups.flatMap(c =>
      c.sessionIds.map(sid => matchesById.get(sid)).filter((item): item is DshCatalogSession => Boolean(item)),
    );
    const totalCount = groupSessions.length + childMatchSessions.length;
    const runningCount = groupSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0)
      + childMatchSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0);
    const nameMatchesTerm = Boolean(term && !archived && statusFilter === 'all' && (
      grp.name.toLocaleLowerCase().includes(term) || childGroups.some(c => c.name.toLocaleLowerCase().includes(term))
    ));
    const filteredOut = (statusFilter !== 'all' || archived || Boolean(term)) && totalCount === 0 && !nameMatchesTerm;
    if (filteredOut) return null;
    const expanded = expansion[nodeKey] !== false;
    const siblingIds = groupSessions.map(s => s.id);
    const colorHex = (grp.color && GROUP_COLOR_HEX[grp.color]) || '#94a3b8';
    const menuOpen = groupMenu?.group.id === grp.id;
    const dropInside = dropTarget?.kind === 'group' && dropTarget.id === grp.id ? 'inside' : undefined;
    const canAcceptDraggedGroup = (cur: DshDragItem | null) => {
      if (!cur || cur.kind !== 'group' || level !== 1 || cur.id === grp.id) return false;
      return (subgroupsByParent.get(cur.id) ?? []).length === 0;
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
          if (cur.kind === 'session') moveSessionToProjectGroup(cur.id, grp);
          else if (canAcceptDraggedGroup(cur)) reparentProjectGroup(cur.id, project.id, grp.id);
          clearDrag();
        }}
        onDragEnd={clearDrag}
        onContextMenu={event => {
          event.preventDefault();
          setSessionMenu(null);
          setProjectMenu(null);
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
            <span className="agy-folder-total">{totalCount}</span>
          </span>
        </button>
        {!archived ? <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.newSession')} title={t('agy.group.newSession')}
          onClick={() => { setNodeExpanded(project.id, true); setNodeExpanded(nodeKey, true); startNewDshSession(project, grp.id); }}>
          <Icon name="plus" size={13} />
        </button> : null}
        <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.rename')} title={t('agy.group.rename')}
          onClick={event => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setSessionMenu(null);
            setProjectMenu(null);
            setGroupMenu({ group: grp, project, x: rect.right, y: rect.bottom });
          }}>
          <Icon name="more" size={13} />
        </button>
      </div>
      <div className="agy-group-sessions" hidden={!expanded}>
        {childGroups.map(child => renderProjectGroup(child, project, 2))}
        {groupSessions.map(item => renderSession(item, nodeKey, siblingIds))}
        {!groupSessions.length && !childGroups.length && !archived && statusFilter === 'all'
          ? <p className="muted agy-group-empty">{t('agy.group.empty')}</p> : null}
      </div>
    </div>;
  }

  function renderProjectTree(project: ConsoleProject, siblings: ConsoleProject[], depth: number): ReactNode {
    const sessionsList = sortGroupSessions(project.id, groups.get(project.id) ?? []);
    const siblingIds = sessionsList.map(s => s.id);
    const pGroups = topGroupsByProject.get(project.id) ?? [];
    const children = (childrenByParent.get(project.id) ?? []).filter(projectVisible);
    const expanded = expansion[project.id] !== false;
    const controls = 'dsh-project-sessions-' + project.id;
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
        if (cur.kind === 'session') assignSessionToProject(cur.id, project.id);
        else if (cur.kind === 'group') reparentProjectGroup(cur.id, project.id, null);
        else if (cur.kind === 'project' && cur.id !== project.id && !isProjectAncestor(cur.id, project.id)) {
          if (position === 'inside') setProjectParent(cur.id, project.id);
          else {
            setProjectParent(cur.id, project.parentId);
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
          setSessionMenu(null);
          setGroupMenu(null);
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
          onClick={() => { setNodeExpanded(project.id, true); startNewDshSession(project); }}>
          <Icon name="plus" size={14} />
        </button> : null}
        <button type="button" className="btn ghost icon small agy-folder-icon-btn" aria-label={t('projects.manage')} title={t('projects.manage')}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setSessionMenu(null);
            setGroupMenu(null);
            setProjectMenu({ project, x: rect.right, y: rect.bottom });
          }}>
          <Icon name="more" size={14} />
        </button>
      </div>
      <div id={controls} className="agy-project-sessions" hidden={!expanded}>
        {pGroups.map(grp => renderProjectGroup(grp, project, 1))}
        {sessionsList.map(item => renderSession(item, project.id, siblingIds))}
        {children.map(child => renderProjectTree(child, children, depth + 1))}
        {rows && !pGroups.length && !sessionsList.length && !children.length
          ? <p className="muted agy-project-empty">{t('projects.empty')}</p> : null}
      </div>
    </section>;
  }

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia('(max-width:860px)').matches) setMobile(v => !v);
    else setSidebar(v => !v);
  }, []);

  const frameUrl = status?.state === 'ready' && !error ? status.frameUrl : null;
  useEffect(() => {
    if (!frameUrl || bridge) return;
    const timer = window.setTimeout(() => setBridgeDelayed(true), 12000);
    return () => window.clearTimeout(timer);
  }, [bridge, frameUrl]);
  const bridgeUnavailable = bridgeDelayed && !bridge && (session || projectIdParam);

  if (!frameUrl) {
    return <main className="dsh-page">
      <div className="dsh-content center-page">
        <div className="card dsh-state" role="status">
          {!status && !error ? <Spinner label={t('dsh.connecting')} /> : <>
            <h1>{t('nav.dsh')}</h1>
            <ErrorAlert error={error} />
            {!error && status ? <><h2>{t(`dsh.${status.state}`)}</h2><p className="muted">{t(`dsh.${status.state}.help`)}</p></> : null}
            <button type="button" className="btn" onClick={() => void refresh()}>{t('common.retry')}</button>
          </>}
        </div>
      </div>
    </main>;
  }

  return <main className={`console agy-console dsh-console${sidebar && catalogReady ? '' : ' sidebar-collapsed'}`}
    style={{ '--session-sidebar-width': `${panel.width}px` } as CSSProperties}>
    {mobile && catalogReady ? <div className="scrim" onClick={() => setMobile(false)} /> : null}
    {catalogReady ? <aside id="dsh-sidebar" className={`sidebar${mobile ? ' open' : ''}`} aria-label={t('sessions.title')}>
      <div className="sidebar-head">
        <div className="agy-sidebar-top">
          <div className="seg agy-session-filter" role="group" aria-label={t('sessions.title')}>
            <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>{t('sessions.active')}</button>
            <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>{t('sessions.archived')}</button>
          </div>
          <SidebarNewMenu onProject={() => setDialog({ kind: 'project' })} onSession={() => startNewDshSession()} />
          <button type="button" className="btn ghost icon small" title={t('projects.collapseAll')} aria-label={t('projects.collapseAll')}
            onClick={collapseAllGroups}><Icon name="compress" size={14} /></button>
          <button type="button" className="btn ghost icon small" title={t('common.refresh')} aria-label={t('common.refresh')}
            onClick={() => { void readProjects(); send('refresh'); }}><Icon name="refresh" size={14} /></button>
          <button type="button" className="btn ghost icon small" title={t('sessions.hideSidebar')} aria-label={t('sessions.hideSidebar')}
            onClick={toggleSidebar}><Icon name="panelLeft" size={14} /></button>
        </div>
        <div className="search"><Icon name="search" size={15} />
          <input type="search" value={query} aria-label={t('sessions.search')} placeholder={t('sessions.search')}
            onChange={event => setQuery(event.target.value)} /></div>
        <SidebarFilters filters={['all', 'running', 'pinned', 'attention']} counts={statusCounts}
          value={statusFilter} onChange={setStatusFilter} />
        {actionError ? <div className="alert error" role="alert"><span>{actionError}</span>
          <button type="button" className="btn ghost icon small" onClick={() => setActionError(null)} aria-label={t('common.close')}><Icon name="x" size={13} /></button>
        </div> : null}
      </div>
      <div className="session-list">
        {!rows && !catalogReady ? <Spinner label={t('common.loading')} /> : null}
        {rows && !matches.length && !rootProjects.length ? <p className="empty">{t(term ? 'sessions.emptySearch' : 'sessions.empty')}</p> : null}
        {rootProjects.map(project => renderProjectTree(project, rootProjects, 0))}
        {standalone.map(({ group, list, id, label }) => {
          const expanded = expansion[id] !== false;
          const ordered = sortGroupSessions(group, list);
          const siblingIds = ordered.map(s => s.id);
          return <section className="agy-session-group" key={group}>
            <h3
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
              }}>
              <button type="button" className="dsh-folder-toggle" aria-expanded={expanded}
                title={list[0]?.cwd || group} onClick={() => setNodeExpanded(id, !expanded)}>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
                <Icon name="folder" size={15} />
                <span>{label ? t(label) : group}</span>
              </button>
            </h3>
            {expanded && ordered.map(item => renderSession(item, group, siblingIds))}
          </section>;
        })}
      </div>
      <div className="sidebar-foot agy-sidebar-foot">
        <div className="agy-sidebar-title">
          <span className="muted">{t('nav.dsh')}</span><span className="spacer" />
          <button type="button" className="btn ghost icon small" aria-pressed={showNativeSidebar}
            title={t('dsh.toggleNativeSidebar')} aria-label={t('dsh.toggleNativeSidebar')}
            onClick={() => setShowNativeSidebar(v => !v)}><Icon name="panel" size={14} /></button>
          <button type="button" className="btn ghost icon small"
            title={t('dsh.rail.account')} aria-label={t('dsh.rail.account')}
            onClick={() => void triggerControl('account')}><Icon name="user" size={14} /></button>
          <button type="button" className="btn ghost icon small"
            title={t('dsh.rail.settings')} aria-label={t('dsh.rail.settings')}
            onClick={() => void triggerControl('settings')}><Icon name="sliders" size={14} /></button>
        </div>
      </div>
      <PanelResizer edge="right" controls="dsh-sidebar" label={t('layout.resizeSessions')}
        width={panel.width} min={panel.min} max={panel.max} onChange={panel.setWidth} onReset={panel.reset} />
    </aside> : null}
    <div className="conversation-stage dsh-stage">
      {catalogReady && !mobile ? <button type="button" className="btn ghost icon small dsh-reopen-sidebar"
        title={t('sessions.showSidebar')} aria-label={t('sessions.showSidebar')}
        onClick={toggleSidebar}><Icon name="panelLeft" size={16} /></button> : null}
      {(notice || bridgeUnavailable || (projectIdParam && projectBannerTarget)) ? <div className="dsh-launch">
        {notice ? <span role="status">{t(`dsh.${notice}`)}</span> : null}
        {bridgeUnavailable ? <span role="status">{t('dsh.bridgeUnavailable')}</span> : null}
        {projectIdParam && projectBannerTarget ? <button type="button" className="btn primary small"
          disabled={!bridge || openingProject} onClick={() => {
            setNotice(null);
            pending.current = null;
            setOpeningProject(true);
            if (catalogReady) { startNewDshSession(projectBannerTarget); setOpeningProject(false); }
            else if (root) send('project', `${root}/${projectBannerTarget.path}`);
            else setOpeningProject(false);
          }}><Icon name="plus" size={15} />{t('projects.newSessionIn', { name: projectBannerTarget.name })}</button> : null}
        <button type="button" className="btn ghost icon small" aria-label={t('common.close')} onClick={() => {
          setNotice(null);
          if (projectIdParam || bridgeUnavailable) navigate(selected.current ? '/dsh/s/' + selected.current : '/dsh', true);
        }}><Icon name="x" size={15} /></button>
      </div> : null}
      <iframe className="dsh-frame" data-codexweb-dsh-frame ref={frame} src={frameUrl} title={t('nav.dsh')}
        allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" onLoad={() => { setCatalogReady(false); setRows(null); syncDshIframeTheme(frame.current); send('hello'); }} />
      {frameUrl ? <DshFileLinks frame={frame} root={root} activeId={activeId} cwd={rows?.find(row => row.id === activeId)?.cwd} /> : null}
    </div>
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
    {dialog?.kind === 'attention' ? <AgyAttentionDialog current={localAttention.labels[dialog.session.id]}
      onClose={() => setDialog(null)}
      onSave={async label => { localAttention.save(dialog.session.id, label); }} /> : null}
    {dialog?.kind === 'rename-session' ? <Modal title={t('session.rename')} onClose={() => setDialog(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        if (!renameDraft.trim()) return;
        send('rename', { sessionId: dialog.session.id, title: renameDraft.trim() });
        setDialog(null);
      }}>
        <input aria-label={t('session.rename')} value={renameDraft} maxLength={200} onChange={event => setRenameDraft(event.target.value)} autoFocus />
        <button className="btn primary" type="submit" disabled={!renameDraft.trim()}>{t('common.save')}</button>
      </form>
    </Modal> : null}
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
    {sessionMenu ? <ContextMenu x={sessionMenu.x} y={sessionMenu.y} label={t('session.actions')} onClose={() => setSessionMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        openSession(target.id);
      }}><Icon name="message" size={14} />{t('common.open')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setRenameDraft(target.title);
        setDialog({ kind: 'rename-session', session: target });
      }}><Icon name="edit" size={14} />{t('session.rename')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        send('pin', { sessionId: target.id, pinned: !target.pinned });
      }}><Icon name="bookmark" size={14} />{t(sessionMenu.session.pinned ? 'agy.unpin' : 'agy.pin')}</button>
      <button type="button" role="menuitem" disabled={sessionMenu.session.running} onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        send('fork', { sessionId: target.id });
      }}><Icon name="fork" size={14} />{t('session.fork')}</button>
      <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        setDialog({ kind: 'attention', session: target });
      }}><Icon name="sparkle" size={14} />{t('attention.title')}</button>
      {projectGroupBySession.has(sessionMenu.session.id) ? <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        removeSessionFromProjectGroup(target.id);
      }}><Icon name="x" size={14} />{t('agy.group.removeMember')}</button> : null}
      {sessionProjectOverrides[sessionMenu.session.id] ? <button type="button" role="menuitem" onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        assignSessionToProject(target.id, null);
      }}><Icon name="undo" size={14} />{t('agy.sessionResetProject')}</button> : null}
      <button type="button" role="menuitem" disabled={sessionMenu.session.running} onClick={() => {
        const target = sessionMenu.session;
        setSessionMenu(null);
        send('archive', { sessionId: target.id, archived: !target.archived });
      }}><Icon name="archive" size={14} />{t(sessionMenu.session.archived ? 'session.unarchive' : 'session.archive')}</button>
    </ContextMenu> : null}
    {projectMenu ? <ContextMenu x={projectMenu.x} y={projectMenu.y} label={t('projects.manage')} onClose={() => setProjectMenu(null)}>
      <button type="button" role="menuitem" onClick={() => {
        const project = projectMenu.project;
        setProjectMenu(null);
        setNodeExpanded(project.id, true);
        startNewDshSession(project);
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
        startNewDshSession(project, group.id);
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
        const r = rows?.find(item => item.id === sid);
        return r && !r.archived && !r.running;
      }) ? <button type="button" role="menuitem" onClick={() => {
        const { group } = groupMenu;
        setGroupMenu(null);
        archiveGroupSessions(group);
      }}><Icon name="archive" size={14} />{t('agy.group.archiveAll')}</button> : null}
      <button type="button" role="menuitem" className="danger-text" onClick={() => {
        const { group } = groupMenu;
        setGroupMenu(null);
        setDialog({ kind: 'dissolve-group', group });
      }}><Icon name="trash" size={14} />{t('agy.group.dissolve')}</button>
    </ContextMenu> : null}
  </main>;
}
