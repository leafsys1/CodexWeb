import { SidebarFilters, SidebarNewMenu } from '../../components/SidebarActions';
import { useCollabSidebarFilter } from '../collab/useCollabSidebarFilter';
import { readExpansion, readProjectIds, applyProjectOrder, readSidebarValue, rememberSessionOrder, revealProjectPath, saveSidebarValue, runningFirst, projectActivity, splitArchiveVersions } from './sidebarState';
import { discardMainDraft } from './mainChatDraft';
import { forgetConversationView } from './conversationViewState';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import type { ApprovalInfo, ConsoleProject, MessageSearchMatch, MessageSearchResult, ModelInfo, PendingQuestion, SessionInfo } from '../../../../shared/api.js';
import { get, patch, qs } from '../../api';
import { keyCapped, useSignedInKey } from '../../auth';
import { ConfirmDialog, ErrorAlert, Spinner } from '../../components/ui';
import { HighlightedText } from '../../components/HighlightedText';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { useAppActive, useNavigate, useLocation } from '../../router';
import { DeleteSessionDialog, ImportDialog, NewSessionDialog, RenameDialog } from './dialogs';
import { ContextMenu } from '../../components/ContextMenu';
import { SessionView } from './SessionView';
import { RetainedConversation } from './RetainedConversation';
import { PanelResizer } from '../../components/PanelResizer';
import { useSessionSidebarWidth } from '../../components/panelSizing';
import { flashReadingTarget } from '../../readingKnowledge';
import { AddProjectDialog, ProjectSettingsDialog, RenameProjectDialog } from './ProjectDialogs';
import { applyProjectNameOverrides, subscribeProjectRename } from './projectRename';
import { AttentionLabelDialog } from './AttentionLabelDialog';
import { useLocalAttentionLabels } from './localAttentionLabels';
import { PROJECT_GROUP_COLORS, ProjectGroupDialog } from './ProjectGroupDialog';

const DEFAULT_PROJECT_ID='default-project';
const ARCHIVED_PROJECTS_ID = 'archived-projects';
const sessionArchiveId = (projectId: string) => 'session-archive-' + projectId;
const sessionArchiveHistoryId = (projectId: string) => 'session-archive-history-' + projectId;
const projectGroupNodeId = (groupId: string) => 'console-pgroup-' + groupId;

interface ConsoleProjectGroup {
  id: string;
  name: string;
  projectId: string;
  parentGroupId?: string | null;
  color?: string | null;
  sessionIds: string[];
  createdAt: number;
}

type ConsoleStatusFilter = 'all' | 'running' | 'attention';
type ConsoleDragItem =
  | { kind: 'session'; id: string }
  | { kind: 'group'; id: string; projectId: string };
type ConsoleDropTarget = { kind: 'project' | 'group'; id: string };

const GROUP_COLOR_HEX: Record<string, string> = Object.fromEntries(
  PROJECT_GROUP_COLORS.filter(c => c.id !== null).map(c => [c.id!, c.hex]),
);

