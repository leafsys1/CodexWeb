import { SidebarFilters, SidebarNewMenu } from '../../components/SidebarActions';
import { useCollabSidebarFilter } from '../collab/useCollabSidebarFilter';
import { readConversationOrder, readExpansion, readProjectIds, applyProjectOrder, readSidebarValue, recentSessionOrder, revealProjectPath, saveSidebarValue, runningFirst, projectActivity, splitArchiveVersions, moveSidebarItem } from './sidebarState';
import { discardMainDraft } from './mainChatDraft';
import { forgetConversationView } from './conversationViewState';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { MAX_SESSION_SELECTION, type ApprovalInfo, type ConsoleProject, type MessageSearchMatch, type MessageSearchResult, type ModelInfo, type PendingQuestion, type SessionArchiveBatchResult, type SessionCollection, type SessionInfo } from '../../../../shared/api.js';
import { ApiFailure, del, get, patch, post, qs } from '../../api';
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
import { SessionCollectionDialog } from './SessionCollectionDialog';
import { AttentionLabelDialog } from './AttentionLabelDialog';
import { useLocalAttentionLabels } from './localAttentionLabels';
import { useSidebarDrag } from './useSidebarDrag';

const DEFAULT_PROJECT_ID='default-project';
const ARCHIVED_PROJECTS_ID = 'archived-projects';
const sessionArchiveId = (projectId: string) => 'session-archive-' + projectId;
const sessionArchiveHistoryId = (projectId: string) => 'session-archive-history-' + projectId;
const collectionTreeId = (id: string) => 'session-collection-' + id;

type ConversationView = { session: SessionInfo; address: string; revision: number };
type SidebarList = { id: string; ids: string[] };

function projectForPath(projects: Map<string, ConsoleProject>, workspacePath?: string | null) {
  let folder = workspacePath || '';
  while (folder) {
    const project = projects.get(folder);
    if (project) return project;
    const parent = folder.lastIndexOf('/');
    folder = parent === -1 ? '' : folder.slice(0, parent);
  }
}

