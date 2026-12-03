import { readExpansion, readSidebarValue, rememberSessionOrder, revealProjectPath, saveSidebarValue, runningFirst, projectActivity } from './sidebarState';
import { discardMainDraft } from './mainChatDraft';
import { forgetConversationView } from './conversationViewState';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { ApprovalInfo, ConsoleProject, MessageSearchMatch, MessageSearchResult, ModelInfo, PendingQuestion, SessionInfo } from '../../../../shared/api.js';
import { get, patch, qs } from '../../api';
import { keyCapped, useSignedInKey } from '../../auth';
import { ErrorAlert, Spinner } from '../../components/ui';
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
import { usePanelWidth } from '../../components/panelSizing';
import { AddProjectDialog, ProjectSettingsDialog } from './ProjectDialogs';

const DEFAULT_PROJECT_ID='default-project';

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

export function ConsolePage() {
  const navigate = useNavigate();
  const active = useAppActive();
  const { t, lang } = useI18n();
  const panel = usePanelWidth('sessions');
  // Importing Codex sessions reaches folders anywhere on the host: full-console keys only.
  const key = useSignedInKey();
  const canImport = key?.access !== 'folder';
  const sidebarOwner=key?.id??'default';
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
  const [loadedListIdentity,setLoadedListIdentity]=useState<string|null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [archived, setArchived] = useState(()=>readSidebarValue<unknown>(sidebarOwner,'archived-view',false)===true);
  const archivedOwner=useRef(sidebarOwner);
  useEffect(()=>{if(archivedOwner.current!==sidebarOwner){archivedOwner.current=sidebarOwner;setArchived(readSidebarValue<unknown>(sidebarOwner,'archived-view',false)===true);return;}saveSidebarValue(sidebarOwner,'archived-view',archived);},[sidebarOwner,archived]);
  const [query, setQuery] = useState('');
  const [messageMatches, setMessageMatches] = useState<MessageSearchMatch[]>([]);
  const [nextMatchCursor, setNextMatchCursor] = useState<number | null>(null);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const [loadingMatches, setLoadingMatches] = useState(false);
  const requestVersion = useRef(0);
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
    | { kind: 'project-settings'; project: ConsoleProject }
    | { kind: 'delete-session' | 'rename-session'; session: SessionInfo }
    | null
  >(null);
  const [sessionMenu, setSessionMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [projectMenu,setProjectMenu]=useState<{id:string;x:number;y:number}|null>(null);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [projectsLoaded,setProjectsLoaded]=useState(false);
  const [projectError, setProjectError] = useState<unknown>(null);
  const [sidebarNotice, setSidebarNotice] = useState('');
  const [projectExpansion, setProjectExpansion] = useState<Record<string,boolean>>(()=>readExpansion(sidebarOwner));
  const expansionOwner=useRef(sidebarOwner);
  useEffect(()=>{if(expansionOwner.current!==sidebarOwner){expansionOwner.current=sidebarOwner;setProjectExpansion(readExpansion(sidebarOwner));}},[sidebarOwner]);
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
    if(revealState.current.sessionId!==selectedSessionId) revealState.current={sessionId:selectedSessionId,force:true,revealed:false};
    if(revealState.current.revealed||selected?.id!==selectedSessionId||!selectedProjectId)return;
    const ids:string[]=selectedProjectId===DEFAULT_PROJECT_ID?[DEFAULT_PROJECT_ID]:[];let project=projectsById.get(selectedProjectId);
    while(project&&!ids.includes(project.id)){ids.push(project.id);project=project.parentId?projectsById.get(project.parentId):undefined;}
    if(!ids.length)return;
    const force=revealState.current.force;revealState.current.revealed=true;
    setProjectExpansion(prev=>{const next=revealProjectPath(prev,ids,force);if(next!==prev)saveSidebarValue(sidebarOwner,'project-expansion',next);return next;});
  },[selectedSessionId,selected?.id,selectedProjectId,projectsById,sidebarOwner]);


  const { projectSessions, otherSessions } = useMemo(() => {
    const projectSessions = new Map<string, SessionInfo[]>();
    const otherSessions: SessionInfo[] = [];
    for (const session of sessions ?? []) {
      const project = projectForPath(projectsByPath, session.workspacePath);
      if (!project) {
        otherSessions.push(session);
        continue;
      }
      const group = projectSessions.get(project.id);
      if (group) group.push(session);
      else projectSessions.set(project.id, [session]);
    }
    return { projectSessions, otherSessions };
  }, [sessions, projectsByPath]);
  const activity=useMemo(()=>projectActivity(projects,new Map([...projectSessions,[DEFAULT_PROJECT_ID,otherSessions]])),[projects,projectSessions,otherSessions]);
  const menuProject=projectMenu?projectsById.get(projectMenu.id):undefined;
  const showProjectMenu=(id:string,x:number,y:number)=>{setSessionMenu(null);setProjectMenu({id,x,y});};


  useEffect(() => {
    let active = true;setProjectsLoaded(false);
    get<{ projects: ConsoleProject[] }>('/api/projects')
      .then(result => { if (active) { setProjects(result.projects); setProjectError(null);setProjectsLoaded(true); } })
      .catch(err => { if (active) {setProjectError(err);setProjectsLoaded(true);} });
    return () => { active = false; };
  }, [key?.id]);

  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    const term = query.trim();
    setSearchingMessages(Boolean(term));
    try {
      const [res, matches] = await Promise.all([
        get<{ sessions: SessionInfo[]; workspaceRoot: string }>(`/api/sessions${qs({ archived: archived ? 1 : undefined, q: term || undefined })}`),
        term ? get<MessageSearchResult>(`/api/sessions/search${qs({ q: term, archived: archived ? 1 : undefined })}`) : Promise.resolve({ matches: [], nextCursor: null }),
      ]);
      if (version !== requestVersion.current) return;
      setSessions(term?res.sessions:rememberSessionOrder(sidebarOwner,archived,res.sessions));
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
      if (version === requestVersion.current) setSearchingMessages(false);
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
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, query.trim()||archived?30_000:5_000);
    return () => clearInterval(timer);
  }, [load,query,archived]);

  // Approvals and questions waiting in any session (so nothing stalls unseen in another one).
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      get<{ approvals: ApprovalInfo[]; questions: PendingQuestion[] }>('/api/approvals')
        .then((r) => {
          const counts = new Map<string, number>();
          for (const x of [...r.approvals, ...r.questions]) counts.set(x.sessionId, (counts.get(x.sessionId) ?? 0) + 1);
          setWaiting([...counts].map(([sessionId, count]) => ({ sessionId, count })));
        })
        .catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 10_000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);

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
    setSessions((prev) => (prev ? prev.map((x) => (x.id === s.id ? s : x)) : prev));
    setViews(prev => {
      const entry = prev.get(s.id);
      return entry ? new Map(prev).set(s.id, { ...entry, session: s }) : prev;
    });
  }, []);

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
  }, [sidebarOwner, remember, navigate, routeIsCurrent]);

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
  const menuSession = sessions?.find(s => s.id === sessionMenu?.id);
  const archiveSession = async (s: SessionInfo) => {
    setSessionMenu(null);
    try {
      const result = await patch<{ session: SessionInfo }>(`/api/sessions/${s.id}`, { archived: s.archivedAt === null });
      onSessionUpdated(result.session);
      void load();
    } catch (err) { setError(err); }
  };

  useEffect(() => { setSessionMenu(null);setProjectMenu(null); }, [selectedSessionId, archived, query, sidebarExpanded]);

  function renderSession(s: SessionInfo, grouped = false, level?:number) {
    const title = s.title || t('sessions.untitled');
    const canEdit = editable(s);
    return (
      <li className="conversation-row" key={s.id} data-session-id={s.id} data-tree-level={level} data-running={s.running} data-menu-open={sessionMenu?.id===s.id} onContextMenu={event => { event.preventDefault(); showSessionMenu(s,event.clientX,event.clientY); }}>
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
  const renderDefaultProject=()=>{
    const expanded=projectExpansion[DEFAULT_PROJECT_ID]??true;
    const title=t('projects.defaultProject');
    return <li key={DEFAULT_PROJECT_ID} className="project-folder default-project-folder" data-tree-level={1} data-open={expanded} data-current={selectedProjectId===DEFAULT_PROJECT_ID} data-running={(activity.get(DEFAULT_PROJECT_ID)?.running??0)>0}>
      <div className="project-folder-row">
        <button type="button" className="project-folder-toggle btn ghost" aria-expanded={expanded} aria-controls="project-sessions-default-project" aria-label={title} onClick={()=>setProjectOpen(DEFAULT_PROJECT_ID,!expanded)}>
          <Icon name={expanded?'chevronDown':'chevronRight'} size={14}/><span className="project-folder-icon"><Icon name="folder" size={16}/></span>
          <span className="project-folder-title" title={title}>{title}</span>{projectCounts(DEFAULT_PROJECT_ID)}
        </button>
        <button type="button" className="btn ghost small icon" aria-label={t('projects.newSessionIn',{name:title})} title={t('projects.newSessionIn',{name:title})} onClick={()=>{setProjectOpen(DEFAULT_PROJECT_ID,true);setDialog({kind:'new'});}}><Icon name="plus" size={16}/></button>
      </div>
      <ul id="project-sessions-default-project" className="project-session-list" hidden={!expanded}>
        {runningFirst(otherSessions).map(item=>renderSession(item,true,2))}
        {sessions!==null&&!otherSessions.length?<li className="project-empty">{t(archived?'projects.emptyArchived':'projects.empty')}</li>:null}
      </ul>
    </li>;
  };
  const renderProject = (item: ConsoleProject, index: number, level=1): ReactNode => {
    const expanded = projectExpansion[item.id] ?? (index === 0 && !item.parentId);
    const children = childrenByParent.get(item.id) ?? [];
    const orderedChildren=[...children.filter(p=>(activity.get(p.id)?.running??0)>0),...children.filter(p=>!(activity.get(p.id)?.running??0))];
    const group = projectSessions.get(item.id) ?? [];
    return (
      <li key={item.id} className="project-folder" data-tree-level={level} data-open={expanded} data-current={item.id === selectedProjectId} data-running={(activity.get(item.id)?.running??0)>0} data-menu-open={projectMenu?.id===item.id}>
        <div className="project-folder-row" onContextMenu={event=>{event.preventDefault();showProjectMenu(item.id,event.clientX,event.clientY);}}>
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
          {group.filter(s=>s.running).map(item=>renderSession(item,true,level+1))}
          {orderedChildren.map((child, childIndex) => renderProject(child, childIndex,level+1))}
          {group.filter(s=>!s.running).map(item=>renderSession(item,true,level+1))}
          {sessions !== null && !group.length && !children.length ? <li className="project-empty">{t(archived ? 'projects.emptyArchived' : 'projects.empty')}</li> : null}
        </ul>
      </li>
    );
  };

  return (
    <div className={`console ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`} style={{ '--session-sidebar-width': `${panel.width}px` } as CSSProperties}>
      {sidebarOpen ? <div className="scrim only-mobile" onClick={closeSidebar} /> : null}
      <aside id="session-sidebar" className={`sidebar project-sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={t('sessions.title')} aria-hidden={!sidebarExpanded} inert={!sidebarExpanded}>
        <PanelResizer edge="right" controls="session-sidebar" label={t('layout.resizeSessions')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
        <div className="sidebar-head">
          <div className="project-sidebar-top">
            <div className="seg project-session-filter" role="group" aria-label={t('sessions.title')}>
              <button type="button" aria-pressed={!archived} onClick={()=>setArchived(false)}>{t('sessions.active')}</button>
              <button type="button" aria-pressed={archived} onClick={()=>setArchived(true)}>{t('sessions.archived')}</button>
            </div>
            <button type="button" className="btn ghost small project-new-project" onClick={()=>setDialog({kind:'add-project'})}><Icon name="plus" size={14}/><span>{t('projects.newProject')}</span></button>
            <button type="button" className="btn ghost icon only-mobile" onClick={closeSidebar} aria-label={t('sessions.hideSidebar')} title={t('sessions.hideSidebar')} aria-controls="session-sidebar">
              <Icon name="panelLeft" size={18} />
            </button>
          </div>
          <ErrorAlert error={projectError} />
          <div className="search">
            <Icon name="search" size={16} />
            <input type="search" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sessions.search')} aria-label={t('sessions.search')} />
          </div>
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
                  {(childrenByParent.get(undefined) ?? []).map((item, index) => renderProject(item, index))}
                  {renderDefaultProject()}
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
        setQuery('');
        setDialog({ kind: 'project-settings', project: item });
      }} /> : null}
      {dialog?.kind === 'project-settings' ? <ProjectSettingsDialog key={dialog.project.id} project={dialog.project}
        onAddSubproject={dialog.project.parentId ? undefined : () => setDialog({ kind: 'add-project', project: dialog.project })}
        onClose={() => setDialog(null)} onRemoved={() => {
          const removed = dialog.project;
          setProjects(current => current.filter(item => item.id !== removed.id).map(item => item.parentId === removed.id ? { ...item, parentId: removed.parentId } : item));
          void get<{ projects: ConsoleProject[] }>('/api/projects').then(result => setProjects(result.projects)).catch(setProjectError);
          setSidebarNotice(t('projects.removed', { name: removed.name }));
          setDialog(null);
        }} /> : null}
      {projectMenu&&menuProject?<ContextMenu key={menuProject.id} x={projectMenu.x} y={projectMenu.y} label={t('projects.actionsNamed',{name:menuProject.name})} onClose={()=>setProjectMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setProjectOpen(menuProject.id,true);setDialog({kind:'new',project:menuProject});}}><Icon name="plus" size={15}/>{t('sessions.new')}</button>
        {!menuProject.parentId?<button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'add-project',project:menuProject});}}><Icon name="folderPlus" size={15}/>{t('projects.addSubproject')}</button>:null}
        <button type="button" role="menuitem" onClick={()=>{setProjectMenu(null);setDialog({kind:'project-settings',project:menuProject});}}><Icon name="sliders" size={15}/>{t('projects.manage')}</button>
      </ContextMenu>:null}
      {sessionMenu && menuSession ? <ContextMenu key={menuSession.id} x={sessionMenu.x} y={sessionMenu.y} label={t('sessions.actionsNamed',{title: menuSession.title || t('sessions.untitled')})} onClose={()=>setSessionMenu(null)}>
        <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);open(menuSession.id);}}><Icon name="message" size={15}/>{t('common.open')}</button>
        {editable(menuSession) ? <>
          <button type="button" role="menuitem" onClick={()=>{setSessionMenu(null);setDialog({kind:'rename-session',session:menuSession});}}><Icon name="edit" size={15}/>{t('session.rename')}</button>
          <button type="button" role="menuitem" disabled={menuSession.running} onClick={()=>void archiveSession(menuSession)}><Icon name="archive" size={15}/>{t(menuSession.archivedAt === null ? 'session.archive' : 'session.unarchive')}</button>
          <button type="button" role="menuitem" className="danger" disabled={menuSession.running} onClick={()=>{setSessionMenu(null);setDialog({kind:'delete-session',session:menuSession});}}><Icon name="trash" size={15}/>{t('session.delete')}</button>
        </> : null}
      </ContextMenu> : null}
      {dialog?.kind === 'rename-session' ? <RenameDialog key={dialog.session.id} session={dialog.session} onClose={()=>setDialog(null)} onDone={s=>{++requestVersion.current;onSessionUpdated(s);setDialog(null);if(query.trim())void load();}}/> : null}
      {dialog?.kind === 'delete-session' ? <DeleteSessionDialog session={dialog.session}
        onClose={() => setDialog(null)} onDeleted={() => {
          const removed = dialog.session;
          forget(removed.id);
          if (routeIsCurrent(removed.id)) navigate('/', true);
          setSessions(current => current?.filter(item => item.id !== removed.id) ?? null);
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
