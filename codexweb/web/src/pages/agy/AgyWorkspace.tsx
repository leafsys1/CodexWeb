import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConsoleProject } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { useNavigate, useLocation } from '../../router';
import {
  agyRequest, agySessionId, agySessionUrl, relativeWorkspacePath, type AgyDirectory,
  type AgySession, type AgySnapshot,
} from './api';
import { AgySessionView } from './AgySessionView';

function NewAgySession({ root, projects, initialPath, onClose, onCreate, onError }: {
  root: string | null; projects: ConsoleProject[]; initialPath?: string; onClose: () => void;
  onCreate: (session: AgySnapshot) => void; onError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [listing, setListing] = useState<AgyDirectory | null>(null);
  const [cwd, setCwd] = useState(initialPath ?? '');
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void agyRequest<AgyDirectory>('/workspaces' + qs({ path: cwd }), undefined, controller.signal).then(next => {
      setListing(next);
      setError(null);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(cause);
      onError(cause);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [cwd, onError]);

  const availableProjects = root && listing ? projects.map(project => ({
    ...project, cwd: root + '/' + project.path,
  })).filter(project => relativeWorkspacePath(listing.root, project.cwd) !== null) : [];

  async function create() {
    if (!listing || loading || creating) return;
    setCreating(true);
    setError(null);
    try { onCreate(await agyRequest<AgySnapshot>('/sessions', { cwd: listing.cwd })); }
    catch (cause) { setError(cause); onError(cause); setCreating(false); }
  }

  return <Modal title={t('sessions.new')} onClose={creating ? () => {} : onClose} closeOnBackdropClick={!creating}>
    <div className="agy-form">
      <ErrorAlert error={error} />
      {availableProjects.length ? <label>{t('agy.project')}
        <select value={availableProjects.some(project => project.cwd === cwd) ? cwd : ''}
          disabled={creating} onChange={event => setCwd(event.target.value)}>
          <option value="">{t('files.root')}</option>
          {availableProjects.map(project => <option key={project.id} value={project.cwd}>{project.name}</option>)}
        </select>
      </label> : null}
      {loading ? <Spinner /> : null}
      {listing ? <>
        <span className="mono agy-path">{listing.cwd}</span>
        <div className="agy-directory">
          {listing.parent !== null ? <button type="button" className="btn ghost small" disabled={loading || creating}
            onClick={() => setCwd(listing.parent!)}><Icon name="arrowUp" size={15} />{t('common.back')}</button> : null}
          {listing.directories.map(directory => <button type="button" className="btn ghost small" disabled={loading || creating}
            key={directory.path} onClick={() => setCwd(directory.path)}><Icon name="folder" size={15} />{directory.name}</button>)}
        </div>
      </> : !loading && cwd ? <button type="button" className="btn" onClick={() => setCwd('')}>{t('files.root')}</button> : null}
      <button type="button" className="btn primary" disabled={!listing || loading || creating || Boolean(error)}
        onClick={() => void create()}>{t('sessions.new')}</button>
    </div>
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
  const [creating, setCreating] = useState(false);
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
    setCreating(false);
    setMobile(false);
    navigate(agySessionUrl(state.sessionId), Boolean(projectId));
    void readList();
  }

  const term = query.trim().toLocaleLowerCase();
  const matches = (rows ?? []).filter(row => Boolean(row.web?.archived) === archived &&
    [row.web?.title ?? row.title, row.cwd].some(value => value.toLocaleLowerCase().includes(term)))
    .sort((a, b) => Number(!!b.web?.pinned) - Number(!!a.web?.pinned) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const groups = groupedSessions(matches, projects, root);
  const projectTarget = projectId && root ? projects.find(project => project.id === projectId) : undefined;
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
          <button type="button" className="btn small primary" onClick={() => setCreating(true)}>
            <Icon name="plus" size={15} />{t('sessions.new')}</button>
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
        {rows && !matches.length ? <p className="empty">{t(term ? 'sessions.emptySearch' : 'sessions.empty')}</p> : null}
        {[...groups].map(([group, sessions]) => <section className="agy-session-group" key={group}>
          <h3 title={sessions[0]!.cwd}><Icon name="folder" size={15} />{projects.find(project => project.id === group)?.name ?? group}</h3>
          {sessions.map(session => {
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
          })}
        </section>)}
      </div>
      <div className="sidebar-foot agy-sidebar-title">
        <span className="muted">{t('agy.engineName')} {version}</span><span className="spacer" />
        <button type="button" className="btn ghost small" onClick={onAccount}><Icon name="user" size={15} />{t('agy.googleAccount')}</button>
      </div>
    </aside>
    {active ? <AgySessionView key={active} id={active} root={root} imagesAllowed={imagesAllowed}
      onChange={updateSession} onGatewayError={onGatewayError} toggleSidebar={toggleMobile} /> : (
      <section className="main">
        <header className="session-head">
          <button className="btn ghost icon small" type="button" aria-label={t('sessions.showSidebar')} onClick={toggleMobile}>
            <Icon name="panelLeft" /></button>
          <div className="titles"><h2>{t('agy.engineName')}</h2></div>
        </header>
        <div className="center-page agy-empty">
          <div>
            <p className="muted">{t('session.pick')}</p>
            <button type="button" className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />{t('sessions.new')}</button>
          </div>
        </div>
      </section>
    )}
    {creating || projectTarget ? <NewAgySession key={projectTarget?.id ?? 'new'} root={root} projects={projects}
      initialPath={projectTarget && root ? root + '/' + projectTarget.path : undefined} onClose={() => {
        setCreating(false);
        if (projectId) navigate(pathname ?? '/agy', true);
      }}
      onCreate={sessionCreated} onError={onGatewayError} /> : null}
  </main>;
}
