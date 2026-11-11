import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { ApprovalInfo, ModelInfo, PendingQuestion, SessionInfo } from '../../../../shared/api.js';
import { get, qs } from '../../api';
import { useSignedInKey } from '../../auth';
import { ErrorAlert, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate, usePath } from '../../router';
import { ImportDialog, NewSessionDialog } from './dialogs';
import { SessionView } from './SessionView';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';

export function ConsolePage() {
  const { t, lang } = useI18n();
  const panel = usePanelWidth('sessions');
  // Importing Codex sessions reaches folders anywhere on the host: full-console keys only.
  const canImport = useSignedInKey()?.access !== 'folder';
  const path = usePath();
  const selectedId = /^\/s\/([^/]+)/.exec(path)?.[1] ?? null;
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState('');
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

  const [dialog, setDialog] = useState<'new' | 'import' | null>(null);
  const [selected, setSelected] = useState<SessionInfo | null>(null);
  const [waiting, setWaiting] = useState<Array<{ sessionId: string; count: number }>>([]);

  const load = useCallback(async () => {
    try {
      const res = await get<{ sessions: SessionInfo[]; workspaceRoot: string }>(`/api/sessions${qs({ archived: archived ? 1 : undefined, q: query.trim() || undefined })}`);
      setSessions(res.sessions);
      setWorkspaceRoot(res.workspaceRoot);
      setError(null);
    } catch (err) {
      setError(err);
      setSessions((prev) => prev ?? []);
    }
  }, [archived, query]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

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
    if (!selectedId) {
      setSelected(null);
      return;
    }
    const inList = sessions?.find((s) => s.id === selectedId);
    if (inList) {
      setSelected(inList);
      return;
    }
    if (selected?.id === selectedId) return;
    get<{ session: SessionInfo }>(`/api/sessions/${selectedId}`)
      .then((r) => setSelected(r.session))
      .catch(() => navigate('/', true));
  }, [selectedId, sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSessionUpdated = useCallback((s: SessionInfo) => {
    setSessions((prev) => (prev ? prev.map((x) => (x.id === s.id ? s : x)) : prev));
    setSelected((prev) => (prev && prev.id === s.id ? s : prev));
  }, []);

  const open = (id: string) => {
    navigate(`/s/${id}`);
    setSidebarOpen(false);
  };

  const onSessionCreated = useCallback((s: SessionInfo) => {
    setArchived(false);
    setSessions((prev) => [s, ...(prev ?? []).filter((x) => x.id !== s.id)]);
    setSelected(s);
    navigate(`/s/${s.id}`);
  }, []);

  const waitingElsewhere = waiting.filter((w) => w.sessionId !== selectedId);
  const titleOf = (id: string) => sessions?.find((s) => s.id === id)?.title || t('sessions.untitled');

  return (
    <div className={`console ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`} style={{ '--session-sidebar-width': `${panel.width}px` } as CSSProperties}>
      {sidebarOpen ? <div className="scrim only-mobile" onClick={closeSidebar} /> : null}
      <aside id="session-sidebar" className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={t('sessions.title')} aria-hidden={!sidebarExpanded} inert={!sidebarExpanded}>
        <PanelResizer edge="right" controls="session-sidebar" label={t('layout.resizeSessions')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
        <div className="sidebar-head">
          <div className="sidebar-actions">
            <button type="button" className="btn primary" onClick={() => setDialog('new')}>
              <Icon name="plus" size={16} />
              {t('sessions.new')}
            </button>
            <button type="button" className="btn ghost icon only-mobile" onClick={closeSidebar} aria-label={t('sessions.hideSidebar')} title={t('sessions.hideSidebar')} aria-controls="session-sidebar">
              <Icon name="panelLeft" size={18} />
            </button>
          </div>
          <div className="search">
            <Icon name="search" size={16} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sessions.search')} aria-label={t('sessions.search')} />
          </div>
          <div className="seg" role="group">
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
        {sessions === null ? (
          <div style={{ padding: 16 }}>
            <Spinner />
          </div>
        ) : sessions.length === 0 ? (
          <p className="empty">{query ? t('sessions.emptySearch') : t('sessions.empty')}</p>
        ) : (
          <ul className="session-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <button type="button" className="session-item" aria-current={s.id === selectedId ? 'true' : undefined} onClick={() => open(s.id)}>
                  <div className="title">
                    {s.running ? <span className="spinner" aria-label={t('sessions.running')} /> : null}
                    <span>{s.title || t('sessions.untitled')}</span>
                    {waiting.some((w) => w.sessionId === s.id) ? <Icon name="shield" size={14} className="waiting-icon" role="img" aria-hidden={false} aria-label={t('sessions.needsYou')} /> : null}
                  </div>
                  {s.apiKey || s.forkedFrom ? (
                    <div className="meta tags">
                      {s.apiKey ? (
                        <span className="badge" title={t('session.viaKeyHint')}>
                          <Icon name="key" size={12} /> {s.apiKey.label}
                        </span>
                      ) : null}
                      {s.forkedFrom ? (
                        <span className="badge">
                          <Icon name="fork" size={12} /> {t('sessions.forked')}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="meta">
                    {t('sessions.updated', { time: fmtRelative(lang, t, s.updatedAt) })}
                    {s.workspacePath ? ` · ${s.workspacePath}` : ''}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
        {canImport ? (
          <div className="sidebar-foot">
            <button type="button" className="btn small ghost" onClick={() => setDialog('import')}>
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
          onImport={() => (canImport ? setDialog('import') : undefined)}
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
              <button type="button" className="btn primary" onClick={() => setDialog('new')}>
                <Icon name="plus" size={16} />
                {t('sessions.new')}
              </button>
            </div>
          </div>
        </div>
      )}

      {dialog === 'new' ? (
        <NewSessionDialog
          onClose={() => setDialog(null)}
          onCreated={(s) => {
            setDialog(null);
            setArchived(false);
            setSessions((prev) => [s, ...(prev ?? [])]);
            open(s.id);
          }}
        />
      ) : null}
      {dialog === 'import' ? (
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
