import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsoleProject } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { Menu } from '../../components/Menu';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { useNavigate, useLocation } from '../../router';
import {
  agyRequest, agySessionId, agySessionUrl, relativeWorkspacePath, type AgyDirectory,
  type AgySession, type AgySnapshot,
} from './api';
import { AgySessionView } from './AgySessionView';
import { AgySecurityPresetButton } from './AgySecurityPreset';
import { AddProjectDialog } from '../console/ProjectDialogs';

type CreateDialog = { kind: 'project' } | { kind: 'session'; project?: ConsoleProject };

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

  const availableProjects = root && listing ? projects.map(project => ({
    ...project, cwd: root + '/' + project.path,
  })).filter(project => relativeWorkspacePath(listing.root, project.cwd) !== null) : [];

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
        <select value={availableProjects.some(project => project.cwd === cwd) ? cwd : ''}
          disabled={creating} onChange={event => setCwd(event.target.value)}>
          <option value="">{t('files.root')}</option>
          {availableProjects.map(project => <option key={project.id} value={project.cwd}>{project.name}</option>)}
        </select>
      </label> : null}
      {loading ? <Spinner /> : null}
      {listing ? <>
        <span className="mono agy-path">{listing.cwd}</span>
        {!project ? <div className="agy-directory">
          {listing.parent !== null ? <button type="button" className="btn ghost small" disabled={loading || creating}
            onClick={() => setCwd(listing.parent!)}><Icon name="arrowUp" size={15} />{t('common.back')}</button> : null}
          {listing.directories.map(directory => <button type="button" className="btn ghost small" disabled={loading || creating}
            key={directory.path} onClick={() => setCwd(directory.path)}><Icon name="folder" size={15} />{directory.name}</button>)}
        </div> : null}
      </> : !loading && cwd ? <button type="button" className="btn" onClick={() => setCwd('')}>{t('files.root')}</button> : null}
      <button type="submit" className="btn primary" disabled={!listing || loading || creating || Boolean(error) || !projectDirectoryReady}>{t('sessions.new')}</button>
    </form>
  </Modal>;
}

function groupedSessions(rows: AgySession[], projects: ConsoleProject[], root: string | null) {
  const groups = new Map<string, AgySession[]>();
  const byDepth = [...projects].sort((a, b) => b.path.length - a.path.length);
  for (const row of rows) {
    const relative = root ? relativeWorkspacePath(root, row.cwd) : null;
    const project = relative === null ? undefined : byDepth.find(item => relative === item.path || relative.startsWith(item.path + '/'));
    const group = project?.id ?? row.cwd;
    const sessions = groups.get(group);
    if (sessions) sessions.push(row);
    else groups.set(group, [row]);
  }
  return groups;
}

