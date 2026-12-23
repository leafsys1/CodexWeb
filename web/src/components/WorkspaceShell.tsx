import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { AuthState } from '../../../shared/api.js';
import { CollaborationAccess, setCollabOwner } from '../pages/collab/access';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { AppRouteContext, navigate, useBrowserAddress } from '../router';
import { ConsolePage } from '../pages/console/ConsolePage';
import { DshPage, type DshPageHandle } from '../pages/DshPage';
import { Spinner } from './ui';
import { AgyRailUsage } from './AgyRailUsage';
import { CodexRailUsage } from './CodexRailUsage';
import './workspaceShell.css';

const SettingsDrawer = lazy(() => import('../pages/admin/AdminPage').then(module => ({ default: module.SettingsDrawer })));
const AgyPage = lazy(() => import('../pages/AgyPage').then(module => ({ default: module.AgyPage })));
const CollabHubPage = lazy(() => import('../pages/collab/CollabHubPage').then(module => ({ default: module.CollabHubPage })));
const OverviewPage = lazy(() => import('../pages/overview/OverviewPage').then(module => ({ default: module.OverviewPage })));
const apps = ['codex', 'dsh', 'agy', 'collab', 'overview'] as const;
type WorkspaceApp = typeof apps[number];
type Addresses = Record<WorkspaceApp, string>;
const defaults: Addresses = { codex: '/', dsh: '/dsh', agy: '/agy', collab: '/?view=collab', overview: '/?view=overview' };
const labels = { codex: 'nav.console', dsh: 'nav.dsh', agy: 'nav.agy', collab: 'nav.collab', overview: 'nav.overview' } as const;

function appFor(address: string): WorkspaceApp | null {
  const [path, query = ''] = address.split('?', 2);
  const cleanPath = (path ?? '/').split('#', 1)[0]!;
  if (cleanPath === '/admin' || cleanPath.startsWith('/admin/')) return null;
  if (cleanPath === '/dsh' || cleanPath.startsWith('/dsh/s/')) return 'dsh';
  if (cleanPath === '/agy' || cleanPath.startsWith('/agy/s/')) return 'agy';
  if (cleanPath === '/collab' || cleanPath.startsWith('/collab/') || cleanPath === '/duo' || cleanPath.startsWith('/duo/')) return 'collab';
  if (cleanPath === '/overview' || cleanPath.startsWith('/overview/') || cleanPath === '/orca' || cleanPath.startsWith('/orca/')) return 'overview';
  const view = new URLSearchParams(query.split('#', 1)[0]).get('view');
  if (cleanPath === '/' && (view === 'collab' || view === 'duo')) return 'collab';
  if (cleanPath === '/' && (view === 'overview' || view === 'orca')) return 'overview';
  return 'codex';
}

function remembered(storage: string): { addresses: Addresses; active: WorkspaceApp } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? '{}');
    return {
      addresses: {
        codex: typeof saved.codex === 'string' && /^\/s\/[^/?#]+(?:\?[^#]*)?$/.test(saved.codex) ? saved.codex : '/',
        dsh: typeof saved.dsh === 'string' && /^\/dsh\/s\/[\w-]{1,200}$/.test(saved.dsh) ? saved.dsh : '/dsh',
        agy: typeof saved.agy === 'string' && /^\/agy\/s\/[^/?#]+$/.test(saved.agy) ? saved.agy : '/agy',
        collab: typeof saved.collab === 'string' && (/^\/\?view=(?:collab|duo)/.test(saved.collab) || /^\/(?:collab|duo)(?:\/|$)/.test(saved.collab))
          ? saved.collab : '/?view=collab',
        overview: typeof saved.overview === 'string' && (/^\/\?view=overview/.test(saved.overview) || /^\/overview(?:\/|$)/.test(saved.overview))
          ? saved.overview : '/?view=overview',
      },
      active: saved.active === 'dsh' || saved.active === 'agy' || saved.active === 'collab' || saved.active === 'overview' ? saved.active : 'codex',
    };
  } catch { return { addresses: defaults, active: 'codex' }; }
}