function readConsoleProjectGroups(owner: string): ConsoleProjectGroup[] {
  const raw = readSidebarValue<unknown>(owner, 'project-groups', []);
  if (!Array.isArray(raw)) return [];
  const out: ConsoleProjectGroup[] = [];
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

function readSessionProjectMap(owner: string): Record<string, string> {
  const raw = readSidebarValue<unknown>(owner, 'session-project-map', {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([k, v]) => k.length <= 120 && typeof v === 'string' && v.length > 0 && v.length <= 120)
      .slice(0, 5000),
  );
}

type ConversationView = { session: SessionInfo; address: string; revision: number };

function projectForPath(projects: Map<string, ConsoleProject>, workspacePath?: string | null) {
  let folder = workspacePath || '';
  while (folder) {
    const project = projects.get(folder);
    if (project) return project;
    const parent = folder.lastIndexOf('/');
    folder = parent === -1 ? '' : folder.slice(0, parent);
  }
}

function groupSessions(
  projects: Map<string, ConsoleProject>,
  rows: readonly SessionInfo[],
  validProjectIds?: ReadonlySet<string>,
  sessionProjectOverrides?: Record<string, string>,
) {
  const groups = new Map<string, SessionInfo[]>();
  for (const session of rows) {
    const override = sessionProjectOverrides?.[session.id];
    const id = override && (!validProjectIds || validProjectIds.has(override))
      ? override
      : (projectForPath(projects, session.workspacePath)?.id ?? DEFAULT_PROJECT_ID);
    const group = groups.get(id) ?? [];
    group.push(session);
    groups.set(id, group);
  }
  return groups;
}

export function ConsolePage() {
  const navigate = useNavigate();
  const active = useAppActive();
  const { t, lang } = useI18n();
  const panel = useSessionSidebarWidth();
  // Importing Codex sessions reaches folders anywhere on the host: full-console keys only.
  const key = useSignedInKey();
  const canImport = key?.access !== 'folder';
  const sidebarOwner=key?.id??'default';
  const localAttention = useLocalAttentionLabels(sidebarOwner);
  const path = useLocation();
  const [jumpRevisions, setJumpRevisions] = useState<Record<string, number>>({});
  const selectedId = /^\/s\/([^/]+)/.exec(path)?.[1] ?? null;
  const selectedSessionId = selectedId?.split('?')[0] ?? null;
  const jumpRevision = selectedSessionId ? jumpRevisions[selectedSessionId] ?? 0 : 0;
  const markJump = (id: string) => setJumpRevisions(prev => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  const currentRoute = useRef({ active, selectedSessionId });
  currentRoute.current = { active, selectedSessionId };
  const routeIsCurrent = useCallback((id: string) => currentRoute.current.active && currentRoute.current.selectedSessionId === id, []);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [archivedSessions, setArchivedSessions] = useState<SessionInfo[] | null>(null);
  const [sessionArchiveError, setSessionArchiveError] = useState<unknown>(null);
  const [loadedListIdentity,setLoadedListIdentity]=useState<string|null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [archived, setArchived] = useState(()=>readSidebarValue<unknown>(sidebarOwner,'archived-view',false)===true);
  const archivedOwner=useRef(sidebarOwner);
  useEffect(()=>{if(archivedOwner.current!==sidebarOwner){archivedOwner.current=sidebarOwner;setArchived(readSidebarValue<unknown>(sidebarOwner,'archived-view',false)===true);return;}saveSidebarValue(sidebarOwner,'archived-view',archived);},[sidebarOwner,archived]);
  const [query, setQuery] = useState('');
  const [expandedLists, setExpandedLists] = useState<Record<string, boolean>>({});
  const FOLDER_SESSION_CAP = 10;
  const sliceFolderSessions = (listKey: string, list: SessionInfo[]) => {
    if (query.trim() || expandedLists[listKey] || list.length <= FOLDER_SESSION_CAP) {
      return { visible: list, hidden: 0 };
    }
    const visible = list.slice(0, FOLDER_SESSION_CAP);
    if (selectedSessionId && !visible.some(s => s.id === selectedSessionId)) {
      const activeItem = list.find(s => s.id === selectedSessionId);
      if (activeItem) visible.push(activeItem);
    }
    return { visible, hidden: Math.max(0, list.length - visible.length) };
  };
  const locateCurrentSession = () => {
    if (!selectedSessionId) return;
    window.setTimeout(() => {
      const node = document.querySelector<HTMLElement>('#session-sidebar .session-list [aria-current="true"]');
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        flashReadingTarget(node);
      }
    }, 60);
  };
  const [messageMatches, setMessageMatches] = useState<MessageSearchMatch[]>([]);
  const [nextMatchCursor, setNextMatchCursor] = useState<number | null>(null);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const [loadingMatches, setLoadingMatches] = useState(false);
  const requestVersion = useRef(0);
  const loadInFlight = useRef(false);
  const lastLoadAt = useRef(0);
  const lastArchivedLoadAt = useRef(0);
  const [error, setError] = useState<unknown>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('codexweb.sidebar.collapsed') === 'true'; } catch { return false; }
  });
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 860px)').matches);
  const sidebarExpanded = isMobile ? sidebarOpen : !sidebarCollapsed;
  useEffect(() => {
    const media = window.matchMedia('(max-width: 860px)');
    const change = () => { setIsMobile(media.matches); setSidebarOpen(false); };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    try { localStorage.setItem('codexweb.sidebar.collapsed', String(sidebarCollapsed)); } catch { /* storage may be unavailable */ }
  }, [sidebarCollapsed]);
  const toggleSidebar = () => isMobile ? setSidebarOpen((open) => !open) : setSidebarCollapsed((collapsed) => !collapsed);
  const closeSidebar = () => {
    if (isMobile) setSidebarOpen(false); else setSidebarCollapsed(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.console .retained-conversation[data-current="true"] .session-sidebar-toggle, .conversation-stage > .main .session-sidebar-toggle')?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    if (!active || !isMobile || !sidebarOpen) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closeSidebar(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, isMobile, sidebarOpen]);

  const [dialog, setDialog] = useState<
    { kind: 'new' | 'import' | 'add-project'; project?: ConsoleProject; groupId?: string }
    | { kind: 'project-settings' | 'rename-project'; project: ConsoleProject }
    | { kind: 'delete-session' | 'rename-session' | 'attention'; session: SessionInfo }
    | { kind: 'create-group'; projectId: string; projectName: string; parentGroup?: ConsoleProjectGroup }
    | { kind: 'rename-group'; group: ConsoleProjectGroup; projectName: string }
    | { kind: 'dissolve-group'; group: ConsoleProjectGroup }
    | null
  >(null);
  const [sessionMenu, setSessionMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [projectMenu,setProjectMenu]=useState<{id:string;x:number;y:number}|null>(null);
  const [groupMenu, setGroupMenu] = useState<{ group: ConsoleProjectGroup; projectId: string; projectName: string; project?: ConsoleProject; x: number; y: number } | null>(null);
  const [statusFilter, setStatusFilter] = useState<ConsoleStatusFilter>('all');
  const [projectGroups, setProjectGroups] = useState<ConsoleProjectGroup[]>(() => readConsoleProjectGroups(sidebarOwner));
  const [sessionProjectOverrides, setSessionProjectOverrides] = useState<Record<string, string>>(() => readSessionProjectMap(sidebarOwner));
  const [groupArchiving, setGroupArchiving] = useState(false);
  const dragItem = useRef<ConsoleDragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<ConsoleDropTarget | null>(null);
  const clearDrag = useCallback(() => { dragItem.current = null; setDropTarget(null); }, []);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [projectsLoaded,setProjectsLoaded]=useState(false);
  const [projectError, setProjectError] = useState<unknown>(null);
  const [sidebarNotice, setSidebarNotice] = useState('');
  const [projectExpansion, setProjectExpansion] = useState<Record<string,boolean>>(()=>readExpansion(sidebarOwner));
  const expansionOwner=useRef(sidebarOwner);
  const [projectOrder, setProjectOrder] = useState(() => readProjectIds(sidebarOwner, 'project-order'));
  const [projectArchive, setProjectArchive] = useState(() => readProjectIds(sidebarOwner, 'archived-projects'));
  useEffect(() => {
    if (expansionOwner.current === sidebarOwner) return;
    expansionOwner.current = sidebarOwner;
    setProjectExpansion(readExpansion(sidebarOwner));
    setProjectOrder(readProjectIds(sidebarOwner, 'project-order'));
    setProjectArchive(readProjectIds(sidebarOwner, 'archived-projects'));
    setProjectGroups(readConsoleProjectGroups(sidebarOwner));
    setSessionProjectOverrides(readSessionProjectMap(sidebarOwner));
  }, [sidebarOwner]);
  const setProjectOpen=useCallback((id:string,expanded:boolean)=>{
    setProjectExpansion(prev=>{if(prev[id]===expanded)return prev;const next={...prev,[id]:expanded};saveSidebarValue(sidebarOwner,'project-expansion',next);return next;});
  },[sidebarOwner]);
  const revealState=useRef({sessionId:selectedSessionId,force:false,revealed:false});
  const listRef=useRef<HTMLUListElement>(null);
  const restoredScroll=useRef<string|null>(null);
  const [views, setViews] = useState(() => new Map<string, ConversationView>());
  const [recent, setRecent] = useState<string[]>([]);
  const selected = selectedSessionId ? views.get(selectedSessionId)?.session : undefined;
  const [waiting, setWaiting] = useState<Array<{ sessionId: string; count: number }>>([]);

  const projectsByPath = useMemo(() => new Map(projects.map(project => [project.path, project])), [projects]);
  const selectedProject = projectForPath(projectsByPath, selected?.workspacePath);
  const selectedProjectId = selected && projectsLoaded ? (selectedProject?.id ?? DEFAULT_PROJECT_ID) : undefined;
  const projectsById = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects]);
  const archivedProjects = useMemo(() => new Set(projectArchive), [projectArchive]);
  const archivedRoots = useMemo(() => projects.filter(project => {
    if (!archivedProjects.has(project.id)) return false;
    const seen = new Set([project.id]);
    let parent = project.parentId;
    while (parent && !seen.has(parent)) {
      if (archivedProjects.has(parent)) return false;
      seen.add(parent);
      parent = projectsById.get(parent)?.parentId;
    }
    return true;
  }), [projects, projectsById, archivedProjects]);
  const childrenByParent = useMemo(() => {
    const children = new Map<string | undefined, ConsoleProject[]>();
    for (const project of projects) {
      const parent = project.parentId && projectsById.has(project.parentId) ? project.parentId : undefined;
      const group = children.get(parent) ?? [];
      group.push(project);
      children.set(parent, group);
    }
    return children;
  }, [projects, projectsById]);
  const validProjectIds = useMemo(() => new Set([...projects.map(p => p.id), DEFAULT_PROJECT_ID]), [projects]);

  const effectiveProjectGroups = useMemo(() => {
    const byId = new Map<string, ConsoleProjectGroup>();
    for (const grp of projectGroups) {
      if (!validProjectIds.has(grp.projectId)) continue;
      byId.set(grp.id, grp);
    }
    const list = [...byId.values()].map(grp => {
      if (!grp.parentGroupId || grp.parentGroupId === grp.id) return grp.parentGroupId ? { ...grp, parentGroupId: null } : grp;
      const parent = byId.get(grp.parentGroupId);
      if (!parent || parent.projectId !== grp.projectId || parent.parentGroupId) {
        return { ...grp, parentGroupId: null };
      }
      return grp;
    });
    return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  }, [projectGroups, validProjectIds]);

  const groupById = useMemo(() => new Map(effectiveProjectGroups.map(g => [g.id, g])), [effectiveProjectGroups]);
  const groupBySession = useMemo(() => {
    const map = new Map<string, ConsoleProjectGroup>();
    for (const grp of effectiveProjectGroups) {
      for (const sid of grp.sessionIds) map.set(sid, grp);
    }
    return map;
  }, [effectiveProjectGroups]);

  useEffect(()=>{
    if(revealState.current.sessionId!==selectedSessionId) revealState.current={sessionId:selectedSessionId,force:true,revealed:false};
    if(revealState.current.revealed||selected?.id!==selectedSessionId||!selectedProjectId)return;
    const ownerGroup = groupBySession.get(selected.id);
    const effectivePid = ownerGroup?.projectId ?? sessionProjectOverrides[selected.id] ?? selectedProjectId;
    const ids:string[]=effectivePid===DEFAULT_PROJECT_ID?[DEFAULT_PROJECT_ID]:[];let project=projectsById.get(effectivePid);
    while(project&&!ids.includes(project.id)){ids.push(project.id);project=project.parentId?projectsById.get(project.parentId):undefined;}
    if (ownerGroup) {
      ids.push(projectGroupNodeId(ownerGroup.id));
      if (ownerGroup.parentGroupId) ids.push(projectGroupNodeId(ownerGroup.parentGroupId));
    }
    if (ids.some(id => archivedProjects.has(id))) ids.push(ARCHIVED_PROJECTS_ID);
    if (selected?.archivedAt != null) ids.push(sessionArchiveId(effectivePid));
    if(!ids.length)return;
    const force=revealState.current.force;revealState.current.revealed=true;
    setProjectExpansion(prev=>{const next=revealProjectPath(prev,ids,force);if(next!==prev)saveSidebarValue(sidebarOwner,'project-expansion',next);return next;});
  },[selectedSessionId,selected?.id,selected?.archivedAt,selectedProjectId,projectsById,archivedProjects,sidebarOwner,groupBySession,sessionProjectOverrides]);
  const topGroupsByProject = useMemo(() => {
    const map = new Map<string, ConsoleProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (grp.parentGroupId) continue;
      const list = map.get(grp.projectId) ?? [];
      list.push(grp);
      map.set(grp.projectId, list);
    }
    return map;
  }, [effectiveProjectGroups]);
  const subgroupsByParent = useMemo(() => {
    const map = new Map<string, ConsoleProjectGroup[]>();
    for (const grp of effectiveProjectGroups) {
      if (!grp.parentGroupId) continue;
      const list = map.get(grp.parentGroupId) ?? [];
      list.push(grp);
      map.set(grp.parentGroupId, list);
    }
    return map;
  }, [effectiveProjectGroups]);

  const waitingSessionIds = useMemo(() => new Set(waiting.map(w => w.sessionId)), [waiting]);
  const collabFilter = useCollabSidebarFilter('codex', active);

  const rawActiveSessions = useMemo(
    () => (archived ? [] : (sessions ?? []).filter(session => session.archivedAt === null)),
    [sessions, archived],
  );
  const collabWorkerCount = useMemo(
    () => rawActiveSessions.filter(s => {
      const meta = collabFilter.linkedMap[s.id];
      return Boolean(meta && !meta.isLead);
    }).length,
    [rawActiveSessions, collabFilter.linkedMap],
  );
  const activeBaseSessions = useMemo(
    () => rawActiveSessions.filter(s => !collabFilter.shouldHide(s.id, waitingSessionIds.has(s.id), s.id === selectedSessionId)),
    [rawActiveSessions, collabFilter.shouldHide, waitingSessionIds, selectedSessionId],
  );
  const statusCounts = useMemo(() => {
    let running = 0;
    let attention = 0;
    for (const s of activeBaseSessions) {
      if (s.running) running++;
      if (s.attentionLabel || localAttention.labels[s.id] || waitingSessionIds.has(s.id)) attention++;
    }
    return { all: activeBaseSessions.length, running, attention };
  }, [activeBaseSessions, localAttention.labels, waitingSessionIds]);

  const filteredActiveSessions = useMemo(() => {
    if (statusFilter === 'all') return activeBaseSessions;
    if (statusFilter === 'running') return activeBaseSessions.filter(s => s.running);
    return activeBaseSessions.filter(s => Boolean(s.attentionLabel || localAttention.labels[s.id] || waitingSessionIds.has(s.id)));
  }, [activeBaseSessions, statusFilter, localAttention.labels, waitingSessionIds]);

  const activeById = useMemo(() => new Map(filteredActiveSessions.map(s => [s.id, s])), [filteredActiveSessions]);

  const projectSessions = useMemo(() => groupSessions(
    projectsByPath,
    filteredActiveSessions.filter(s => !groupBySession.has(s.id)),
    validProjectIds,
    sessionProjectOverrides,
  ), [filteredActiveSessions, groupBySession, projectsByPath, validProjectIds, sessionProjectOverrides]);

  const projectArchivedSessions = useMemo(() => groupSessions(
    projectsByPath,
    archivedSessions ?? [],
    validProjectIds,
    sessionProjectOverrides,
  ), [archivedSessions, projectsByPath, validProjectIds, sessionProjectOverrides]);

  const activity = useMemo(() => {
    const moved = new Set(archivedRoots.map(project => project.id));
    const visibleTree = projects.map(project => moved.has(project.id) ? { ...project, parentId: undefined } : project);
    if (archived) return projectActivity(visibleTree, projectArchivedSessions);
    const combined = new Map<string, SessionInfo[]>();
    for (const [pid, list] of projectSessions.entries()) combined.set(pid, [...list]);
    for (const grp of effectiveProjectGroups) {
      const target = combined.get(grp.projectId) ?? [];
      for (const sid of grp.sessionIds) {
        const s = activeById.get(sid);
        if (s) target.push(s);
      }
      combined.set(grp.projectId, target);
    }
    return projectActivity(visibleTree, combined);
  }, [projects, projectSessions, projectArchivedSessions, effectiveProjectGroups, activeById, archived, archivedRoots]);

  const updateProjectGroups = useCallback((updater: (prev: ConsoleProjectGroup[]) => ConsoleProjectGroup[]) => {
    setProjectGroups(prev => {
      const next = updater(prev);
      saveSidebarValue(sidebarOwner, 'project-groups', next);
      return next;
    });
  }, [sidebarOwner]);

  const createGroup = useCallback((targetProjectId: string, name: string, color: string | null, parentGroupId?: string | null) => {
    const id = 'cgrp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const safeParent = parentGroupId && !groupById.get(parentGroupId)?.parentGroupId ? parentGroupId : null;
    const created: ConsoleProjectGroup = { id, name, projectId: targetProjectId, parentGroupId: safeParent, color, sessionIds: [], createdAt: Date.now() };
    updateProjectGroups(prev => [...prev, created]);
    setProjectOpen(targetProjectId, true);
    if (safeParent) setProjectOpen(projectGroupNodeId(safeParent), true);
    setProjectOpen(projectGroupNodeId(id), true);
  }, [groupById, updateProjectGroups, setProjectOpen]);

  const renameGroup = useCallback((groupId: string, name: string, color: string | null) => {
    updateProjectGroups(prev => prev.map(g => g.id === groupId ? { ...g, name, color } : g));
  }, [updateProjectGroups]);

  const reparentGroup = useCallback((groupId: string, targetProjectId: string, targetParentGroupId: string | null) => {
    const moving = groupById.get(groupId);
    if (!moving) return;
    const childList = subgroupsByParent.get(groupId) ?? [];
    if (targetParentGroupId) {
      const targetParent = groupById.get(targetParentGroupId);
      if (!targetParent || targetParent.id === groupId || targetParent.parentGroupId || childList.length > 0) return;
    }
    const nextProjectId = targetParentGroupId ? (groupById.get(targetParentGroupId)?.projectId ?? targetProjectId) : targetProjectId;
    const childIds = new Set(childList.map(c => c.id));
    updateProjectGroups(prev => prev.map(g => {
      if (g.id === groupId) return { ...g, projectId: nextProjectId, parentGroupId: targetParentGroupId };
      if (childIds.has(g.id)) return { ...g, projectId: nextProjectId };
      return g;
    }));
    setProjectOpen(nextProjectId, true);
    if (targetParentGroupId) setProjectOpen(projectGroupNodeId(targetParentGroupId), true);
  }, [groupById, subgroupsByParent, updateProjectGroups, setProjectOpen]);

  const dissolveGroup = useCallback((groupId: string) => {
    updateProjectGroups(prev => prev
      .filter(g => g.id !== groupId)
      .map(g => g.parentGroupId === groupId ? { ...g, parentGroupId: null } : g));
  }, [updateProjectGroups]);

  const removeSessionFromGroup = useCallback((sessionId: string) => {
    updateProjectGroups(prev => prev.some(g => g.sessionIds.includes(sessionId))
      ? prev.map(g => ({ ...g, sessionIds: g.sessionIds.filter(sid => sid !== sessionId) }))
      : prev);
  }, [updateProjectGroups]);

  const moveSessionToGroup = useCallback((sessionId: string, group: ConsoleProjectGroup) => {
    updateProjectGroups(prev => prev.map(g => {
      const cleaned = g.sessionIds.filter(sid => sid !== sessionId);
      return g.id === group.id ? { ...g, sessionIds: [sessionId, ...cleaned] } : { ...g, sessionIds: cleaned };
    }));
    setSessionProjectOverrides(prev => {
      if (prev[sessionId] === group.projectId) return prev;
      const next = { ...prev, [sessionId]: group.projectId };
      saveSidebarValue(sidebarOwner, 'session-project-map', next);
      return next;
    });
    setProjectOpen(group.projectId, true);
    if (group.parentGroupId) setProjectOpen(projectGroupNodeId(group.parentGroupId), true);
    setProjectOpen(projectGroupNodeId(group.id), true);
  }, [sidebarOwner, updateProjectGroups, setProjectOpen]);

  const assignSessionToProject = useCallback((sessionId: string, targetProjectId: string | null) => {
    removeSessionFromGroup(sessionId);
    setSessionProjectOverrides(prev => {
      const next = { ...prev };
      if (targetProjectId) next[sessionId] = targetProjectId;
      else delete next[sessionId];
      saveSidebarValue(sidebarOwner, 'session-project-map', next);
      return next;
    });
    if (targetProjectId) setProjectOpen(targetProjectId, true);
  }, [removeSessionFromGroup, sidebarOwner, setProjectOpen]);

  const orderedProjects = (parent?: string) => {
    const siblings = childrenByParent.get(parent) ?? [];
    const baseline = parent ? runningFirst(siblings.map(project => ({ ...project, running: (activity.get(project.id)?.running ?? 0) > 0 }))) : siblings;
    return applyProjectOrder(projectOrder, baseline);
  };
  const topProjects = orderedProjects().filter(project => !archivedProjects.has(project.id));
  const archiveExpanded = projectExpansion[ARCHIVED_PROJECTS_ID] ?? false;
  function collapseProjects() {
    const ids = [...projects.map(project => project.id), DEFAULT_PROJECT_ID];
    const groupNodeIds = effectiveProjectGroups.map(g => projectGroupNodeId(g.id));
    const next = Object.fromEntries([...ids, ...groupNodeIds, ...ids.map(sessionArchiveId), ...ids.map(sessionArchiveHistoryId), ARCHIVED_PROJECTS_ID]
      .map(id => [id, false]));
    setProjectExpansion(next);
    saveSidebarValue(sidebarOwner, 'project-expansion', next);
  }
  function toggleArchivedProject(id: string) {
    const next = archivedProjects.has(id) ? projectArchive.filter(value => value !== id) : [...projectArchive, id];
    setProjectArchive(next);
    saveSidebarValue(sidebarOwner, 'archived-projects', next);
    setProjectMenu(null);
  }
  const menuProject=projectMenu?projectsById.get(projectMenu.id):undefined;
  const menuSiblings = menuProject ? orderedProjects(menuProject.parentId).filter(project => !archivedProjects.has(project.id)) : [];
  const menuIndex = menuSiblings.findIndex(project => project.id === menuProject?.id);
  function moveProject(offset: -1 | 1) {
    const target = menuSiblings[menuIndex + offset];
    if (!menuProject || menuIndex < 0 || !target) return;
    const siblings = orderedProjects(menuProject.parentId).map(project => project.id);
    const next = [...projectOrder.filter(id => !siblings.includes(id)), ...siblings.map(id =>
      id === menuProject.id ? target.id : id === target.id ? menuProject.id : id)];
    setProjectOrder(next);
    saveSidebarValue(sidebarOwner, 'project-order', next);
    setProjectMenu(null);
  }
  const showProjectMenu=(id:string,x:number,y:number)=>{setSessionMenu(null);setProjectMenu({id,x,y});};


  useEffect(() => {
    let active = true;setProjectsLoaded(false);
    get<{ projects: ConsoleProject[] }>('/api/projects')
      .then(result => { if (active) { setProjects(applyProjectNameOverrides(result.projects)); setProjectError(null);setProjectsLoaded(true); } })
      .catch(err => { if (active) {setProjectError(err);setProjectsLoaded(true);} });
    return () => { active = false; };
  }, [key?.id]);

  useEffect(() => subscribeProjectRename(updated => {
    setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
  }), []);

  const load = useCallback(async (opts?: { background?: boolean; includeArchived?: boolean }) => {
    const now = performance.now();
    if (opts?.background && (loadInFlight.current || now - lastLoadAt.current < 3_000)) return;
    loadInFlight.current = true;
    lastLoadAt.current = now;
    const version = ++requestVersion.current;
    const term = query.trim();
    setSearchingMessages(Boolean(term));
    const shouldLoadArchived = !archived && !term && (
      opts?.includeArchived ||
      lastArchivedLoadAt.current === 0 ||
      now - lastArchivedLoadAt.current >= 60_000
    );
    if (shouldLoadArchived) {
      lastArchivedLoadAt.current = now;
      void get<{ sessions: SessionInfo[] }>('/api/sessions?archived=1').then(result => {
        if (version !== requestVersion.current) return;
        setArchivedSessions(rememberSessionOrder(sidebarOwner, true, result.sessions));
        setSessionArchiveError(null);
      }).catch(error => { if (version === requestVersion.current) setSessionArchiveError(error); });
    }
    try {
      const [res, matches] = await Promise.all([
        get<{ sessions: SessionInfo[]; workspaceRoot: string }>(`/api/sessions${qs({ archived: archived ? 1 : undefined, q: term || undefined })}`),
        term ? get<MessageSearchResult>(`/api/sessions/search${qs({ q: term, archived: archived ? 1 : undefined })}`) : Promise.resolve({ matches: [], nextCursor: null }),
      ]);
      if (version !== requestVersion.current) return;
      const rows = term ? res.sessions : rememberSessionOrder(sidebarOwner, archived, res.sessions);
      setSessions(rows);
      if (archived && !term) {
        lastArchivedLoadAt.current = performance.now();
        setArchivedSessions(rows);
        setSessionArchiveError(null);
      }
      setLoadedListIdentity(sidebarOwner+':'+(archived?'archived-scroll':'active-scroll')+':'+term);
      setWorkspaceRoot(res.workspaceRoot);
      setMessageMatches(matches.matches);
      setNextMatchCursor(matches.nextCursor);
      setError(null);
    } catch (err) {
      if (version !== requestVersion.current) return;
      setError(err);
      setSessions((prev) => prev ?? []);
    } finally {
      if (version === requestVersion.current) {
        loadInFlight.current = false;
        setSearchingMessages(false);
      }
    }
  }, [archived, query, sidebarOwner]);

  useEffect(() => {
    ++requestVersion.current;
    setMessageMatches([]);
    setNextMatchCursor(null);
    setSearchingMessages(Boolean(query.trim()));
    setLoadingMatches(false);
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => { clearTimeout(timer); ++requestVersion.current; };
  }, [load, query]);

  const scrollArea=archived?'archived-scroll':'active-scroll';
  const scrollIdentity=sidebarOwner+':'+scrollArea;
  useLayoutEffect(()=>{
    if(query.trim()){restoredScroll.current=null;return;}
    if(!sidebarExpanded||sessions===null||!projectsLoaded||!listRef.current||loadedListIdentity!==scrollIdentity+':'||restoredScroll.current===scrollIdentity)return;
    const el=listRef.current;const saved=readSidebarValue<unknown>(sidebarOwner,scrollArea,0);
    restoredScroll.current=scrollIdentity;
    if(typeof saved==='number'&&Number.isFinite(saved))el.scrollTop=Math.max(0,saved);
  },[sessions,projectsLoaded,projectExpansion,query,sidebarExpanded,scrollIdentity,sidebarOwner,scrollArea,loadedListIdentity]);

  const loadMoreMatches = async () => {
    if (!nextMatchCursor || loadingMatches) return;
    const version = requestVersion.current;
    setLoadingMatches(true);
    try {
      const page = await get<MessageSearchResult>(`/api/sessions/search${qs({ q: query.trim(), archived: archived ? 1 : undefined, before: nextMatchCursor })}`);
      if (version !== requestVersion.current) return;
      setMessageMatches((prev) => [...new Map([...prev, ...page.matches].map((m) => [m.entryId, m])).values()]);
      setNextMatchCursor(page.nextCursor);
    } catch (err) {
      if (version === requestVersion.current) setError(err);
    } finally {
      if (version === requestVersion.current) setLoadingMatches(false);
    }
  };

  useEffect(() => {
    if (!active) return;
    if (lastLoadAt.current > 0 && performance.now() - lastLoadAt.current >= 5_000 && document.visibilityState === 'visible') {
      void load({ background: true });
    }
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load({ background: true });
    }, query.trim()||archived?30_000:5_000);
    return () => clearInterval(timer);
  }, [active,load,query,archived]);

  // Approvals and questions waiting in any session (so nothing stalls unseen in another one).
  useEffect(() => {
    if (!active) return;
    let inFlight = false;
    let lastAt = 0;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      const now = performance.now();
      if (inFlight || (lastAt > 0 && now - lastAt < 3_000)) return;
      inFlight = true;
      lastAt = now;
      get<{ approvals: ApprovalInfo[]; questions: PendingQuestion[] }>('/api/approvals')
        .then((r) => {
          const counts = new Map<string, number>();
          for (const x of [...r.approvals, ...r.questions]) counts.set(x.sessionId, (counts.get(x.sessionId) ?? 0) + 1);
          setWaiting([...counts].map(([sessionId, count]) => ({ sessionId, count })));
        })
        .catch(() => undefined)
        .finally(() => { inFlight = false; });
    };
    check();
    const timer = setInterval(check, 10_000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [active]);

  useEffect(() => {
    get<{ models: ModelInfo[] }>('/api/codex/models')
      .then((r) => setModels(r.models))
      .catch(() => setModels([]));
  }, []);

  const remember = useCallback((session: SessionInfo, address: string, revision: number) => {
    setViews(prev => {
      const current = prev.get(session.id);
      if (current?.session === session && current.address === address && current.revision === revision) return prev;
      return new Map(prev).set(session.id, { session, address, revision });
    });
  }, []);

  // Route changes update the active view. Hidden views retain their own history target.
  useLayoutEffect(() => {
    if (!selected) return;
    remember(selected, path, jumpRevision);
    setRecent(prev => prev[0] === selected.id ? prev : [selected.id, ...prev.filter(id => id !== selected.id)].slice(0, 2));
  }, [selected, path, jumpRevision, remember]);

  useEffect(() => {
    if (!selectedSessionId) return;
    const inList = sessions?.find((s) => s.id === selectedSessionId);
    if (inList) {
      remember(inList, path, jumpRevision);
      return;
    }
    if (selected?.id === selectedSessionId) return;
    let cancelled = false;
    get<{ session: SessionInfo }>(`/api/sessions/${selectedSessionId}`)
      .then(({ session }) => {
        if (cancelled) return;
        // Approval and question links identify the child that needs attention.
        if (session.sideChatParentId && session.apiKey?.id === key?.id) {
          navigate(`/s/${session.sideChatParentId}${qs({ side: session.id })}`, true);
        } else {
          remember(session, path, jumpRevision);
        }
      })
      .catch(() => { if (!cancelled) navigate('/', true); });
    return () => { cancelled = true; };
  }, [selectedSessionId, sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSessionUpdated = useCallback((s: SessionInfo) => {
    const isArchived = s.archivedAt !== null;
    setSessions(prev => {
      if (!prev) return prev;
      const found = prev.some(item => item.id === s.id);
      if (found) return isArchived === archived ? prev.map(item => item.id === s.id ? s : item) : prev.filter(item => item.id !== s.id);
      if (!query.trim() && !s.sideChatParentId && !isArchived && !archived) return [s, ...prev];
      return prev;
    });
    if (!s.sideChatParentId) setArchivedSessions(prev => {
      if (!isArchived) return prev?.filter(item => item.id !== s.id) ?? prev;
      if (prev?.some(item => item.id === s.id)) return prev.map(item => item.id === s.id ? s : item);
      return [s, ...(prev ?? [])];
    });
    setViews(prev => {
      const entry = prev.get(s.id);
      return entry ? new Map(prev).set(s.id, { ...entry, session: s }) : prev;
    });
  }, [archived, query]);

  const open = (id: string) => {
    navigate(views.get(id)?.address ?? `/s/${id}`);
    setSidebarOpen(false);
  };

  const openMatch = (match: MessageSearchMatch) => {
    navigate(`/s/${match.sessionId}${qs({ message: match.entryId, q: query.trim() })}`);
    markJump(match.sessionId);
    setSidebarOpen(false);
  };

  const onSessionCreated = useCallback((s: SessionInfo, sourceId?: string) => {
    setSessions(prev=>[s,...(prev??[]).filter(x=>x.id!==s.id)]);
    const oldOrder=readSidebarValue<unknown>(sidebarOwner,'active-order',[]);
    saveSidebarValue(sidebarOwner,'active-order',[s.id,...(Array.isArray(oldOrder)?oldOrder.filter(x=>typeof x==='string'&&x!==s.id):[])]);
    if (sourceId && !routeIsCurrent(sourceId)) return;
    setArchived(false);
    remember(s, `/s/${s.id}`, 0);
    navigate(`/s/${s.id}`);
  }, [remember, navigate, routeIsCurrent, sidebarOwner]);

  const forget = (id: string) => {
    discardMainDraft(id);
    forgetConversationView(id);
    setViews(prev => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setRecent(prev => prev.filter(value => value !== id));
  };

  const waitingElsewhere = waiting.filter((w) => w.sessionId !== selectedSessionId);
  const titleOf = (id: string) => sessions?.find((s) => s.id === id)?.title || t('sessions.untitled');

  const editable = (s: SessionInfo) => !keyCapped(key) || s.apiKey?.id === key?.id;
  const showSessionMenu = (s: SessionInfo, x: number, y: number) => {setProjectMenu(null);setSessionMenu({ id: s.id, x, y });};
  const menuSession = sessions?.find(s => s.id === sessionMenu?.id) ?? archivedSessions?.find(s => s.id === sessionMenu?.id);
  const archiveSession = async (s: SessionInfo) => {
    setSessionMenu(null);
    try {
      const result = await patch<{ session: SessionInfo }>(`/api/sessions/${s.id}`, { archived: s.archivedAt === null });
      onSessionUpdated(result.session);
      if (result.session.archivedAt !== null && !archived && !query.trim()) {
        const projectId = projectForPath(projectsByPath, result.session.workspacePath)?.id ?? DEFAULT_PROJECT_ID;
        const peers = (projectSessions.get(projectId) ?? []).filter(peer => peer.id !== s.id);
        setProjectOpen(sessionArchiveId(projectId), true);
        if (splitArchiveVersions([result.session], peers).history.length) {
          setProjectOpen(sessionArchiveHistoryId(projectId), true);
        }
      }
      setSidebarNotice(t(result.session.archivedAt === null ? 'sessions.restoredNamed' : 'sessions.archivedNamed',
        { title: result.session.title || t('sessions.untitled') }));
      void load({ includeArchived: true });
    } catch (err) { setError(err); }
  };

  const archiveGroupSessions = async (group: ConsoleProjectGroup) => {
    const childGroups = subgroupsByParent.get(group.id) ?? [];
    const allIds = [...new Set([...group.sessionIds, ...childGroups.flatMap(c => c.sessionIds)])];
    const targets = allIds.map(sid => sessions?.find(s => s.id === sid)).filter((s): s is SessionInfo => Boolean(s && s.archivedAt === null && !s.running && editable(s)));
    if (!targets.length || groupArchiving) return;
    setGroupArchiving(true);
    try {
      await Promise.all(targets.map(s => patch<{ session: SessionInfo }>(`/api/sessions/${s.id}`, { archived: true }).then(res => onSessionUpdated(res.session))));
      void load({ includeArchived: true });
    } catch (err) {
      setError(err);
    } finally {
      setGroupArchiving(false);
    }
  };

  useEffect(() => { setSessionMenu(null);setProjectMenu(null);setGroupMenu(null); }, [selectedSessionId, archived, query, sidebarExpanded]);

  const canStartRowDrag = (event: DragEvent) => {
    const child = (event.target as HTMLElement).closest('button, input');
    return !child || child.matches('.conversation-link, .project-folder-toggle');
  };

  function renderSession(s: SessionInfo, grouped = false, level?:number) {
    const title = s.title || t('sessions.untitled');
    const canEdit = editable(s);
    const attention = s.attentionLabel ?? localAttention.labels[s.id];
    const attentionTitle = attention?.text ? t('attention.named', { text: attention.text }) : t('attention.title');
    return (
      <li className="conversation-row" key={s.id} data-session-id={s.id} data-tree-level={level} data-running={s.running} data-menu-open={sessionMenu?.id===s.id}
        draggable={!archived}
        onDragStart={event => {
          if (archived || !canStartRowDrag(event)) { event.preventDefault(); return; }
          dragItem.current = { kind: 'session', id: s.id };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', s.id);
        }}
        onDragEnd={clearDrag}
        onContextMenu={event => { event.preventDefault(); showSessionMenu(s,event.clientX,event.clientY); }}>
        <button type="button" className="session-item conversation-link" aria-current={s.id === selectedSessionId ? 'true' : undefined}
          title={s.workspacePath?`${title}\n${s.workspacePath}`:title} onClick={() => open(s.id)}
          onKeyDown={event => {
            if (event.key === 'F2' && canEdit) { event.preventDefault(); setDialog({kind:'rename-session', session:s}); }
            else if (event.key === 'Delete' && canEdit && !s.running) { event.preventDefault(); setDialog({kind:'delete-session',session:s}); }
            else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect=event.currentTarget.getBoundingClientRect(); showSessionMenu(s,rect.left+8,rect.bottom); }
          }}>
          <div className="conversation-icon">
            {s.running ? <span className="spinner" aria-label={t('sessions.running')} /> : <Icon name="message" size={15} />}
          </div>
          <div className="conversation-text">
            <div className="title">
              <span>{title}</span>
              {attention ? <span className="conversation-attention" role="img" aria-label={attentionTitle}
                title={attentionTitle}>{attention.emoji}{attention.text ? ` ${attention.text}` : ''}</span> : null}
              {waiting.some((w) => w.sessionId === s.id) ? <Icon name="shield" size={14} className="waiting-icon" role="img" aria-hidden={false} aria-label={t('sessions.needsYou')} /> : null}
              {s.forkedFrom ? <Icon name="fork" size={13} aria-label={t('sessions.forked')} /> : null}
            </div>
            {!grouped && s.workspacePath ? <div className="conversation-path">{s.workspacePath}</div> : null}
          </div>
          <time className="conversation-time" dateTime={new Date(s.updatedAt).toISOString()} title={t('sessions.updated', { time: fmtRelative(lang, t, s.updatedAt) })}>
            {fmtRelative(lang, t, s.updatedAt)}
          </time>
        </button>
        <button type="button" className="btn icon ghost small conversation-actions" aria-haspopup="menu" aria-expanded={sessionMenu?.id===s.id}
          aria-label={t('sessions.actionsNamed', { title })} title={t('sessions.actionsNamed', { title })}
          onClick={event => { const rect=event.currentTarget.getBoundingClientRect(); showSessionMenu(s,rect.right,rect.bottom); }}>
          <Icon name="more" size={16} />
        </button>
      </li>
    );
  }

  const projectCounts=(id:string)=>{
    const info=activity.get(id)??{total:0,running:0};
    return sessions!==null?<span className="project-counts">
      {info.running>0?<span className="project-running-count" role="img" aria-label={t('projects.runningCount',{count:info.running})} title={t('projects.runningCount',{count:info.running})}><span className="project-running-dot"/>{info.running}</span>:null}
      <span className="project-conversation-count" aria-label={t('projects.sessionCount',{count:info.total})} title={t('projects.sessionCount',{count:info.total})}>{info.total}</span>
    </span>:null;
  };
  function renderSessionArchive(projectId: string, projectName: string, level: number) {
    const id = sessionArchiveId(projectId);
    const historyId = sessionArchiveHistoryId(projectId);
    const all = projectArchivedSessions.get(projectId) ?? [];
    const { current: rows, history } = archived
      ? { current: all, history: [] }
      : splitArchiveVersions(all, projectSessions.get(projectId) ?? []);
    const expanded = projectExpansion[id] ?? archived;
    const historyExpanded = projectExpansion[historyId] ?? history.some(session => session.id === selectedSessionId);
    return <li className="project-folder" data-tree-level={level} data-open={expanded}>
      <div className="project-folder-row">
        <button type="button" className="project-folder-toggle btn ghost" aria-expanded={expanded} aria-controls={id}
          aria-label={t('projects.sessionArchiveNamed', { name: projectName })} onClick={() => setProjectOpen(id, !expanded)}>
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
          <span className="project-folder-icon"><Icon name="archive" size={16} /></span>
          <span className="project-folder-title">{t('projects.sessionArchive')}</span>
          {archivedSessions ? <span className="project-counts">
            <span className="project-conversation-count">{rows.length}</span>
          </span> : null}
        </button>
      </div>
      <ul className="project-session-list" id={id} hidden={!expanded}>
        {rows.map(session => renderSession(session, true, level + 1))}
        {history.length ? <li className="project-folder" data-tree-level={level + 1} data-open={historyExpanded}>
          <div className="project-folder-row">
            <button type="button" className="project-folder-toggle btn ghost" aria-expanded={historyExpanded}
              aria-controls={historyId} onClick={() => setProjectOpen(historyId, !historyExpanded)}>
              <Icon name={historyExpanded ? 'chevronDown' : 'chevronRight'} size={14} />
              <span className="project-folder-title">{t('projects.archiveSameTitleHistory')}</span>
              <span className="project-counts"><span className="project-conversation-count">{history.length}</span></span>
            </button>
          </div>
          <ul className="project-session-list" id={historyId} hidden={!historyExpanded}>
            {history.map(session => renderSession(session, true, level + 2))}
          </ul>
        </li> : null}
        {sessionArchiveError && !archivedSessions ? <li><ErrorAlert error={sessionArchiveError} /></li> : null}
        {!sessionArchiveError && !archivedSessions ? <li className="project-empty"><Spinner /></li> : null}
        {archivedSessions && !rows.length && !history.length ? <li className="project-empty">{t('projects.emptyArchived')}</li> : null}
      </ul>
    </li>;
  }
  function renderProjectGroup(grp: ConsoleProjectGroup, projectId: string, projectName: string, project: ConsoleProject | undefined, level: 1 | 2): ReactNode {
    if (archived) return null;
    const nodeKey = projectGroupNodeId(grp.id);
    const directSessions = grp.sessionIds
      .map(sid => activeById.get(sid))
      .filter((item): item is SessionInfo => Boolean(item));
    const childGroups = level === 1 ? (subgroupsByParent.get(grp.id) ?? []) : [];
    const childSessions = childGroups.flatMap(c =>
      c.sessionIds.map(sid => activeById.get(sid)).filter((item): item is SessionInfo => Boolean(item)),
    );
    const totalCount = directSessions.length + childSessions.length;
    if (statusFilter !== 'all' && totalCount === 0) return null;
    const runningCount = directSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0)
      + childSessions.reduce((acc, s) => acc + (s.running ? 1 : 0), 0);
    const needsAttention = directSessions.some(s => waitingSessionIds.has(s.id)) || childSessions.some(s => waitingSessionIds.has(s.id));
    const expanded = projectExpansion[nodeKey] !== false;
    const colorHex = (grp.color && GROUP_COLOR_HEX[grp.color]) || '#94a3b8';
    const menuOpen = groupMenu?.group.id === grp.id;
    const dropInside = dropTarget?.kind === 'group' && dropTarget.id === grp.id ? 'inside' : undefined;
    const canAcceptDraggedGroup = (cur: ConsoleDragItem | null) => {
      if (!cur || cur.kind !== 'group' || level !== 1 || cur.id === grp.id) return false;
      return (subgroupsByParent.get(cur.id) ?? []).length === 0;
    };
    return <li className={`agy-group-block console-group-block${level === 2 ? ' agy-subgroup-block' : ''}`} key={grp.id}
      data-group-level={level} data-menu-open={menuOpen ? 'true' : 'false'}
      style={{ '--agy-group-color': colorHex } as CSSProperties}>
      <div className="agy-group-row" draggable data-drop={dropInside}
        onDragStart={event => {
          if (!canStartRowDrag(event)) { event.preventDefault(); return; }
          dragItem.current = { kind: 'group', id: grp.id, projectId };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', grp.id);
        }}
        onDragOver={event => {
          const cur = dragItem.current;
          if (!cur) return;
          if (cur.kind !== 'session' && !canAcceptDraggedGroup(cur)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropTarget(prev => prev?.kind === 'group' && prev.id === grp.id ? prev : { kind: 'group', id: grp.id });
        }}
        onDragLeave={event => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget(prev => prev?.kind === 'group' && prev.id === grp.id ? null : prev);
        }}
        onDrop={event => {
          const cur = dragItem.current;
          if (!cur) return;
          event.preventDefault();
          if (cur.kind === 'session') moveSessionToGroup(cur.id, grp);
          else if (canAcceptDraggedGroup(cur)) reparentGroup(cur.id, projectId, grp.id);
          clearDrag();
        }}
        onDragEnd={clearDrag}
        onContextMenu={event => {
          event.preventDefault();
          setSessionMenu(null);
          setProjectMenu(null);
          setGroupMenu({ group: grp, projectId, projectName, project, x: event.clientX, y: event.clientY });
        }}>
        <button type="button" className="btn ghost agy-group-toggle project-folder-toggle" aria-expanded={expanded}
          title={`${projectName} / ${grp.name}`} onClick={() => setProjectOpen(nodeKey, !expanded)}>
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
        <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.newSession')} title={t('agy.group.newSession')}
          onClick={() => { setProjectOpen(projectId, true); setProjectOpen(nodeKey, true); setDialog({ kind: 'new', project, groupId: grp.id }); }}>
          <Icon name="plus" size={13} />
        </button>
        <button type="button" className="btn ghost icon small agy-folder-icon-btn"
          aria-label={t('agy.group.rename')} title={t('agy.group.rename')}
          onClick={event => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setSessionMenu(null);
            setProjectMenu(null);
            setGroupMenu({ group: grp, projectId, projectName, project, x: rect.right, y: rect.bottom });
          }}>
          <Icon name="more" size={13} />
        </button>
      </div>
      <ul className="project-session-list agy-group-sessions" hidden={!expanded}>
        {childGroups.map(child => renderProjectGroup(child, projectId, projectName, project, 2))}
        {(() => {
          const ordered = runningFirst(directSessions);
          const { visible, hidden } = sliceFolderSessions(nodeKey, ordered);
          return <>
            {visible.map(item => renderSession(item, true, level + 2))}
            {hidden > 0 ? <li><button type="button" className="btn ghost small sidebar-more-btn"
              onClick={() => setExpandedLists(prev => ({ ...prev, [nodeKey]: true }))}>
              {t('sidebar.showMore', { count: hidden })}
            </button></li> : expandedLists[nodeKey] && ordered.length > FOLDER_SESSION_CAP && !query.trim() ? (
              <li><button type="button" className="btn ghost small sidebar-more-btn"
                onClick={() => setExpandedLists(prev => ({ ...prev, [nodeKey]: false }))}>
                {t('sidebar.showLess')}
              </button></li>
            ) : null}
          </>;
        })()}
        {!directSessions.length && !childGroups.length && statusFilter === 'all' ? <li className="muted agy-group-empty">{t('agy.group.empty')}</li> : null}
      </ul>
    </li>;
  }

  const renderDefaultProject=()=>{
    const expanded=projectExpansion[DEFAULT_PROJECT_ID]??true;
    const title=t('projects.defaultProject');
    const group = projectSessions.get(DEFAULT_PROJECT_ID) ?? [];
    const pGroups = topGroupsByProject.get(DEFAULT_PROJECT_ID) ?? [];
    if (statusFilter !== 'all' && (activity.get(DEFAULT_PROJECT_ID)?.total ?? 0) === 0) return null;
    const dropInside = dropTarget?.kind === 'project' && dropTarget.id === DEFAULT_PROJECT_ID ? 'inside' : undefined;
    return <li key={DEFAULT_PROJECT_ID} className="project-folder default-project-folder" data-tree-level={1} data-open={expanded} data-current={selectedProjectId===DEFAULT_PROJECT_ID} data-running={(activity.get(DEFAULT_PROJECT_ID)?.running??0)>0}>
      <div className="project-folder-row" data-drop={dropInside}
        onDragOver={event => {
          if (!dragItem.current) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropTarget(prev => prev?.kind === 'project' && prev.id === DEFAULT_PROJECT_ID ? prev : { kind: 'project', id: DEFAULT_PROJECT_ID });
        }}
        onDragLeave={event => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget(prev => prev?.kind === 'project' && prev.id === DEFAULT_PROJECT_ID ? null : prev);
        }}
        onDrop={event => {
          const cur = dragItem.current;
          if (!cur) return;
          event.preventDefault();
          if (cur.kind === 'session') assignSessionToProject(cur.id, DEFAULT_PROJECT_ID);
          else if (cur.kind === 'group') reparentGroup(cur.id, DEFAULT_PROJECT_ID, null);
          clearDrag();
        }}>
        <button type="button" className="project-folder-toggle btn ghost" aria-expanded={expanded} aria-controls="project-sessions-default-project" aria-label={title} onClick={()=>setProjectOpen(DEFAULT_PROJECT_ID,!expanded)}>
          <Icon name={expanded?'chevronDown':'chevronRight'} size={14}/><span className="project-folder-icon"><Icon name="folder" size={16}/></span>
          <span className="project-folder-title" title={title}>{title}</span>{projectCounts(DEFAULT_PROJECT_ID)}
        </button>
        {!archived ? <button type="button" className="btn ghost small icon" aria-label={t('agy.group.create')} title={t('agy.group.create')}
          onClick={() => { setProjectOpen(DEFAULT_PROJECT_ID, true); setDialog({ kind: 'create-group', projectId: DEFAULT_PROJECT_ID, projectName: title }); }}>
          <Icon name="layers" size={14} />
        </button> : null}
        <button type="button" className="btn ghost small icon" aria-label={t('projects.newSessionIn',{name:title})} title={t('projects.newSessionIn',{name:title})} onClick={()=>{setProjectOpen(DEFAULT_PROJECT_ID,true);setDialog({kind:'new'});}}><Icon name="plus" size={16}/></button>
      </div>
      <ul id="project-sessions-default-project" className="project-session-list" hidden={!expanded}>
        {pGroups.map(grp => renderProjectGroup(grp, DEFAULT_PROJECT_ID, title, undefined, 1))}
        {(() => {
          const ordered = runningFirst(group);
          const { visible, hidden } = sliceFolderSessions(DEFAULT_PROJECT_ID, ordered);
          return <>
            {visible.map(item => renderSession(item, true, 2))}
            {hidden > 0 ? <li><button type="button" className="btn ghost small sidebar-more-btn"
              onClick={() => setExpandedLists(prev => ({ ...prev, [DEFAULT_PROJECT_ID]: true }))}>
              {t('sidebar.showMore', { count: hidden })}
            </button></li> : expandedLists[DEFAULT_PROJECT_ID] && ordered.length > FOLDER_SESSION_CAP && !query.trim() ? (
              <li><button type="button" className="btn ghost small sidebar-more-btn"
                onClick={() => setExpandedLists(prev => ({ ...prev, [DEFAULT_PROJECT_ID]: false }))}>
                {t('sidebar.showLess')}
              </button></li>
            ) : null}
          </>;
        })()}
        {!archived && sessions !== null && !group.length && !pGroups.length ? <li className="project-empty">{t('projects.empty')}</li> : null}
        {statusFilter === 'all' ? renderSessionArchive(DEFAULT_PROJECT_ID, title, 2) : null}
      </ul>
    </li>;
  };
  const renderProject = (item: ConsoleProject, index: number, level = 1, inArchive = false): ReactNode => {
    const expanded = projectExpansion[item.id] ?? (!inArchive && index === 0 && !item.parentId);
    const children = orderedProjects(item.id).filter(project => inArchive || !archivedProjects.has(project.id));
    const group = projectSessions.get(item.id) ?? [];
    const pGroups = topGroupsByProject.get(item.id) ?? [];
    if (statusFilter !== 'all' && (activity.get(item.id)?.total ?? 0) === 0) return null;
    const dropInside = dropTarget?.kind === 'project' && dropTarget.id === item.id ? 'inside' : undefined;
    return (
      <li key={item.id} className="project-folder" data-tree-level={level} data-open={expanded} data-current={item.id === selectedProjectId} data-running={(activity.get(item.id)?.running??0)>0} data-menu-open={projectMenu?.id===item.id}>
        <div className="project-folder-row" data-drop={dropInside}
          onDragOver={event => {
            if (!dragItem.current) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDropTarget(prev => prev?.kind === 'project' && prev.id === item.id ? prev : { kind: 'project', id: item.id });
          }}
          onDragLeave={event => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDropTarget(prev => prev?.kind === 'project' && prev.id === item.id ? null : prev);
          }}
          onDrop={event => {
            const cur = dragItem.current;
            if (!cur) return;
            event.preventDefault();
            if (cur.kind === 'session') assignSessionToProject(cur.id, item.id);
            else if (cur.kind === 'group') reparentGroup(cur.id, item.id, null);
            clearDrag();
          }}
          onContextMenu={event=>{event.preventDefault();showProjectMenu(item.id,event.clientX,event.clientY);}}>
          <button type="button" className="project-folder-toggle btn ghost"
            aria-expanded={expanded} aria-controls={`project-sessions-${item.id}`}
            aria-label={item.name} title={item.path} onClick={() => setProjectOpen(item.id, !expanded)}>
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
            <span className="project-folder-icon"><Icon name="folder" size={16} /></span>
            <span className="project-folder-title" title={item.name}>{item.name}</span>
            {projectCounts(item.id)}
          </button>
          <button type="button" className="btn ghost small icon"
            aria-label={t('projects.newSessionIn', { name: item.name })}
            title={t('projects.newSessionIn', { name: item.name })}
            onClick={() => { setProjectOpen(item.id, true); setDialog({ kind: 'new', project: item }); }}>
            <Icon name="plus" size={16} />
          </button>
          <button type="button" className="btn ghost icon small project-more" aria-haspopup="menu" aria-expanded={projectMenu?.id===item.id}
            aria-label={t('projects.actionsNamed',{name:item.name})} title={t('projects.actionsNamed',{name:item.name})}
            onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();showProjectMenu(item.id,rect.right,rect.bottom);}}><Icon name="more" size={15}/></button>
        </div>
        <ul className="project-session-list" id={`project-sessions-${item.id}`} hidden={!expanded}>
          {pGroups.map(grp => renderProjectGroup(grp, item.id, item.name, item, 1))}
          {group.filter(s=>s.running).map(s=>renderSession(s,true,level+1))}
          {children.map((child, childIndex) => renderProject(child, childIndex, level + 1, inArchive))}
          {(() => {
            const idle = group.filter(s => !s.running);
            const { visible, hidden } = sliceFolderSessions(item.id, idle);
            return <>
              {visible.map(s => renderSession(s, true, level + 1))}
              {hidden > 0 ? <li><button type="button" className="btn ghost small sidebar-more-btn"
                onClick={() => setExpandedLists(prev => ({ ...prev, [item.id]: true }))}>
                {t('sidebar.showMore', { count: hidden })}
              </button></li> : expandedLists[item.id] && idle.length > FOLDER_SESSION_CAP && !query.trim() ? (
                <li><button type="button" className="btn ghost small sidebar-more-btn"
                  onClick={() => setExpandedLists(prev => ({ ...prev, [item.id]: false }))}>
                  {t('sidebar.showLess')}
                </button></li>
              ) : null}
            </>;
          })()}
          {!archived && sessions !== null && !group.length && !children.length && !pGroups.length ? <li className="project-empty">{t('projects.empty')}</li> : null}
          {statusFilter === 'all' ? renderSessionArchive(item.id, item.name, level + 1) : null}
        </ul>
      </li>
    );
  };

  return (
    <div className={`console ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`} style={{ '--session-sidebar-width': `${panel.width}px`, '--session-sidebar-min': `${panel.min}px` } as CSSProperties}>
      {sidebarOpen ? <div className="scrim only-mobile" onClick={closeSidebar} /> : null}
      <aside id="session-sidebar" className={`sidebar project-sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={t('sessions.title')} aria-hidden={!sidebarExpanded} inert={!sidebarExpanded}>
        <PanelResizer edge="right" controls="session-sidebar" label={t('layout.resizeSessions')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
        <div className="sidebar-head">
          <div className="project-sidebar-top session-sidebar-toolbar" ref={panel.toolbarRef}>
            <div className="seg project-session-filter" role="group" aria-label={t('sessions.title')}>
              <button type="button" aria-pressed={!archived} onClick={()=>setArchived(false)}>{t('sessions.active')}</button>
              <button type="button" aria-pressed={archived} onClick={()=>setArchived(true)}>{t('sessions.archived')}</button>
            </div>
            <SidebarNewMenu onProject={() => setDialog({ kind: 'add-project' })}
              onSession={() => { setProjectOpen(DEFAULT_PROJECT_ID, true); setDialog({ kind: 'new' }); }} />
            <button type="button" className="btn ghost icon small" aria-label={t('projects.collapseAll')} title={t('projects.collapseAll')}
              onClick={collapseProjects}><Icon name="compress" size={15} /></button>
            <button type="button" className="btn ghost icon only-mobile" onClick={closeSidebar} aria-label={t('sessions.hideSidebar')} title={t('sessions.hideSidebar')} aria-controls="session-sidebar">
              <Icon name="panelLeft" size={18} />
            </button>
          </div>
          <ErrorAlert error={projectError} />
          <div className="search">
            <Icon name="search" size={16} />
            <input type="search" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sessions.search')} aria-label={t('sessions.search')} />
          </div>
          {!archived ? <SidebarFilters filters={['all', 'running', 'attention']} counts={statusCounts}
            value={statusFilter} onChange={setStatusFilter} onLocate={selectedSessionId ? locateCurrentSession : undefined}
            collabDenoise={{ active: collabFilter.hideWorkers, count: collabWorkerCount, onToggle: collabFilter.toggleHideWorkers }} /> : null}
        </div>
        {waitingElsewhere.length > 0 ? (
          <div className="alert warn waiting" role="status">
            <Icon name="shield" />
            <div>
              <div>{t('sessions.waiting')}</div>
              {waitingElsewhere.map((w) => (
                <button key={w.sessionId} type="button" className="link-btn" onClick={() => open(w.sessionId)}>
                  {t('sessions.waitingItem', { title: titleOf(w.sessionId), count: w.count })}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {error ? <div style={{ padding: 10 }}><ErrorAlert error={error} /></div> : null}
        {sidebarNotice ? <div className="sidebar-notice" role="status">
          <Icon name="check" size={15} /><span>{sidebarNotice}</span>
          <button type="button" className="btn ghost icon small" onClick={() => setSidebarNotice('')} aria-label={t('common.close')}><Icon name="x" size={14} /></button>
        </div> : null}
        <ul className="session-list" ref={listRef} onScroll={event=>{if(!query.trim()&&loadedListIdentity===scrollIdentity+':'&&restoredScroll.current===scrollIdentity)saveSidebarValue(sidebarOwner,scrollArea,event.currentTarget.scrollTop);}}>
          {query.trim() ? (
            <>
              <li className="search-heading">{t('search.messages')}</li>
              {searchingMessages ? <li className="search-heading"><Spinner label={t('search.searching')} /></li> : null}
              {!searchingMessages && messageMatches.length === 0 ? <li className="search-heading muted">{t('search.noMessages')}</li> : null}
              {messageMatches.map((match) => (
                <li key={`message-${match.entryId}`}>
                  <button type="button" className="session-item message-search-hit" onClick={() => openMatch(match)}>
                    <div className="title"><span>{match.sessionTitle || t('sessions.untitled')}</span></div>
                    <div className="meta">{t(match.role === 'user' ? 'search.user' : 'search.assistant')} · {fmtRelative(lang, t, match.createdAt)}</div>
                    <div className="search-snippet"><HighlightedText text={match.snippet} query={query.trim()} /></div>
                    <span className="search-jump">{t('search.jump')}</span>
                  </button>
                </li>
              ))}
              {nextMatchCursor ? <li><button type="button" className="btn small" disabled={loadingMatches} onClick={() => void loadMoreMatches()}>{t(loadingMatches ? 'common.loading' : 'search.more')}</button></li> : null}
              <li className="search-heading">{t('search.sessions')}</li>
              {sessions?.length === 0 ? <li className="search-heading muted">{t('sessions.emptySearch')}</li> : null}
            </>
          ) : null}
          {query.trim() ? sessions?.map(item => renderSession(item)) : (
            <>
              <li className="sidebar-project-section">
                <ul className="project-tree">
                  {topProjects.map((item, index) => renderProject(item, index))}
                  {renderDefaultProject()}
                  {archivedRoots.length ? <li className="project-folder" data-tree-level={1} data-open={archiveExpanded}>
                    <div className="project-folder-row">
                      <button type="button" className="project-folder-toggle btn ghost" aria-expanded={archiveExpanded}
                        aria-controls="archived-project-list" onClick={() => setProjectOpen(ARCHIVED_PROJECTS_ID, !archiveExpanded)}>
                        <Icon name={archiveExpanded ? 'chevronDown' : 'chevronRight'} size={14} />
                        <span className="project-folder-icon"><Icon name="archive" size={16} /></span>
                        <span className="project-folder-title">{t('projects.archivedProjects')}</span>
                      </button>
                    </div>
                    <ul id="archived-project-list" className="project-session-list" hidden={!archiveExpanded}>
                      {applyProjectOrder(projectArchive, archivedRoots).map((item, index) => renderProject(item, index, 2, true))}
                    </ul>
                  </li> : null}
                </ul>
              </li>
            </>
          )}
          {sessions === null && !query.trim() ? <li className="project-empty"><Spinner /></li> : null}
        </ul>
      </aside>

      <div className="conversation-stage">
        {[...views.values()].map(view => {
          const { session } = view;
          const current = session.id === selectedSessionId;
          const address = current ? path : view.address;
          const params = new URLSearchParams(address.split('?')[1]);
          const entryId = Number(params.get('message'));
          const searchTarget = Number.isSafeInteger(entryId) && entryId > 0
            ? { entryId, query: (params.get('q') ?? '').slice(0, 200), revision: current ? jumpRevision : view.revision, outline: params.get('source') === 'outline' }
            : undefined;
          return <RetainedConversation key={session.id} address={address} current={current}>
            <SessionView
              session={session}
              project={projectForPath(projectsByPath, session.workspacePath)}
              searchTarget={searchTarget}
              sideChatTarget={params.get('side')}
              liveUpdates={active && (current || recent.includes(session.id))}
              onOutlineJump={(entryId) => { navigate(`/s/${session.id}${qs({ message: entryId, source: 'outline' })}`); markJump(session.id); }}
              workspaceRoot={workspaceRoot}
              models={models}
              onSessionUpdated={onSessionUpdated}
              onSessionCreated={created => onSessionCreated(created, session.id)}
              onDeleted={() => {
                forget(session.id);
                if (routeIsCurrent(session.id)) navigate('/', true);
                void load();
              }}
              onToggleSidebar={toggleSidebar}
              sidebarExpanded={sidebarExpanded}
              onImport={() => (canImport ? setDialog({ kind: 'import' }) : undefined)}
            />
          </RetainedConversation>;
        })}
        {!selected ? (
          <div className="main">
            <div className="session-head">
              <button type="button" className="btn ghost icon small session-sidebar-toggle" onClick={toggleSidebar} aria-label={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} title={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} aria-controls="session-sidebar" aria-expanded={sidebarExpanded}>
                <Icon name="panelLeft" />
              </button>
              <h2>{t('sessions.title')}</h2>
            </div>
            <div className="center-page" style={{ flex: 1 }}>
              <div className="empty">
                <p>{t('session.pick')}</p>
                <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'new' })}>
                  <Icon name="plus" size={16} />
                  {t('sessions.new')}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {dialog?.kind === 'new' ? (
        <NewSessionDialog
          project={dialog.project}
          projects={projects}
          onClose={() => setDialog(null)}
          onCreated={(s) => {
            const targetGroupId = dialog.groupId;
            if (targetGroupId) {
              const targetGrp = groupById.get(targetGroupId);
              if (targetGrp) moveSessionToGroup(s.id, targetGrp);
            }
            setDialog(null);
            setStatusFilter('all');
            setQuery('');
            onSessionCreated(s);
            setSidebarOpen(false);
          }}
        />
      ) : null}
      {dialog?.kind === 'create-group' ? <ProjectGroupDialog projectName={dialog.projectName}
        parentGroupName={dialog.parentGroup?.name}
        defaultColor={dialog.parentGroup?.color}
        onClose={() => setDialog(null)}
        onSave={({ name, color }) => createGroup(dialog.projectId, name, color, dialog.parentGroup?.id ?? null)} /> : null}
      {dialog?.kind === 'rename-group' ? <ProjectGroupDialog projectName={dialog.projectName}
        initial={{ name: dialog.group.name, color: dialog.group.color }}
        onClose={() => setDialog(null)}
        onSave={({ name, color }) => renameGroup(dialog.group.id, name, color)} /> : null}
      {dialog?.kind === 'dissolve-group' ? <ConfirmDialog title={t('agy.group.dissolve')}
        message={t('agy.group.dissolveConfirm', { name: dialog.group.name })}
        confirmLabel={t('agy.group.dissolve')} danger onClose={() => setDialog(null)}
        onConfirm={async () => {
          dissolveGroup(dialog.group.id);
          setDialog(null);
        }} /> : null}
      {dialog?.kind === 'add-project' ? <AddProjectDialog parentProject={dialog.project} onClose={() => setDialog(null)} onAdded={item => {
        setProjects(current => [...current.filter(value => value.id !== item.id), item]);
        void get<{ projects: ConsoleProject[] }>('/api/projects').then(result => setProjects(applyProjectNameOverrides(result.projects))).catch(setProjectError);
        if (item.parentId) setProjectOpen(item.parentId, true);
        setProjectError(null);
        setProjectOpen(item.id, true);
        setArchived(false);
        setQuery('');
        setDialog({ kind: 'project-settings', project: item });
      }} /> : null}
      {dialog?.kind === 'rename-project' ? <RenameProjectDialog project={dialog.project} onClose={() => setDialog(null)} onRenamed={updated => {
        setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
        setSidebarNotice(t('projects.renamed', { name: updated.name }));
        setDialog(null);
      }} /> : null}
      {dialog?.kind === 'project-settings' ? <ProjectSettingsDialog key={dialog.project.id} project={dialog.project}
        onAddSubproject={dialog.project.parentId ? undefined : () => setDialog({ kind: 'add-project', project: dialog.project })}
        onRenamed={updated => {
          setProjects(current => current.map(item => item.id === updated.id ? { ...item, name: updated.name } : item));
        }}
        onClose={() => setDialog(null)} onRemoved={() => {
          const removed = dialog.project;
          setProjects(current => current.filter(item => item.id !== removed.id).map(item => item.parentId === removed.id ? { ...item, parentId: removed.parentId } : item));
          void get<{ projects: ConsoleProject[] }>('/api/projects').then(result => setProjects(applyProjectNameOverrides(result.projects))).catch(setProjectError);
          setSidebarNotice(t('projects.removed', { name: removed.name }));
          setDialog(null);
        }} /> : null}
      {projectMenu&&menuProject?<ContextMenu key={menuProject.id} x={projectMenu.x} y={projectMenu.y} label={t('projects.actionsNamed',{name:menuProject.name})} onClose={()=>setProjectMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setProjectOpen(menuProject.id,true);setDialog({kind:'new',project:menuProject});}}><Icon name="plus" size={15}/>{t('sessions.new')}</button>
        {!archived ? <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setProjectOpen(menuProject.id,true);setDialog({kind:'create-group',projectId:menuProject.id,projectName:menuProject.name});}}><Icon name="layers" size={15}/>{t('agy.group.create')}</button> : null}
        {!menuProject.parentId?<button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'add-project',project:menuProject});}}><Icon name="folderPlus" size={15}/>{t('projects.addSubproject')}</button>:null}
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'rename-project',project:menuProject});}}><Icon name="edit" size={15}/>{t('projects.rename')}</button>
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'project-settings',project:menuProject});}}><Icon name="sliders" size={15}/>{t('projects.manage')}</button>
        {menuIndex >= 0 && menuSiblings.length > 1 ? <>
          <button type="button" role="menuitem" disabled={menuIndex === 0} onClick={() => moveProject(-1)}>{t('projects.moveUp')}</button>
          <button type="button" role="menuitem" disabled={menuIndex === menuSiblings.length - 1} onClick={() => moveProject(1)}>{t('projects.moveDown')}</button>
        </> : null}
        <button type="button" role="menuitem" onClick={() => toggleArchivedProject(menuProject.id)}>
          <Icon name={archivedProjects.has(menuProject.id) ? 'folder' : 'archive'} size={15} />
          {t(archivedProjects.has(menuProject.id) ? 'projects.restoreProject' : 'projects.archiveProject')}
        </button>
      </ContextMenu>:null}
      {groupMenu ? <ContextMenu key={groupMenu.group.id} x={groupMenu.x} y={groupMenu.y} label={groupMenu.group.name} onClose={() => setGroupMenu(null)}>
        <button type="button" role="menuitem" onClick={() => {
          const { group, projectId, project } = groupMenu;
          setGroupMenu(null);
          setProjectOpen(projectId, true);
          setProjectOpen(projectGroupNodeId(group.id), true);
          setDialog({ kind: 'new', project, groupId: group.id });
        }}><Icon name="plus" size={14} />{t('agy.group.newSession')}</button>
        {!groupMenu.group.parentGroupId ? <button type="button" role="menuitem" onClick={() => {
          const { group, projectId, projectName } = groupMenu;
          setGroupMenu(null);
          setProjectOpen(projectId, true);
          setProjectOpen(projectGroupNodeId(group.id), true);
          setDialog({ kind: 'create-group', projectId, projectName, parentGroup: group });
        }}><Icon name="layers" size={14} />{t('agy.group.createSub')}</button> : <button type="button" role="menuitem" onClick={() => {
          const { group, projectId } = groupMenu;
          setGroupMenu(null);
          reparentGroup(group.id, projectId, null);
        }}><Icon name="arrowUp" size={14} />{t('agy.group.promote')}</button>}
        <button type="button" role="menuitem" onClick={() => {
          const { group, projectName } = groupMenu;
          setGroupMenu(null);
          setDialog({ kind: 'rename-group', group, projectName });
        }}><Icon name="edit" size={14} />{t('agy.group.rename')}</button>
        {[...groupMenu.group.sessionIds, ...(subgroupsByParent.get(groupMenu.group.id) ?? []).flatMap(c => c.sessionIds)].some(sid => {
          const s = sessions?.find(item => item.id === sid);
          return s && s.archivedAt === null && !s.running && editable(s);
        }) ? <button type="button" role="menuitem" disabled={groupArchiving} onClick={() => {
          const { group } = groupMenu;
          setGroupMenu(null);
          void archiveGroupSessions(group);
        }}><Icon name="archive" size={14} />{t('agy.group.archiveAll')}</button> : null}
        <button type="button" role="menuitem" className="danger" onClick={() => {
          const { group } = groupMenu;
          setGroupMenu(null);
          setDialog({ kind: 'dissolve-group', group });
        }}><Icon name="trash" size={14} />{t('agy.group.dissolve')}</button>
      </ContextMenu> : null}
      {sessionMenu && menuSession ? <ContextMenu key={menuSession.id} x={sessionMenu.x} y={sessionMenu.y} label={t('sessions.actionsNamed',{title: menuSession.title || t('sessions.untitled')})} onClose={()=>setSessionMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);open(menuSession.id);}}><Icon name="message" size={15}/>{t('common.open')}</button>
        {groupBySession.has(menuSession.id) ? <button type="button" role="menuitem" onClick={() => {
          const id = menuSession.id;
          setSessionMenu(null);
          removeSessionFromGroup(id);
        }}><Icon name="x" size={15} />{t('agy.group.removeMember')}</button> : null}
        {sessionProjectOverrides[menuSession.id] ? <button type="button" role="menuitem" onClick={() => {
          const id = menuSession.id;
          setSessionMenu(null);
          assignSessionToProject(id, null);
        }}><Icon name="undo" size={15} />{t('agy.sessionResetProject')}</button> : null}
        {editable(menuSession) ? <>
          <button type="button" role="menuitem" onClick={() => {setSessionMenu(null);setDialog({kind:'attention',session:menuSession});}}>
            <Icon name="bookmark" size={15} />{t('attention.title')}
          </button>
          <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);setDialog({kind:'rename-session',session:menuSession});}}><Icon name="edit" size={15}/>{t('session.rename')}</button>
          <button type="button" role="menuitem" disabled={menuSession.running} onClick={()=>void archiveSession(menuSession)}><Icon name="archive" size={15}/>{t(menuSession.archivedAt === null ? 'session.archive' : 'session.unarchive')}</button>
          <button type="button" role="menuitem" className="danger" disabled={menuSession.running} onClick={()=>{setSessionMenu(null);setDialog({kind:'delete-session',session:menuSession});}}><Icon name="trash" size={15}/>{t('session.delete')}</button>
        </> : null}
      </ContextMenu> : null}
      {dialog?.kind === 'attention' ? <AttentionLabelDialog key={dialog.session.id}
        session={{ ...dialog.session, attentionLabel: dialog.session.attentionLabel ?? localAttention.labels[dialog.session.id] }}
        onClose={() => setDialog(null)} onSave={async label => {
          localAttention.save(dialog.session.id, label);
          setDialog(null);
        }} /> : null}
      {dialog?.kind === 'rename-session' ? <RenameDialog key={dialog.session.id} session={dialog.session} onClose={()=>setDialog(null)} onDone={s=>{++requestVersion.current;onSessionUpdated(s);setDialog(null);if(query.trim())void load();}}/> : null}
      {dialog?.kind === 'delete-session' ? <DeleteSessionDialog session={dialog.session}
        onClose={() => setDialog(null)} onDeleted={() => {
          const removed = dialog.session;
          forget(removed.id);
          if (routeIsCurrent(removed.id)) navigate('/', true);
          setSessions(current => current?.filter(item => item.id !== removed.id) ?? null);
          setArchivedSessions(current => current?.filter(item => item.id !== removed.id) ?? null);
          setSidebarNotice(t('sessions.removed'));
          void load();
        }} /> : null}
      {dialog?.kind === 'import' ? (
        <ImportDialog
          onClose={() => setDialog(null)}
          onImported={(s) => {
            setDialog(null);
            void load();
            open(s.id);
          }}
        />
      ) : null}
    </div>
  );
}
