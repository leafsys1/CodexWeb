import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ApprovalInfo, ConsoleProject, MessageSearchMatch, MessageSearchResult, ModelInfo, PendingQuestion, SessionInfo } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { keyCapped, useSignedInKey } from '../../auth';
import { ErrorAlert, Spinner } from '../../components/ui';
import { HighlightedText } from '../../components/HighlightedText';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate, useLocation } from '../../router';
import { DeleteSessionDialog, ImportDialog, NewSessionDialog } from './dialogs';
import { SessionView } from './SessionView';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import { AddProjectDialog, ProjectSettingsDialog } from './ProjectDialogs';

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
  const { t, lang } = useI18n();
  const panel = usePanelWidth('sessions');
  // Importing Codex sessions reaches folders anywhere on the host: full-console keys only.
  const key = useSignedInKey();
  const canImport = key?.access !== 'folder';
  const path = useLocation();
  const [jumpRevision, setJumpRevision] = useState(0);
  const selectedId = /^\/s\/([^/]+)/.exec(path)?.[1] ?? null;
  const selectedSessionId = selectedId?.split('?')[0] ?? null;
  const sideChatTarget = new URLSearchParams(path.split('?')[1]).get('side');
  const searchTarget = useMemo(() => {
    const params = new URLSearchParams(path.split('?')[1] ?? '');
    const id = Number(params.get('message'));
    return Number.isSafeInteger(id) && id > 0 ? { entryId: id, query: (params.get('q') ?? '').slice(0, 200), revision: jumpRevision, outline: params.get('source') === 'outline' } : undefined;
  }, [path, jumpRevision]);
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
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
    requestAnimationFrame(() => document.getElementById('session-sidebar-toggle')?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    if (!isMobile || !sidebarOpen) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeSidebar(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [isMobile, sidebarOpen]);

  const [dialog, setDialog] = useState<
    { kind: 'new' | 'import' | 'add-project'; project?: ConsoleProject }
    | { kind: 'project-settings'; project: ConsoleProject }
    | { kind: 'delete-session'; session: SessionInfo }
    | null
  >(null);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [projectError, setProjectError] = useState<unknown>(null);
  const [sidebarNotice, setSidebarNotice] = useState('');
  const [projectExpansion, setProjectExpansion] = useState<Record<string, boolean>>({});
  const setProjectOpen = useCallback((id: string, expanded: boolean) => {
    setProjectExpansion(prev => prev[id] === expanded ? prev : { ...prev, [id]: expanded });
  }, []);
  const [selected, setSelected] = useState<SessionInfo | null>(null);
  const [waiting, setWaiting] = useState<Array<{ sessionId: string; count: number }>>([]);

  const projectsByPath = useMemo(() => new Map(projects.map(project => [project.path, project])), [projects]);
  const selectedProject = projectForPath(projectsByPath, selected?.workspacePath);
  const selectedProjectId = selectedProject?.id;
  useEffect(() => {
    if (selectedProjectId) setProjectOpen(selectedProjectId, true);
  }, [selectedSessionId, selectedProjectId, setProjectOpen]);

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

  useEffect(() => {
    let active = true;
    get<{ projects: ConsoleProject[] }>('/api/projects')
      .then(result => { if (active) { setProjects(result.projects); setProjectError(null); } })
      .catch(err => { if (active) setProjectError(err); });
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
      setSessions(res.sessions);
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
  }, [archived, query]);

  useEffect(() => {
    ++requestVersion.current;
    setMessageMatches([]);
    setNextMatchCursor(null);
    setSearchingMessages(Boolean(query.trim()));
    setLoadingMatches(false);
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => { clearTimeout(timer); ++requestVersion.current; };
  }, [load, query]);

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
    }, 30_000);
    return () => clearInterval(timer);
  }, [load]);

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

  // Keep the open session even when it is not in the current (filtered) list.
  useEffect(() => {
    if (!selectedSessionId) {
      setSelected(null);
      return;
    }
    const inList = sessions?.find((s) => s.id === selectedSessionId);
    if (inList) {
      setSelected(inList);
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
          setSelected(session);
        }
      })
      .catch(() => { if (!cancelled) navigate('/', true); });
    return () => { cancelled = true; };
  }, [selectedSessionId, sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSessionUpdated = useCallback((s: SessionInfo) => {
    setSessions((prev) => (prev ? prev.map((x) => (x.id === s.id ? s : x)) : prev));
    setSelected((prev) => (prev && prev.id === s.id ? s : prev));
  }, []);

  const open = (id: string) => {
    navigate(`/s/${id}`);
    setSidebarOpen(false);
  };

  const openMatch = (match: MessageSearchMatch) => {
    navigate(`/s/${match.sessionId}${qs({ message: match.entryId, q: query.trim() })}`);
    setJumpRevision((value) => value + 1);
    setSidebarOpen(false);
  };

  const onSessionCreated = useCallback((s: SessionInfo) => {
    setArchived(false);
    setSessions((prev) => [s, ...(prev ?? []).filter((x) => x.id !== s.id)]);
    setSelected(s);
    navigate(`/s/${s.id}`);
  }, []);

  const waitingElsewhere = waiting.filter((w) => w.sessionId !== selectedSessionId);
  const titleOf = (id: string) => sessions?.find((s) => s.id === id)?.title || t('sessions.untitled');

  function renderSession(s: SessionInfo, grouped = false) {
    const title = s.title || t('sessions.untitled');
    const canRemove = !s.running && (!keyCapped(key) || s.apiKey?.id === key?.id);
    return (
      <li className="conversation-row" key={s.id}>
        <button type="button" className="session-item conversation-link" aria-current={s.id === selectedSessionId ? 'true' : undefined}
          title={title} onClick={() => open(s.id)}>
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
        {canRemove ? (
          <button type="button" className="btn icon ghost small conversation-remove"
            aria-label={t('sessions.removeNamed', { title })} title={t('sessions.removeNamed', { title })}
            onClick={() => setDialog({ kind: 'delete-session', session: s })}>
            <Icon name="trash" size={14} />
          </button>
        ) : null}
      </li>
    );
  }

  return (
    <div className={`console ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`} style={{ '--session-sidebar-width': `${panel.width}px` } as CSSProperties}>
      {sidebarOpen ? <div className="scrim only-mobile" onClick={closeSidebar} /> : null}
      <aside id="session-sidebar" className={`sidebar project-sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={t('sessions.title')} aria-hidden={!sidebarExpanded} inert={!sidebarExpanded}>
        <PanelResizer edge="right" controls="session-sidebar" label={t('layout.resizeSessions')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
        <div className="sidebar-head">
          <div className="project-sidebar-top">
            <h2>{t('sessions.title')}</h2>
            <button type="button" className="btn small project-new-chat" onClick={() => setDialog({ kind: 'new' })}>
              <Icon name="plus" size={16} />{t('sessions.new')}
            </button>
            <button type="button" className="btn ghost icon only-mobile" onClick={closeSidebar} aria-label={t('sessions.hideSidebar')} title={t('sessions.hideSidebar')} aria-controls="session-sidebar">
              <Icon name="panelLeft" size={18} />
            </button>
          </div>
          <ErrorAlert error={projectError} />
          <div className="search">
            <Icon name="search" size={16} />
            <input type="search" maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sessions.search')} aria-label={t('sessions.search')} />
          </div>
          <div className="seg project-session-filter" role="group">
            <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>
              {t('sessions.active')}
            </button>
            <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>
              {t('sessions.archived')}
            </button>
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
        <ul className="session-list">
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
                <div className="project-section-head">
                  <h3>{t('projects.list')}</h3>
                  <button type="button" className="btn ghost small project-add" onClick={() => setDialog({ kind: 'add-project' })}>
                    <Icon name="plus" size={14} />{t('projects.addShort')}
                  </button>
                </div>
                <ul className="project-tree">
                  {projects.map((item, index) => {
                    const expanded = projectExpansion[item.id] ?? index === 0;
                    const group = projectSessions.get(item.id) ?? [];
                    return (
                      <li key={item.id} className="project-folder" data-open={expanded} data-current={item.id === selectedProjectId}>
                        <div className="project-folder-row">
                          <button type="button" className="project-folder-toggle btn ghost"
                            aria-expanded={expanded} aria-controls={`project-sessions-${item.id}`}
                            aria-label={item.name} title={item.path} onClick={() => setProjectOpen(item.id, !expanded)}>
                            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
                            <span className="project-folder-icon"><Icon name="folder" size={16} /></span>
                            <span className="project-folder-title">{item.name}</span>
                            {sessions !== null ? <span className="project-conversation-count" aria-label={t('projects.sessionCount', { count: group.length })}>{group.length}</span> : null}
                          </button>
                          <button type="button" className="btn ghost small icon"
                            aria-label={t('projects.newSessionIn', { name: item.name })}
                            title={t('projects.newSessionIn', { name: item.name })}
                            onClick={() => { setProjectOpen(item.id, true); setDialog({ kind: 'new', project: item }); }}>
                            <Icon name="plus" size={16} />
                          </button>
                          <button type="button" className="btn ghost small icon"
                            aria-label={t('projects.manageNamed', { name: item.name })}
                            title={t('projects.manageNamed', { name: item.name })}
                            onClick={() => setDialog({ kind: 'project-settings', project: item })}>
                            <Icon name="sliders" size={15} />
                          </button>
                        </div>
                        <ul className="project-session-list" id={`project-sessions-${item.id}`} hidden={!expanded}>
                          {group.map(item => renderSession(item, true))}
                          {sessions !== null && !group.length ? <li className="project-empty">{t(archived ? 'projects.emptyArchived' : 'projects.empty')}</li> : null}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              </li>
              {otherSessions.length ? <li className="search-heading">{t('projects.otherSessions')}</li> : null}
              {otherSessions.map(item => renderSession(item))}
            </>
          )}
          {sessions === null && !query.trim() ? <li className="project-empty"><Spinner /></li> : null}
          {sessions?.length === 0 && !projects.length && !query.trim() ? <li className="empty">{t('sessions.empty')}</li> : null}
        </ul>
        {canImport ? (
          <div className="sidebar-foot">
            <button type="button" className="btn small ghost" onClick={() => setDialog({ kind: 'import' })}>
              <Icon name="history" size={15} />
              {t('sessions.import')}
            </button>
          </div>
        ) : null}
      </aside>

      {selected ? (
        <SessionView
          key={selected.id}
          session={selected}
          project={selectedProject}
          searchTarget={selected.id === selectedSessionId ? searchTarget : undefined}
          sideChatTarget={selected.id === selectedSessionId ? sideChatTarget : null}
          onOutlineJump={(entryId) => { navigate(`/s/${selected.id}${qs({ message: entryId, source: 'outline' })}`); setJumpRevision(value => value + 1); }}
          workspaceRoot={workspaceRoot}
          models={models}
          onSessionUpdated={onSessionUpdated}
          onSessionCreated={onSessionCreated}
          onDeleted={() => {
            navigate('/', true);
            void load();
          }}
          onToggleSidebar={toggleSidebar}
          sidebarExpanded={sidebarExpanded}
          onImport={() => (canImport ? setDialog({ kind: 'import' }) : undefined)}
        />
      ) : (
        <div className="main">
          <div className="session-head">
            <button id="session-sidebar-toggle" type="button" className="btn ghost icon small" onClick={toggleSidebar} aria-label={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} title={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} aria-controls="session-sidebar" aria-expanded={sidebarExpanded}>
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
      )}

      {dialog?.kind === 'new' ? (
        <NewSessionDialog
          project={dialog.project}
          onClose={() => setDialog(null)}
          onCreated={(s) => {
            setDialog(null);
            setQuery('');
            onSessionCreated(s);
            setSidebarOpen(false);
          }}
        />
      ) : null}
      {dialog?.kind === 'add-project' ? <AddProjectDialog onClose={() => setDialog(null)} onAdded={item => {
        setProjects(current => [...current.filter(value => value.id !== item.id), item]);
        setProjectError(null);
        setProjectOpen(item.id, true);
        setArchived(false);
        setQuery('');
        setDialog({ kind: 'project-settings', project: item });
      }} /> : null}
      {dialog?.kind === 'project-settings' ? <ProjectSettingsDialog key={dialog.project.id} project={dialog.project}
        onClose={() => setDialog(null)} onRemoved={() => {
          const removed = dialog.project;
          setProjects(current => current.filter(item => item.id !== removed.id));
          setSidebarNotice(t('projects.removed', { name: removed.name }));
          setDialog(null);
        }} /> : null}
      {dialog?.kind === 'delete-session' ? <DeleteSessionDialog session={dialog.session}
        onClose={() => setDialog(null)} onDeleted={() => {
          const removed = dialog.session;
          if (removed.id === selectedSessionId) { setSelected(null); navigate('/', true); }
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