function RailLink({ href, label, active, children }: {
  href: string; label: string; active: boolean; children: React.ReactNode;
}) {
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }
  return <a href={href} className="workspace-rail-action" aria-label={label} aria-current={active ? 'page' : undefined} onClick={open}>
    {children}
    <span className="workspace-rail-tooltip" aria-hidden="true">{label}</span>
  </a>;
}

function canUseCollaboration(auth: AuthState) {
  return auth.admin && auth.key?.access === 'full' && auth.key.maxSandbox === 'danger-full-access'
    && auth.key.allowNetwork && auth.key.approvals !== 'deny';
}

export function WorkspaceShell({ auth, onAuth, onSignOut }: {
  auth: AuthState; onAuth: (next: AuthState) => void; onSignOut: () => Promise<void>;
}) {
  const { t } = useI18n();
  const storage = 'cc.harness.destinations.' + auth.key?.id;
  const address = useBrowserAddress();
  const requestedApp = appFor(address);
  const [initial] = useState(() => remembered(storage));
  const [lastActive, setLastActive] = useState(initial.active);
  const [addresses, setAddresses] = useState<Addresses>(initial.addresses);
  const active = requestedApp ?? lastActive;
  const [visited, setVisited] = useState<ReadonlySet<WorkspaceApp>>(() => new Set([active]));
  const dsh = useRef<DshPageHandle>(null);
  const current = useRef(requestedApp);
  current.current = requestedApp;

  useLayoutEffect(() => {
    if (!requestedApp) return;
    setLastActive(requestedApp);
    setAddresses(old => old[requestedApp] === address ? old : { ...old, [requestedApp]: address });
    setVisited(old => old.has(requestedApp) ? old : new Set([...old, requestedApp]));
  }, [address, requestedApp]);

  const owner = canUseCollaboration(auth) ? auth.key!.id : null;
  useLayoutEffect(() => {
    setCollabOwner(owner);
    return () => setCollabOwner(null);
  }, [owner]);

  // Start one read-only AGY warm-up after navigation has settled for an authorized browser.
  const canWarmAgy = Boolean(owner);
  useEffect(() => {
    if (!canWarmAgy || visited.has('agy')) return;
    const warm = () => {
      if (document.visibilityState === 'visible') setVisited(old => new Set([...old, 'agy']));
    };
    const timer = window.setTimeout(warm, 800);
    document.addEventListener('visibilitychange', warm);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', warm);
    };
  }, [canWarmAgy, visited]);

  useLayoutEffect(() => {
    const options = { ...addresses, active: lastActive };
    const previous = remembered(storage).addresses;
    for (const app of apps) {
      if (new URLSearchParams(options[app].split('?')[1]).has('project')) options[app] = previous[app];
    }
    try { sessionStorage.setItem(storage, JSON.stringify(options)); } catch { /* unavailable storage */ }
  }, [addresses, lastActive, storage]);

  const goFrom = useCallback((source: WorkspaceApp, target: string, replace?: boolean) => {
    if (current.current === source) navigate(target, replace);
    else if (appFor(target) === source) {
      setAddresses(old => old[source] === target ? old : { ...old, [source]: target });
    }
  }, []);
  const scoped = useMemo(() => ({
    codex: (target: string, replace?: boolean) => goFrom('codex', target, replace),
    dsh: (target: string, replace?: boolean) => goFrom('dsh', target, replace),
    agy: (target: string, replace?: boolean) => goFrom('agy', target, replace),
    collab: (target: string, replace?: boolean) => goFrom('collab', target, replace),
    overview: (target: string, replace?: boolean) => goFrom('overview', target, replace),
  }), [goFrom]);
  const routeValues = useMemo(() => ({
    codex: { address: requestedApp === 'codex' ? address : addresses.codex, active: active === 'codex', navigate: scoped.codex },
    dsh: { address: requestedApp === 'dsh' ? address : addresses.dsh, active: active === 'dsh', navigate: scoped.dsh },
    agy: { address: requestedApp === 'agy' ? address : addresses.agy, active: active === 'agy', navigate: scoped.agy },
    collab: { address: requestedApp === 'collab' ? address : addresses.collab, active: active === 'collab', navigate: scoped.collab },
    overview: { address: requestedApp === 'overview' ? address : addresses.overview, active: active === 'overview', navigate: scoped.overview },
  }), [requestedApp, address, addresses, active, scoped]);

  const closeSettings = () => {
    // Legacy admin URLs also use the drawer. Return to the exact app address underneath it.
    navigate(addresses[active], true);
  };

  return <CollaborationAccess.Provider value={Boolean(owner)}><div className="workspace-shell">
    <aside className="workspace-rail">
      <nav className="workspace-rail-apps" aria-label={t('workspace.apps')}>
        {apps.map(app => <Fragment key={app}>
          {app === 'collab' ? <span className="workspace-rail-divider" role="separator" aria-hidden="true" /> : null}
          <RailLink href={requestedApp === app ? address : addresses[app]}
            label={t(labels[app])} active={active === app}>
            {app === 'codex' ? <>
              <img className="brand-logo brand-logo-light" src="/codex-logo.webp" alt="" />
              <img className="brand-logo brand-logo-dark" src="/codex-logo-dark.webp" alt="" />
            </> : <span className={`workspace-app-mark workspace-app-mark-${app}`} aria-hidden="true" />}
          </RailLink>
        </Fragment>)}
      </nav>
      {active !== 'agy' ? <div className="workspace-rail-bottom">
        {active === 'codex' ? <>
          <CodexRailUsage />
          <RailLink href="/admin" label={t('workspace.settings')} active={!requestedApp && !address.startsWith('/admin/profile')}>
            <Icon name="settings" size={19} />
          </RailLink>
          <RailLink href="/admin/profile" label={t('workspace.profile')} active={!requestedApp && address.startsWith('/admin/profile')}>
            <Icon name="user" size={19} />
          </RailLink>
        </> : active === 'collab' || active === 'overview' ? <>
          <CodexRailUsage />
          {auth.admin ? <AgyRailUsage /> : null}
          <RailLink href="/admin" label={t('workspace.settings')} active={!requestedApp && !address.startsWith('/admin/profile')}>
            <Icon name="settings" size={19} />
          </RailLink>
          <RailLink href="/admin/profile" label={t('workspace.profile')} active={!requestedApp && address.startsWith('/admin/profile')}>
            <Icon name="user" size={19} />
          </RailLink>
        </> : (['settings', 'account'] as const).map(control => {
          const label = t(`dsh.rail.${control}`);
          return <button key={control} type="button" className="workspace-rail-action" aria-label={label}
            onClick={() => void dsh.current?.openControl(control)}>
            <Icon name={control === 'settings' ? 'settings' : 'user'} size={19} />
            <span className="workspace-rail-tooltip" aria-hidden="true">{label}</span>
          </button>;
        })}
      </div> : auth.admin ? <div className="workspace-rail-bottom"><AgyRailUsage /></div> : null}
    </aside>
    <div className="workspace-stage">
      {apps.map(app => visited.has(app) || active === app ? (
        <div className="workspace-layer" key={app} data-workspace-app={app} data-active={active === app}
          aria-hidden={active === app ? undefined : true} inert={active !== app}>
          <AppRouteContext.Provider value={routeValues[app]}>
            {app === 'codex' ? <ConsolePage /> : app === 'dsh' ? <DshPage ref={dsh} active={active === app} /> : app === 'collab' ? (
              <Suspense fallback={<main className="center-page"><Spinner label={t('common.loading')} /></main>}>
                <CollabHubPage key={owner} active={active === app} admin={Boolean(owner)} />
              </Suspense>
            ) : app === 'overview' ? (
              <Suspense fallback={<main className="center-page"><Spinner label={t('common.loading')} /></main>}>
                <OverviewPage key={owner} active={active === app} admin={Boolean(owner)} />
              </Suspense>
            ) : (
              <Suspense fallback={<main className="center-page"><Spinner label={t('common.loading')} /></main>}>
                <AgyPage key={auth.key?.id} active={active === app} admin={auth.admin} />
              </Suspense>
            )}
          </AppRouteContext.Provider>
        </div>
      ) : null)}
    </div>
    {!requestedApp ? <Suspense fallback={null}>
      <SettingsDrawer address={address} auth={auth} onAuth={onAuth} onClose={closeSettings} onSignOut={onSignOut} />
    </Suspense> : null}
  </div></CollaborationAccess.Provider>;
}