function groupSessions(projects: Map<string, ConsoleProject>, rows: readonly SessionInfo[]) {
  const groups = new Map<string, SessionInfo[]>();
  for (const session of rows) {
    const id = projectForPath(projects, session.workspacePath)?.id ?? DEFAULT_PROJECT_ID;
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
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'attention'>('all');
  const FOLDER_SESSION_CAP = 10;
  const locateCurrentSession = () => {
    if (!selectedSessionId) return;
    setStatusFilter('all');
    setQuery('');
    if (selectedCollection) setProjectOpen(collectionTreeId(selectedCollection.id), true);
    else if (selectedProjectId) {
      const ids = [selectedProjectId];
      let parent = projectsById.get(selectedProjectId)?.parentId;
      while (parent && !ids.includes(parent)) {
        ids.push(parent);
        parent = projectsById.get(parent)?.parentId;
      }
      if (ids.some(id => archivedProjects.has(id))) ids.push(ARCHIVED_PROJECTS_ID);
      if (selected?.archivedAt != null) ids.push(sessionArchiveId(selectedProjectId));
      setProjectExpansion(prev => revealProjectPath(prev, ids, true));
    }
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
  const loadAbortRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);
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
    { kind: 'new' | 'import' | 'add-project'; project?: ConsoleProject }
    | { kind: 'project-settings' | 'rename-project'; project: ConsoleProject }
    | { kind: 'delete-session' | 'rename-session' | 'attention'; session: SessionInfo }
    | { kind: 'collect'; ids: string[] }
    | { kind: 'rename-collection' | 'dissolve-collection'; folder: SessionCollection }
    | { kind: 'batch-archive'; sessions: SessionInfo[]; archived: boolean }
    | null
  >(null);
  const [sessionMenu, setSessionMenu] = useState<{ id: string; x: number; y: number; list?: SidebarList } | null>(null);
  const [projectMenu,setProjectMenu]=useState<{id:string;x:number;y:number}|null>(null);
  const [folderMenu, setFolderMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [collections, setCollections] = useState<SessionCollection[]>([]);
  const [revealFolderId, setRevealFolderId] = useState<string | null>(null);
  const [collectionsAvailable, setCollectionsAvailable] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState(() => new Map<string, SessionInfo>());
  const [batchFailures, setBatchFailures] = useState<Array<{ title: string; code: SessionArchiveBatchResult['failed'][number]['code'] }>>([]);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const collabFilter = useCollabSidebarFilter('codex', active);
  const [projectsLoaded,setProjectsLoaded]=useState(false);
  const [projectError, setProjectError] = useState<unknown>(null);
  const [sidebarNotice, setSidebarNotice] = useState('');
  const [projectExpansion, setProjectExpansion] = useState<Record<string,boolean>>(()=>readExpansion(sidebarOwner));
  const expansionOwner=useRef(sidebarOwner);
  const [projectOrder, setProjectOrder] = useState(() => readProjectIds(sidebarOwner, 'project-order'));
  const [projectArchive, setProjectArchive] = useState(() => readProjectIds(sidebarOwner, 'archived-projects'));
  const [conversationOrder, setConversationOrder] = useState(() => readConversationOrder(sidebarOwner));
  const dragRow = useSidebarDrag();
  useEffect(() => {
    if (expansionOwner.current === sidebarOwner) return;
    expansionOwner.current = sidebarOwner;
    setProjectExpansion(readExpansion(sidebarOwner));
    setProjectOrder(readProjectIds(sidebarOwner, 'project-order'));
    setProjectArchive(readProjectIds(sidebarOwner, 'archived-projects'));
    setConversationOrder(readConversationOrder(sidebarOwner));
    setCollections([]);
    setCollectionsAvailable(false);
    setSelecting(false);
    setSelection(new Map());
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

  const collectionBySession = useMemo(() => new Map(collections.flatMap(folder => folder.sessions.map(session => [session.id, folder] as const))), [collections]);
  const selectedCollection = selectedSessionId ? collectionBySession.get(selectedSessionId) : undefined;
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
  useEffect(()=>{
    if (selectedCollection) return;
    if(revealState.current.sessionId!==selectedSessionId) revealState.current={sessionId:selectedSessionId,force:true,revealed:false};
    if(revealState.current.revealed||selected?.id!==selectedSessionId||!selectedProjectId)return;
    const ids:string[]=selectedProjectId===DEFAULT_PROJECT_ID?[DEFAULT_PROJECT_ID]:[];let project=projectsById.get(selectedProjectId);
    while(project&&!ids.includes(project.id)){ids.push(project.id);project=project.parentId?projectsById.get(project.parentId):undefined;}
    if (ids.some(id => archivedProjects.has(id))) ids.push(ARCHIVED_PROJECTS_ID);
    if (selected?.archivedAt != null) ids.push(sessionArchiveId(selectedProjectId));
    if(!ids.length)return;
    const force=revealState.current.force;revealState.current.revealed=true;
    setProjectExpansion(prev=>{const next=revealProjectPath(prev,ids,force);if(next!==prev)saveSidebarValue(sidebarOwner,'project-expansion',next);return next;});
  },[selectedSessionId,selected?.id,selected?.archivedAt,selectedProjectId,selectedCollection,projectsById,archivedProjects,sidebarOwner]);


  const activeProjectSessions = useMemo(() => groupSessions(projectsByPath,
    archived ? [] : (sessions ?? []).filter(session => session.archivedAt === null)), [sessions, projectsByPath, archived]);
  const projectSessions = useMemo(() => new Map([...activeProjectSessions].map(([id, rows]) =>
    [id, rows.filter(session => !collectionBySession.has(session.id))])), [activeProjectSessions, collectionBySession]);
  const projectArchivedSessions = useMemo(() => groupSessions(projectsByPath,
    (archivedSessions ?? []).filter(session => !collectionBySession.has(session.id))), [archivedSessions, projectsByPath, collectionBySession]);
  const activity = useMemo(() => {
    const moved = new Set(archivedRoots.map(project => project.id));
    const visibleTree = projects.map(project => moved.has(project.id) ? { ...project, parentId: undefined } : project);
    return projectActivity(visibleTree, archived ? projectArchivedSessions : projectSessions);
  }, [projects, projectSessions, projectArchivedSessions, archived, archivedRoots]);
  const orderedProjects = (parent?: string) => {
    const siblings = childrenByParent.get(parent) ?? [];
    const baseline = parent ? runningFirst(siblings.map(project => ({ ...project, running: (activity.get(project.id)?.running ?? 0) > 0 }))) : siblings;
    return applyProjectOrder(projectOrder, baseline);
  };
  const topProjects = orderedProjects().filter(project => !archivedProjects.has(project.id));
  const defaultOpenProject = projects.find(project => !project.parentId && !archivedProjects.has(project.id))?.id;
  const archiveExpanded = projectExpansion[ARCHIVED_PROJECTS_ID] ?? false;
  function collapseProjects() {
    const ids = [...projects.map(project => project.id), DEFAULT_PROJECT_ID];
    const next = Object.fromEntries([...ids, ...ids.map(sessionArchiveId), ...ids.map(sessionArchiveHistoryId),
      ...collections.map(folder => collectionTreeId(folder.id)), ARCHIVED_PROJECTS_ID]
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
  function moveProject(ids: string[], id: string, target: string, after: boolean) {
    const moved = moveSidebarItem(ids, id, target, after);
    const next = [...projectOrder.filter(value => !ids.includes(value)), ...moved];
    setProjectOrder(next);
    saveSidebarValue(sidebarOwner, 'project-order', next);
    setProjectMenu(null);
  }
  const showProjectMenu=(id:string,x:number,y:number)=>{setSessionMenu(null);setFolderMenu(null);setProjectMenu({id,x,y});};


  useEffect(() => {
    let active = true;setProjectsLoaded(false);
    get<{ projects: ConsoleProject[] }>('/api/projects')
      .then(result => { if (active) { setProjects(applyProjectNameOverrides(result.projects)); setProjectError(null);setProjectsLoaded(true); } })
      .catch(err => { if (active) {setProjectError(err);setProjectsLoaded(true);} });
    return () => { active = false; };
  }, [key?.id]);

  useEffect(() => subscribeProjectRename(updated => {
    setProjects(current => current.map(item => (item.id === updated.id ? { ...item, name: updated.name } : item)));
  }), []);

  const load = useCallback(async (opts?: { background?: boolean; includeArchived?: boolean }) => {
    const now = performance.now();
    const term = query.trim();
    if (opts?.background && (term || loadInFlight.current || now - lastLoadAt.current < 3_000)) return;
    loadAbortRef.current?.abort();
    moreAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    loadInFlight.current = true;
    lastLoadAt.current = now;
    const version = ++requestVersion.current;
    setSearchingMessages(Boolean(term));
    if (!term) {
      void get<{ collections: SessionCollection[] }>('/api/session-collections', controller.signal).then(result => {
        if (controller.signal.aborted || version !== requestVersion.current) return;
        setCollections(result.collections);
        setCollectionsAvailable(true);
      }).catch(error => {
        if (!controller.signal.aborted && version === requestVersion.current && error instanceof ApiFailure && error.status === 404) setCollectionsAvailable(false);
      });
    }
    const shouldLoadArchived = !archived && !term && (
      opts?.includeArchived ||
      lastArchivedLoadAt.current === 0 ||
      now - lastArchivedLoadAt.current >= 60_000
    );
    if (shouldLoadArchived) {
      lastArchivedLoadAt.current = now;
      void get<{ sessions: SessionInfo[] }>('/api/sessions?archived=1', controller.signal).then(result => {
        if (controller.signal.aborted || version !== requestVersion.current) return;
        setArchivedSessions(result.sessions);
        setSessionArchiveError(null);
      }).catch(error => { if (!controller.signal.aborted && version === requestVersion.current) setSessionArchiveError(error); });
    }
    try {
      const [res, matches] = await Promise.all([
        get<{ sessions: SessionInfo[]; workspaceRoot: string }>(`/api/sessions${qs({ archived: archived ? 1 : undefined, q: term || undefined })}`, controller.signal),
        term ? get<MessageSearchResult>(`/api/sessions/search${qs({ q: term, archived: archived ? 1 : undefined })}`, controller.signal) : Promise.resolve({ matches: [], nextCursor: null }),
      ]);
      if (controller.signal.aborted || version !== requestVersion.current) return;
      const rows = res.sessions;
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
      if (controller.signal.aborted || version !== requestVersion.current) return;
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
    loadAbortRef.current?.abort();
    moreAbortRef.current?.abort();
    setMessageMatches([]);
    setNextMatchCursor(null);
    setSearchingMessages(Boolean(query.trim()));
    setLoadingMatches(false);
    const timer = setTimeout(() => void load(), query ? 350 : 0);
    return () => {
      clearTimeout(timer);
      ++requestVersion.current;
      loadAbortRef.current?.abort();
      moreAbortRef.current?.abort();
    };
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

  useLayoutEffect(() => {
    if (!revealFolderId || query.trim()) return;
    const heading = listRef.current?.querySelector<HTMLElement>(`button[aria-controls="${collectionTreeId(revealFolderId)}"]`);
    heading?.scrollIntoView({ block: 'nearest' });
    setRevealFolderId(null);
  }, [collections, query, revealFolderId]);

  const loadMoreMatches = async () => {
    if (!nextMatchCursor || loadingMatches) return;
    const version = requestVersion.current;
    moreAbortRef.current?.abort();
    const controller = new AbortController();
    moreAbortRef.current = controller;
    setLoadingMatches(true);
    try {
      const page = await get<MessageSearchResult>(`/api/sessions/search${qs({ q: query.trim(), archived: archived ? 1 : undefined, before: nextMatchCursor })}`, controller.signal);
      if (controller.signal.aborted || version !== requestVersion.current) return;
      setMessageMatches((prev) => [...new Map([...prev, ...page.matches].map((m) => [m.entryId, m])).values()]);
      setNextMatchCursor(page.nextCursor);
    } catch (err) {
      if (!controller.signal.aborted && version === requestVersion.current) setError(err);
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
    setCollections(prev => prev.map(folder => folder.sessions.some(session => session.id === s.id)
      ? { ...folder, sessions: folder.sessions.map(session => session.id === s.id ? s : session) } : folder));
    setViews(prev => {
      const entry = prev.get(s.id);
      return entry ? new Map(prev).set(s.id, { ...entry, session: s }) : prev;
    });
  }, [archived, query]);

  const open = (id: string) => {
    const folder = collectionBySession.get(id);
    if (folder) setProjectOpen(collectionTreeId(folder.id), true);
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
    if (sourceId && !routeIsCurrent(sourceId)) return;
    setArchived(false);
    setStatusFilter('all');
    remember(s, `/s/${s.id}`, 0);
    navigate(`/s/${s.id}`);
  }, [remember, navigate, routeIsCurrent]);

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

  const statusLists = useMemo(() => {
    const pending = new Set(waiting.map(w => w.sessionId));
    const rawAll = (sessions ?? []).filter(s => s.archivedAt === null);
    const collabWorkerCount = rawAll.filter(s => {
      const meta = collabFilter.linkedMap[s.id];
      return Boolean(meta && !meta.isLead);
    }).length;
    const all = rawAll.filter(s => !collabFilter.shouldHide(s.id, pending.has(s.id), s.id === selectedSessionId));
    const running = all.filter(s => s.running);
    const attention = all.filter(s => s.attentionLabel || localAttention.labels[s.id] || pending.has(s.id));
    return { all, running, attention, collabWorkerCount };
  }, [sessions, waiting, localAttention.labels, collabFilter.linkedMap, collabFilter.shouldHide, selectedSessionId]);
  const waitingElsewhere = waiting.filter((w) => w.sessionId !== selectedSessionId);
  const titleOf = (id: string) => sessions?.find((s) => s.id === id)?.title || t('sessions.untitled');

  const editable = (s: SessionInfo) => !keyCapped(key) || s.apiKey?.id === key?.id;
  const showSessionMenu = (s: SessionInfo, x: number, y: number, list?: SidebarList) => {
    setProjectMenu(null);setFolderMenu(null);setSessionMenu({ id: s.id, x, y, list });
  };
  const knownSessions = useMemo(() => new Map([
    ...collections.flatMap(folder => folder.sessions), ...(archivedSessions ?? []), ...(sessions ?? []),
  ].map(session => [session.id, session])), [collections, archivedSessions, sessions]);
  const menuSession = sessionMenu ? knownSessions.get(sessionMenu.id) : undefined;
  const menuFolder = folderMenu ? collections.find(folder => folder.id === folderMenu.id) : undefined;
  const menuSessionFolder = menuSession ? collectionBySession.get(menuSession.id) : undefined;
  const menuList = sessionMenu?.list;
  const menuSessionIndex = menuSession && menuList ? menuList.ids.indexOf(menuSession.id) : -1;
  const selectedSessions = [...selection.values()].map(session => knownSessions.get(session.id) ?? session);
  const archivable = selectedSessions.filter(session => editable(session) && !session.running && (session.archivedAt === null) !== archived);
  function stopSelecting() {
    setSelecting(false);
    setSelection(new Map());
  }
  function toggleSelected(session: SessionInfo) {
    if (!editable(session)) return;
    setSelecting(true);
    setSelection(prev => {
      const next = new Map(prev);
      if (next.delete(session.id)) return next;
      if (next.size < MAX_SESSION_SELECTION) next.set(session.id, session);
      return next;
    });
  }
  function applyCollections(next: SessionCollection[], id?: string) {
    ++requestVersion.current;
    setCollections(next);
    if (id) setProjectOpen(collectionTreeId(id), true);
    void load();
  }
  function moveConversation(list: SidebarList, id: string, target: string, after: boolean) {
    const next = { ...conversationOrder, [list.id]: moveSidebarItem(list.ids, id, target, after) };
    setConversationOrder(next);
    saveSidebarValue(sidebarOwner, 'conversation-order', next);
    setSessionMenu(null);
  }
  async function removeFromCollection(folder: SessionCollection, session: SessionInfo) {
    setSessionMenu(null);
    try {
      const result = await del<{ collections: SessionCollection[] }>(`/api/session-collections/${folder.id}/members/${session.id}`);
      applyCollections(result.collections);
      setSidebarNotice(t('collections.removedMember', { title: session.title || t('sessions.untitled') }));
    } catch (err) { setError(err); }
  }
  async function archiveSelection(targets: SessionInfo[], nextArchived: boolean) {
    const result = await post<SessionArchiveBatchResult>('/api/sessions/archive-batch', {
      sessionIds: targets.map(item => item.id), archived: nextArchived,
    });
    for (const session of result.sessions) {
      onSessionUpdated(session);
      if (nextArchived && !archived && !collectionBySession.has(session.id)) {
        const projectId = projectForPath(projectsByPath, session.workspacePath)?.id ?? DEFAULT_PROJECT_ID;
        setProjectOpen(sessionArchiveId(projectId), true);
      }
    }
    setBatchFailures(result.failed.map(item => ({
      title: targets.find(session => session.id === item.id)?.title || t('sessions.untitled'), code: item.code,
    })));
    const completed = new Set(result.sessions.map(session => session.id));
    const remaining = new Map([...selection].filter(([id]) => !completed.has(id)));
    setSelection(remaining);
    if (!remaining.size) setSelecting(false);
    setSidebarNotice(t(nextArchived ? 'collections.archivedCount' : 'collections.restoredCount', { count: completed.size }));
    setDialog(null);
    void load();
  }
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

  useEffect(() => { setSessionMenu(null);setProjectMenu(null);setFolderMenu(null); }, [selectedSessionId, archived, query, sidebarExpanded]);
  useEffect(() => {
    if (!active || !selecting) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !event.defaultPrevented) stopSelecting();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, selecting]);

  function renderSession(s: SessionInfo, grouped = false, level?: number, list?: SidebarList) {
    const title = s.title || t('sessions.untitled');
    const canEdit = editable(s);
    const checked = selection.has(s.id);
    const attention = s.attentionLabel ?? localAttention.labels[s.id];
    const attentionTitle = attention?.text ? t('attention.named', { text: attention.text }) : t('attention.title');
    const drag = list && !selecting ? dragRow(list.id, s.id, (id, target, after) => moveConversation(list, id, target, after)) : {};
    return (
      <li className="conversation-row" key={s.id} data-session-id={s.id} data-tree-level={level} data-running={s.running}
        data-menu-open={sessionMenu?.id===s.id} data-checked={checked} data-selecting={selecting} {...drag}
        onContextMenu={event => { event.preventDefault(); showSessionMenu(s,event.clientX,event.clientY,list); }}>
        <button type="button" className="session-item conversation-link" aria-current={s.id === selectedSessionId ? 'true' : undefined}
          aria-pressed={selecting && canEdit ? checked : undefined}
          title={s.workspacePath?`${title}\n${s.workspacePath}`:title} onClick={event => {
            if (canEdit && (selecting || event.ctrlKey || event.metaKey)) toggleSelected(s);
            else open(s.id);
          }}
          onKeyDown={event => {
            if (event.key === 'F2' && canEdit) { event.preventDefault(); setDialog({kind:'rename-session', session:s}); }
            else if (event.key === 'Delete' && canEdit && !s.running) { event.preventDefault(); setDialog({kind:'delete-session',session:s}); }
            else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect=event.currentTarget.getBoundingClientRect(); showSessionMenu(s,rect.left+8,rect.bottom,list); }
          }}>
          {selecting && canEdit ? <span className="conversation-select-mark" aria-hidden="true">{checked ? <Icon name="check" size={11} /> : null}</span> : null}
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
              {s.archivedAt !== null && list?.id.startsWith('session-collection-')
                ? <span title={t('sessions.archived')}><Icon name="archive" size={13} aria-label={t('sessions.archived')} /></span>
                : null}
            </div>
            {!grouped && s.workspacePath ? <div className="conversation-path">{s.workspacePath}</div> : null}
          </div>
          <time className="conversation-time" dateTime={new Date(s.updatedAt).toISOString()} title={t('sessions.updated', { time: fmtRelative(lang, t, s.updatedAt) })}>
            {fmtRelative(lang, t, s.updatedAt)}
          </time>
        </button>
        <button type="button" className="btn icon ghost small conversation-actions" aria-haspopup="menu" aria-expanded={sessionMenu?.id===s.id}
          aria-label={t('sessions.actionsNamed', { title })} title={t('sessions.actionsNamed', { title })}
          onClick={event => { const rect=event.currentTarget.getBoundingClientRect(); showSessionMenu(s,rect.right,rect.bottom,list); }}>
          <Icon name="more" size={16} />
        </button>
      </li>
    );
  }

  function renderConversationList(items: SessionInfo[], id: string, level: number) {
    const order = conversationOrder[id];
    const recent = recentSessionOrder(items);
    const ordered = order ? applyProjectOrder(order, recent) : runningFirst(recent);
    const list: SidebarList = { id, ids: ordered.map(session => session.id) };
    if (query.trim() || expandedLists[id] || ordered.length <= FOLDER_SESSION_CAP) {
      return <>
        {ordered.map(session => renderSession(session, true, level, list))}
        {expandedLists[id] && ordered.length > FOLDER_SESSION_CAP && !query.trim() ? (
          <li><button type="button" className="btn ghost small sidebar-more-btn"
            onClick={() => setExpandedLists(prev => ({ ...prev, [id]: false }))}>
            {t('sidebar.showLess')}
          </button></li>
        ) : null}
      </>;
    }
    const visible = ordered.slice(0, FOLDER_SESSION_CAP);
    if (selectedSessionId && !visible.some(s => s.id === selectedSessionId)) {
      const cur = ordered.find(s => s.id === selectedSessionId);
      if (cur) visible.push(cur);
    }
    const hidden = Math.max(0, ordered.length - visible.length);
    return <>
      {visible.map(session => renderSession(session, true, level, list))}
      {hidden > 0 ? <li><button type="button" className="btn ghost small sidebar-more-btn"
        onClick={() => setExpandedLists(prev => ({ ...prev, [id]: true }))}>
        {t('sidebar.showMore', { count: hidden })}
      </button></li> : null}
    </>;
  }

  function renderCollection(folder: SessionCollection) {
    const id = collectionTreeId(folder.id);
    const expanded = projectExpansion[id] ?? selectedCollection?.id === folder.id;
    const running = folder.sessions.filter(session => session.running).length;
    function showMenu(x: number, y: number) {
      setSessionMenu(null);setProjectMenu(null);setFolderMenu({ id: folder.id, x, y });
    }
    return <li key={folder.id} className="project-folder" data-folder-kind="collection" data-tree-level={1}
      data-open={expanded} data-current={selectedCollection?.id === folder.id} data-menu-open={folderMenu?.id === folder.id}>
      <div className="project-folder-row" onContextMenu={event => { event.preventDefault(); showMenu(event.clientX, event.clientY); }}>
        <button type="button" className="project-folder-toggle btn ghost" aria-expanded={expanded}
          aria-controls={id} aria-label={folder.name} onClick={() => setProjectOpen(id, !expanded)}>
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
          <span className="project-folder-icon"><Icon name="archive" size={16} /></span>
          <span className="project-folder-title" title={folder.name}>{folder.name}</span>
          <span className="project-counts">
            {running ? <span className="project-running-count" role="img" aria-label={t('projects.runningCount', { count: running })}>
              <span className="project-running-dot" />{running}
            </span> : null}
            <span className="project-conversation-count">{folder.sessions.length}</span>
          </span>
        </button>
        <button type="button" className="btn ghost icon small project-more" aria-haspopup="menu" aria-expanded={folderMenu?.id === folder.id}
          aria-label={t('collections.actionsNamed', { name: folder.name })}
          onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); showMenu(rect.right, rect.bottom); }}>
          <Icon name="more" size={15} />
        </button>
      </div>
      <ul id={id} className="project-session-list" hidden={!expanded}>
        {renderConversationList(folder.sessions, id, 2)}
        {!folder.sessions.length ? <li className="project-empty">{t('collections.empty')}</li> : null}
      </ul>
    </li>;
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
      : splitArchiveVersions(all, activeProjectSessions.get(projectId) ?? []);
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
        {renderConversationList(rows, id, level + 1)}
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
            {renderConversationList(history, historyId, level + 2)}
          </ul>
        </li> : null}
        {sessionArchiveError && !archivedSessions ? <li><ErrorAlert error={sessionArchiveError} /></li> : null}
        {!sessionArchiveError && !archivedSessions ? <li className="project-empty"><Spinner /></li> : null}
        {archivedSessions && !rows.length && !history.length ? <li className="project-empty">{t('projects.emptyArchived')}</li> : null}
      </ul>
    </li>;
  }
  const renderDefaultProject=()=>{
    const expanded=projectExpansion[DEFAULT_PROJECT_ID]??true;
    const title=t('projects.defaultProject');
    const group = projectSessions.get(DEFAULT_PROJECT_ID) ?? [];
    return <li key={DEFAULT_PROJECT_ID} className="project-folder default-project-folder" data-folder-kind="main" data-tree-level={1} data-open={expanded} data-current={!selectedCollection && selectedProjectId===DEFAULT_PROJECT_ID} data-running={(activity.get(DEFAULT_PROJECT_ID)?.running??0)>0}>
      <div className="project-folder-row">
        <button type="button" className="project-folder-toggle btn ghost" aria-expanded={expanded} aria-controls="project-sessions-default-project" aria-label={title} onClick={()=>setProjectOpen(DEFAULT_PROJECT_ID,!expanded)}>
          <Icon name={expanded?'chevronDown':'chevronRight'} size={14}/><span className="project-folder-icon"><Icon name="folder" size={16}/></span>
          <span className="project-folder-title" title={title}>{title}</span>{projectCounts(DEFAULT_PROJECT_ID)}
        </button>
        <button type="button" className="btn ghost small icon" aria-label={t('projects.newSessionIn',{name:title})} title={t('projects.newSessionIn',{name:title})} onClick={()=>{setProjectOpen(DEFAULT_PROJECT_ID,true);setDialog({kind:'new'});}}><Icon name="plus" size={16}/></button>
      </div>
      <ul id="project-sessions-default-project" className="project-session-list" hidden={!expanded}>
        {renderConversationList(group, DEFAULT_PROJECT_ID, 2)}
        {!archived && sessions !== null && !group.length ? <li className="project-empty">{t('projects.empty')}</li> : null}
        {renderSessionArchive(DEFAULT_PROJECT_ID, title, 2)}
      </ul>
    </li>;
  };
  const renderProject = (item: ConsoleProject, level = 1, inArchive = false): ReactNode => {
    const expanded = projectExpansion[item.id] ?? (!inArchive && item.id === defaultOpenProject);
    const children = orderedProjects(item.id).filter(project => inArchive || !archivedProjects.has(project.id));
    const group = projectSessions.get(item.id) ?? [];
    const siblings = inArchive ? [] : orderedProjects(item.parentId).filter(project => !archivedProjects.has(project.id)).map(project => project.id);
    const drag = siblings.length > 1 && !selecting ? dragRow(`project-${item.parentId ?? 'root'}`, item.id,
      (id, target, after) => moveProject(siblings, id, target, after)) : {};
    return (
      <li key={item.id} className="project-folder" data-folder-kind={item.parentId ? 'sub' : 'main'} data-tree-level={level} data-open={expanded} data-current={!selectedCollection && item.id === selectedProjectId} data-running={(activity.get(item.id)?.running??0)>0} data-menu-open={projectMenu?.id===item.id}>
        <div className="project-folder-row" {...drag} onContextMenu={event=>{event.preventDefault();showProjectMenu(item.id,event.clientX,event.clientY);}}>
          <button type="button" className="project-folder-toggle btn ghost"
            aria-expanded={expanded} aria-controls={`project-sessions-${item.id}`}
            aria-label={item.name} title={item.path} onClick={() => setProjectOpen(item.id, !expanded)}>
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
            <span className="project-folder-icon"><Icon name={item.parentId ? 'folderBranch' : 'folder'} size={16} /></span>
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
          {children.map(child => renderProject(child, level + 1, inArchive))}
          {renderConversationList(group, item.id, level + 1)}
          {!archived && sessions !== null && !group.length && !children.length ? <li className="project-empty">{t('projects.empty')}</li> : null}
          {renderSessionArchive(item.id, item.name, level + 1)}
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
          <div className="sidebar-search-controls">
            <div className="search">
              <Icon name="search" size={16} />
              <input type="search" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sessions.search')} aria-label={t('sessions.search')} />
            </div>
            <button type="button" className="btn ghost icon small" aria-pressed={selecting}
              aria-label={t('collections.multiSelect')} title={t('collections.multiSelect')}
              onClick={() => selecting ? stopSelecting() : setSelecting(true)}>
              <Icon name="listCheck" size={16} />
            </button>
          </div>
          {!archived && !query.trim() ? <SidebarFilters filters={['all','running','attention']}
            counts={{ all: statusLists.all.length, running: statusLists.running.length, attention: statusLists.attention.length }}
            value={statusFilter} onChange={setStatusFilter} onLocate={selectedSessionId ? locateCurrentSession : undefined}
            collabDenoise={{ active: collabFilter.hideWorkers, count: statusLists.collabWorkerCount, onToggle: collabFilter.toggleHideWorkers }} />
            : selectedSessionId ? <button type="button" className="btn ghost small" onClick={locateCurrentSession}>
              <Icon name="target" size={15} />{t('sidebar.locateCurrent')}
            </button> : null}
          {selecting ? <div className="sidebar-selection" aria-label={t('collections.multiSelect')}>
            <div className="sidebar-selection-status">
              <span role="status">{t('collections.selectedCount', { count: selection.size })}</span>
              <button className="btn ghost small" type="button" onClick={stopSelecting}>{t('collections.doneSelecting')}</button>
            </div>
            <div className="sidebar-selection-actions">
              {collectionsAvailable ? <button type="button" className="btn primary small" disabled={!selection.size}
                onClick={() => setDialog({ kind: 'collect', ids: [...selection.keys()] })}>
                <Icon name="folderPlus" size={14} />{t('collections.move')}
              </button> : null}
              <button type="button" className="btn small" disabled={!archivable.length}
                onClick={() => setDialog({ kind: 'batch-archive', sessions: archivable, archived: !archived })}>
                <Icon name="archive" size={14} />{t(archived ? 'collections.batchRestore' : 'collections.batchArchive')}
              </button>
            </div>
          </div> : null}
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
          <button type="button" className="btn ghost icon small" onClick={() => { setSidebarNotice(''); setBatchFailures([]); }} aria-label={t('common.close')}><Icon name="x" size={14} /></button>
        </div> : null}
        {batchFailures.length ? <details className="sidebar-batch-errors">
          <summary>{t('collections.failedCount', { count: batchFailures.length })}</summary>
          <ul>{batchFailures.map((failure, index) => <li key={index}>{failure.title} · {t(`error.${failure.code}`)}</li>)}</ul>
        </details> : null}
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
          {query.trim() ? sessions?.map(item => renderSession(item)) : !archived && statusFilter !== 'all' ? (
            statusLists[statusFilter].length ? statusLists[statusFilter].map(item => renderSession(item))
              : <li className="project-empty">{t('sessions.emptySearch')}</li>
          ) : (
            <>
              {collections.length ? <li className="sidebar-project-section sidebar-collections">
                <h3>{t('collections.title')}</h3>
                <ul className="project-tree">{collections.map(renderCollection)}</ul>
              </li> : null}
              <li className="sidebar-project-section">
                <ul className="project-tree">
                  {topProjects.map(item => renderProject(item))}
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
                      {applyProjectOrder(projectArchive, archivedRoots).map(item => renderProject(item, 2, true))}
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
            setDialog(null);
            setQuery('');
            onSessionCreated(s);
            setSidebarOpen(false);
          }}
        />
      ) : null}
      {dialog?.kind === 'add-project' ? <AddProjectDialog parentProject={dialog.project} onClose={() => setDialog(null)} onAdded={item => {
        setProjects(current => [...current.filter(value => value.id !== item.id), item]);
        void get<{ projects: ConsoleProject[] }>('/api/projects').then(result => setProjects(result.projects)).catch(setProjectError);
        if (item.parentId) setProjectOpen(item.parentId, true);
        setProjectError(null);
        setProjectOpen(item.id, true);
        setArchived(false);
        setStatusFilter('all');
        setQuery('');
        setDialog({ kind: 'project-settings', project: item });
      }} /> : null}
      {dialog?.kind === 'project-settings' ? <ProjectSettingsDialog key={dialog.project.id} project={dialog.project}
        onAddSubproject={dialog.project.parentId ? undefined : () => setDialog({ kind: 'add-project', project: dialog.project })}
        onRenamed={updated => {
          setProjects(current => current.map(item => (item.id === updated.id ? { ...item, name: updated.name } : item)));
          setDialog(cur => (cur?.kind === 'project-settings' && cur.project.id === updated.id ? { kind: 'project-settings', project: { ...cur.project, name: updated.name } } : cur));
        }}
        onClose={() => setDialog(null)} onRemoved={() => {
          const removed = dialog.project;
          setProjects(current => current.filter(item => item.id !== removed.id).map(item => item.parentId === removed.id ? { ...item, parentId: removed.parentId } : item));
          void get<{ projects: ConsoleProject[] }>('/api/projects').then(result => setProjects(applyProjectNameOverrides(result.projects))).catch(setProjectError);
          setSidebarNotice(t('projects.removed', { name: removed.name }));
          setDialog(null);
        }} /> : null}
      {dialog?.kind === 'rename-project' ? <RenameProjectDialog key={dialog.project.id} project={dialog.project}
        onClose={() => setDialog(null)}
        onRenamed={updated => {
          setProjects(current => current.map(item => (item.id === updated.id ? { ...item, name: updated.name } : item)));
          setDialog(null);
        }} /> : null}
      {projectMenu&&menuProject?<ContextMenu key={menuProject.id} x={projectMenu.x} y={projectMenu.y} label={t('projects.actionsNamed',{name:menuProject.name})} onClose={()=>setProjectMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setProjectOpen(menuProject.id,true);setDialog({kind:'new',project:menuProject});}}><Icon name="plus" size={15}/>{t('sessions.new')}</button>
        {!menuProject.parentId?<button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'add-project',project:menuProject});}}><Icon name="folderPlus" size={15}/>{t('projects.addSubproject')}</button>:null}
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'rename-project',project:menuProject});}}><Icon name="edit" size={15}/>{t('projects.rename')}</button>
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'project-settings',project:menuProject});}}><Icon name="sliders" size={15}/>{t('projects.manage')}</button>
        {menuIndex >= 0 && menuSiblings.length > 1 ? <>
          <button type="button" role="menuitem" disabled={menuIndex === 0}
            onClick={() => moveProject(menuSiblings.map(item => item.id), menuProject.id, menuSiblings[0]!.id, false)}>{t('collections.moveTop')}</button>
          <button type="button" role="menuitem" disabled={menuIndex === 0}
            onClick={() => moveProject(menuSiblings.map(item => item.id), menuProject.id, menuSiblings[menuIndex - 1]!.id, false)}>{t('projects.moveUp')}</button>
          <button type="button" role="menuitem" disabled={menuIndex === menuSiblings.length - 1}
            onClick={() => moveProject(menuSiblings.map(item => item.id), menuProject.id, menuSiblings[menuIndex + 1]!.id, true)}>{t('projects.moveDown')}</button>
        </> : null}
        <button type="button" role="menuitem" onClick={() => toggleArchivedProject(menuProject.id)}>
          <Icon name={archivedProjects.has(menuProject.id) ? 'folder' : 'archive'} size={15} />
          {t(archivedProjects.has(menuProject.id) ? 'projects.restoreProject' : 'projects.archiveProject')}
        </button>
      </ContextMenu>:null}
      {folderMenu && menuFolder ? <ContextMenu key={menuFolder.id} x={folderMenu.x} y={folderMenu.y}
        label={t('collections.actionsNamed', { name: menuFolder.name })} onClose={() => setFolderMenu(null)}>
        <button type="button" role="menuitem" onClick={() => { setFolderMenu(null); setDialog({ kind: 'rename-collection', folder: menuFolder }); }}>
          <Icon name="edit" size={15} />{t('collections.rename')}
        </button>
        <button type="button" role="menuitem" onClick={() => { setFolderMenu(null); setDialog({ kind: 'dissolve-collection', folder: menuFolder }); }}>
          <Icon name="folder" size={15} />{t('collections.dissolve')}
        </button>
      </ContextMenu> : null}
      {sessionMenu && menuSession ? <ContextMenu key={menuSession.id} x={sessionMenu.x} y={sessionMenu.y} label={t('sessions.actionsNamed',{title: menuSession.title || t('sessions.untitled')})} onClose={()=>setSessionMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);open(menuSession.id);}}><Icon name="message" size={15}/>{t('common.open')}</button>
        {editable(menuSession) ? <>
          <button type="button" role="menuitem" onClick={() => {setSessionMenu(null);setDialog({kind:'attention',session:menuSession});}}>
            <Icon name="bookmark" size={15} />{t('attention.title')}
          </button>
          <button type="button" role="menuitem" onClick={() => {setSessionMenu(null);toggleSelected(menuSession);}}>
            <Icon name="listCheck" size={15} />{t(selection.has(menuSession.id) ? 'collections.unselect' : 'collections.select')}
          </button>
          {collectionsAvailable ? <button type="button" role="menuitem" onClick={() => {setSessionMenu(null);setDialog({kind:'collect',ids:[menuSession.id]});}}>
            <Icon name="folderPlus" size={15} />{t('collections.move')}
          </button> : null}
          {menuSessionFolder ? <button type="button" role="menuitem" onClick={() => void removeFromCollection(menuSessionFolder, menuSession)}>
            <Icon name="folder" size={15} />{t('collections.removeMember')}
          </button> : null}
          {menuList && menuList.ids.length > 1 && menuSessionIndex >= 0 ? <>
            <button type="button" role="menuitem" disabled={menuSessionIndex === 0}
              onClick={() => moveConversation(menuList, menuSession.id, menuList.ids[0]!, false)}>{t('collections.moveTop')}</button>
            <button type="button" role="menuitem" disabled={menuSessionIndex === 0}
              onClick={() => moveConversation(menuList, menuSession.id, menuList.ids[menuSessionIndex - 1]!, false)}>{t('collections.moveUp')}</button>
            <button type="button" role="menuitem" disabled={menuSessionIndex === menuList.ids.length - 1}
              onClick={() => moveConversation(menuList, menuSession.id, menuList.ids[menuSessionIndex + 1]!, true)}>{t('collections.moveDown')}</button>
          </> : null}
          <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);setDialog({kind:'rename-session',session:menuSession});}}><Icon name="edit" size={15}/>{t('session.rename')}</button>
          <button type="button" role="menuitem" disabled={menuSession.running} onClick={()=>void archiveSession(menuSession)}><Icon name="archive" size={15}/>{t(menuSession.archivedAt === null ? 'session.archive' : 'session.unarchive')}</button>
          <button type="button" role="menuitem" className="danger" disabled={menuSession.running} onClick={()=>{setSessionMenu(null);setDialog({kind:'delete-session',session:menuSession});}}><Icon name="trash" size={15}/>{t('session.delete')}</button>
        </> : null}
      </ContextMenu> : null}
      {dialog?.kind === 'attention' ? <AttentionLabelDialog key={dialog.session.id} session={{ ...dialog.session, attentionLabel: dialog.session.attentionLabel ?? localAttention.labels[dialog.session.id] }}
        onClose={() => setDialog(null)} onSave={async attentionLabel => {
          const id = dialog.session.id;
          const { session: s } = await patch<{ session: SessionInfo }>(`/api/sessions/${id}`, { attentionLabel });
          if (localAttention.labels[id]) localAttention.save(id, null);
          ++requestVersion.current;
          onSessionUpdated(s);
          setDialog(null);
          void load();
        }} /> : null}
      {dialog?.kind === 'collect' || dialog?.kind === 'rename-collection' ? <SessionCollectionDialog
        collections={collections}
        sessionIds={dialog.kind === 'collect' ? dialog.ids : []} rename={dialog.kind === 'rename-collection' ? dialog.folder : undefined}
        onClose={() => setDialog(null)} onSaved={(next, id) => {
          applyCollections(next, id);
          if (dialog.kind === 'collect') {
            setBatchFailures([]);
            setSidebarNotice(t('collections.moved', { name: next.find(folder => folder.id === id)?.name ?? '', count: dialog.ids.length }));
            setRevealFolderId(id);
            setQuery('');
            stopSelecting();
          }
          setDialog(null);
        }} /> : null}
      {dialog?.kind === 'dissolve-collection' ? <ConfirmDialog
        title={t('collections.dissolve')} message={t('collections.dissolveDescription', { name: dialog.folder.name })}
        confirmLabel={t('collections.dissolve')} onClose={() => setDialog(null)}
        onConfirm={async () => {
          const result = await del<{ collections: SessionCollection[] }>(`/api/session-collections/${dialog.folder.id}`);
          applyCollections(result.collections);
        }} /> : null}
      {dialog?.kind === 'batch-archive' ? <ConfirmDialog
        title={t(dialog.archived ? 'collections.batchArchive' : 'collections.batchRestore')}
        message={t(dialog.archived ? 'collections.confirmArchive' : 'collections.confirmRestore', { count: dialog.sessions.length })}
        confirmLabel={t(dialog.archived ? 'collections.batchArchive' : 'collections.batchRestore')}
        onClose={() => setDialog(null)} onConfirm={() => archiveSelection(dialog.sessions, dialog.archived)} /> : null}
      {dialog?.kind === 'rename-session' ? <RenameDialog key={dialog.session.id} session={dialog.session} onClose={()=>setDialog(null)} onDone={s=>{++requestVersion.current;onSessionUpdated(s);setDialog(null);if(query.trim())void load();}}/> : null}
      {dialog?.kind === 'delete-session' ? <DeleteSessionDialog session={dialog.session}
        onClose={() => setDialog(null)} onDeleted={() => {
          const removed = dialog.session;
          forget(removed.id);
          if (routeIsCurrent(removed.id)) navigate('/', true);
          setSessions(current => current?.filter(item => item.id !== removed.id) ?? null);
          setArchivedSessions(current => current?.filter(item => item.id !== removed.id) ?? null);
          setCollections(current => current.map(folder => ({ ...folder, sessions: folder.sessions.filter(item => item.id !== removed.id) })));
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