export function AgyWorkspace({ version, imagesAllowed, onAccount, onGatewayError }: {
  version: string | null; imagesAllowed: boolean; onAccount: () => void; onGatewayError: (cause: unknown) => void;
}) {
  const navigate = useNavigate();
  const { t, lang } = useI18n();
  const location = useLocation();
  const [pathname, queryString] = location.split('?');
  const active = agySessionId(pathname ?? '');
  const projectId = new URLSearchParams(queryString).get('project');
  const [rows, setRows] = useState<AgySession[] | null>(null);
  const [projects, setProjects] = useState<ConsoleProject[]>([]);
  const [root, setRoot] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState<CreateDialog | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [mobile, setMobile] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const requestId = useRef(0);
  const readList = useCallback(async (signal?: AbortSignal) => {
    const id = ++requestId.current;
    try {
      const result = await agyRequest<{ sessions: AgySession[] }>('/sessions', undefined, signal);
      if (id !== requestId.current || signal?.aborted) return;
      setRows(result.sessions);
      setError(null);
    } catch (cause) {
      if (id !== requestId.current || signal?.aborted) return;
      onGatewayError(cause);
      setError(cause);
    }
  }, [onGatewayError]);

  useEffect(() => {
    const controller = new AbortController();
    void readList(controller.signal);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void readList(controller.signal);
    }, 20000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [readList]);
  useEffect(() => {
    let alive = true;
    void get<{ projects: ConsoleProject[]; workspaceRoot: string }>('/api/projects').then(data => {
      if (alive) { setProjects(data.projects); setRoot(data.workspaceRoot); }
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const updateSession = useCallback((state: AgySnapshot) => {
    setRows(current => {
      if (!current) return current;
      const prior = current.find(row => row.sessionId === state.sessionId);
      const needsApproval = Boolean(state.permissions?.length);
      if (prior && prior.title === state.title && prior.running === state.busy && prior.needsApproval === needsApproval &&
          prior.web?.title === state.web?.title && prior.web?.pinned === state.web?.pinned && prior.web?.archived === state.web?.archived)
        return current;
      const updated = {
        sessionId: state.sessionId, cwd: state.cwd, title: state.title, web: state.web,
        running: state.busy, needsApproval, updatedAt: prior?.updatedAt ?? new Date().toISOString(),
      };
      return prior ? current.map(row => row.sessionId === state.sessionId ? updated : row) : [updated, ...current];
    });
  }, []);

  function sessionCreated(state: AgySnapshot) {
    updateSession(state);
    setArchived(false);
    setQuery('');
    setCreating(null);
    setMobile(false);
    navigate(agySessionUrl(state.sessionId), Boolean(projectId));
    void readList();
  }

  function sessionDeleted(id: string) {
    requestId.current++;
    setRows(current => current?.filter(row => row.sessionId !== id) ?? current);
    navigate('/agy', true);
    void readList();
  }

  const term = query.trim().toLocaleLowerCase();
  const matches = (rows ?? []).filter(row => Boolean(row.web?.archived) === archived &&
    [row.web?.title ?? row.title, row.cwd].some(value => value.toLocaleLowerCase().includes(term)))
    .sort((a, b) => Number(!!b.web?.pinned) - Number(!!a.web?.pinned) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const groups = groupedSessions(matches, projects, root);
  const projectTarget = projectId && root ? projects.find(project => project.id === projectId) : undefined;
  const sessionProject = creating?.kind === 'session' ? creating.project : projectTarget;
  const projectsInView = projects.filter(project => {
    if (groups.has(project.id)) return true;
    return !archived && (!term || [project.name, project.path].some(value => value.toLocaleLowerCase().includes(term)));
  });
  const registeredProjects = new Set(projects.map(project => project.id));
  const standalone = [...groups].filter(([group]) => !registeredProjects.has(group));
  const createMenu = {
    label: t('agy.newItem'),
    items: [
      { label: t('agy.createProject'), icon: 'folder' as const, onSelect: () => setCreating({ kind: 'project' }) },
      { label: t('agy.createSession'), icon: 'message' as const, onSelect: () => setCreating({ kind: 'session' }) },
    ],
  };
  const newMenu = () => <div className="agy-new-menu">
    <Menu {...createMenu}>
      <Icon name="plus" size={15} />{createMenu.label}<Icon name="chevronDown" size={13} />
    </Menu>
  </div>;

  function renderSession(session: AgySession) {
    const href = agySessionUrl(session.sessionId);
    const title = session.web?.title || session.title;
    const label = session.needsApproval ? t('sessions.needsYou') : session.running ? t('sessions.running')
      : fmtRelative(lang, t, session.updatedAt ? Date.parse(session.updatedAt) : null);
    return <a key={session.sessionId} className="session-item" href={href} aria-current={active === session.sessionId ? 'true' : undefined}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault(); setMobile(false); navigate(href);
      }}>
      <span className="title">{session.web?.pinned ? <Icon name="bookmark" size={13} /> : null}
        <span title={title}>{title}</span></span><span className="meta">{label}</span>
    </a>;
  }

  function setProjectExpanded(id: string, expanded: boolean) {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (expanded) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const toggleMobile = () => {
    if (window.matchMedia('(max-width:860px)').matches) setMobile(value => !value);
    else setSidebar(value => !value);
  };

  return <main className={`console agy-console${sidebar ? '' : ' sidebar-collapsed'}`}>
    {mobile ? <div className="scrim" onClick={() => setMobile(false)} /> : null}
    <aside className={`sidebar${mobile ? ' open' : ''}`} aria-label={t('sessions.title')}>
      <div className="sidebar-head">
        <div className="agy-sidebar-title">
          <strong>{t('sessions.title')}</strong>
          <span className="spacer" />
          <button type="button" className="btn ghost small icon" title={t('common.refresh')} aria-label={t('common.refresh')}
            onClick={() => void readList()}><Icon name="refresh" size={15} /></button>
          {newMenu()}
        </div>
        <div className="search"><Icon name="search" size={16} />
          <input type="search" value={query} aria-label={t('sessions.search')} placeholder={t('sessions.search')}
            onChange={event => setQuery(event.target.value)} /></div>
        <div className="seg">
          <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>{t('sessions.active')}</button>
          <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>{t('sessions.archived')}</button>
        </div>
        <ErrorAlert error={error} />
      </div>
      <div className="session-list">
        {!rows && !error ? <Spinner label={t('common.loading')} /> : null}
        {rows && !matches.length && !projectsInView.length ? <p className="empty">{t(term ? 'sessions.emptySearch' : 'sessions.empty')}</p> : null}
        {projectsInView.map(project => {
          const sessions = groups.get(project.id) ?? [];
          const expanded = !collapsed.has(project.id);
          const controls = 'agy-project-sessions-' + project.id;
          return <section className="agy-session-group" key={project.id}>
            <div className="agy-project-row">
              <button type="button" className="btn ghost agy-project-toggle" aria-expanded={expanded} aria-controls={controls}
                title={project.path} onClick={() => setProjectExpanded(project.id, !expanded)}>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />
                <Icon name="folder" size={15} /><span>{project.name}</span>
              </button>
              {!archived ? <button type="button" className="btn ghost icon small"
                aria-label={t('agy.newSessionInProject', { name: project.name })} title={t('agy.newSessionInProject', { name: project.name })}
                onClick={() => { setProjectExpanded(project.id, true); setCreating({ kind: 'session', project }); }}>
                <Icon name="plus" size={14} />
              </button> : null}
            </div>
            <div id={controls} className="agy-project-sessions" hidden={!expanded}>
              {sessions.map(renderSession)}
              {rows && !sessions.length ? <p className="muted agy-project-empty">{t('projects.empty')}</p> : null}
            </div>
          </section>;
        })}
        {standalone.map(([group, sessions]) => <section className="agy-session-group" key={group}>
          <h3 title={sessions[0]!.cwd}><Icon name="folder" size={15} />{group === root ? t('projects.otherSessions') : group}</h3>
          {sessions.map(renderSession)}
        </section>)}
      </div>
      <div className="sidebar-foot agy-sidebar-title">
        <span className="muted">{t('agy.engineName')} {version}</span><span className="spacer" />
        <button type="button" className="btn ghost small" onClick={onAccount}><Icon name="user" size={15} />{t('agy.googleAccount')}</button>
      </div>
    </aside>
    {active ? <AgySessionView key={active} id={active} root={root} imagesAllowed={imagesAllowed}
      onChange={updateSession} onDeleted={sessionDeleted} onGatewayError={onGatewayError} toggleSidebar={toggleMobile} /> : (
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
    )}
    {creating?.kind === 'project' ? <AddProjectDialog onClose={() => setCreating(null)} onAdded={project => {
      setProjects(current => [...current.filter(item => item.id !== project.id), project]);
      setProjectExpanded(project.id, true);
      setArchived(false);
      setQuery('');
      setCreating(null);
    }} /> : null}
    {creating?.kind === 'session' || (!creating && projectTarget) ? <NewAgySession key={sessionProject?.id ?? 'new'} root={root} projects={projects}
      project={sessionProject} onClose={() => {
        setCreating(null);
        if (projectId) navigate(pathname ?? '/agy', true);
      }}
      onCreate={sessionCreated} onError={onGatewayError} /> : null}
  </main>;
}
