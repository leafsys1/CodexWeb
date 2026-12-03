import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { ConsoleProject, DshIntegrationStatus } from '../../../shared/api.js';
import { get } from '../api';
import { ErrorAlert, Spinner } from '../components/ui';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { useNavigate, useLocation } from '../router';
import { openDshControl, type DshControl } from './dshControls';

function dshSessionId(path: string) {
  return /^\/dsh\/s\/([\w-]{1,200})$/.exec(path)?.[1] ?? null;
}

export type DshPageHandle = { openControl: (control: DshControl) => Promise<void> };

export function DshPage({ active, ref }: { active: boolean; ref?: Ref<DshPageHandle> }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [path, query] = location.split('?');
  const session = dshSessionId(path ?? '');
  const projectId = new URLSearchParams(query).get('project');
  const [status, setStatus] = useState<DshIntegrationStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [bridge, setBridge] = useState(false);
  const [bridgeDelayed, setBridgeDelayed] = useState(false);
  const [openingProject, setOpeningProject] = useState(false);
  const [notice, setNotice] = useState<'missingSession' | 'projectError' | 'controlsUnavailable' | null>(null);
  const [project, setProject] = useState<{ id: string; name: string; cwd: string } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const controlRequest = useRef<AbortController | null>(null);
  const pending = useRef<string | null>(null);
  const selected = useRef<string | null>(null);
  const last = useRef({ active, session, projectId });
  last.current = { active, session, projectId };

  useImperativeHandle(ref, () => ({
    async openControl(control) {
      if (!active || controlRequest.current) return;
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
    },
  }), [active, notice]);
  useEffect(() => () => {
    controlRequest.current?.abort();
    controlRequest.current = null;
  }, [active]);

  const send = useCallback((action: string, value?: string) => {
    frame.current?.contentWindow?.postMessage({ source: 'codexweb', action, value }, window.location.origin);
  }, []);
  const refresh = useCallback(async () => {
    try { setStatus(await get<DshIntegrationStatus>('/api/integrations/dsh/status')); setError(null); }
    catch (value) { setError(value); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!active || status?.state === 'ready') return;
    const interval = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(interval);
  }, [active, refresh, status?.state]);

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
        // The following native selection replaces the project link.
        last.current.projectId = null;
        if (current.active) navigate('/dsh', true);
      } else if (kind === 'selection' && (value === null || (typeof value === 'string' && /^[\w-]{1,200}$/.test(value)))) {
        selected.current = value;
        if (!current.active || current.projectId || (pending.current && value !== pending.current)) return;
        const explicit = pending.current !== null;
        pending.current = null;
        if (value !== current.session) navigate(value ? '/dsh/s/' + value : '/dsh', explicit || current.session === null);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [navigate, send]);

  useEffect(() => {
    if (!active || !bridge || !session || session === selected.current || session === pending.current) return;
    pending.current = session;
    send('open', session);
  }, [active, bridge, send, session]);

  useEffect(() => {
    if (!active || !projectId) return;
    let live = true;
    setNotice(null);
    void get<{ projects: ConsoleProject[]; workspaceRoot: string }>('/api/projects').then(({ projects, workspaceRoot }) => {
      const target = projects.find(item => item.id === projectId);
      if (live && target) setProject({ id: target.id, name: target.name, cwd: workspaceRoot + '/' + target.path });
      else if (live) setNotice('projectError');
    }).catch(() => { if (live) setNotice('projectError'); });
    return () => { live = false; };
  }, [active, projectId]);

  const frameUrl = status?.state === 'ready' && !error ? status.frameUrl : null;
  useEffect(() => {
    if (!frameUrl || bridge) return;
    const timer = window.setTimeout(() => setBridgeDelayed(true), 12000);
    return () => window.clearTimeout(timer);
  }, [bridge, frameUrl]);
  const bridgeUnavailable = bridgeDelayed && !bridge && (session || projectId);
  return <main className="dsh-page">
    {(notice || (frameUrl && (bridgeUnavailable || (projectId && project?.id === projectId)))) ? <div className="dsh-launch">
      {notice ? <span role="status">{t(`dsh.${notice}`)}</span> : null}
      {bridgeUnavailable ? <span role="status">{t('dsh.bridgeUnavailable')}</span> : null}
      {projectId && project?.id === projectId ? <button type="button" className="btn primary small"
        disabled={!bridge || openingProject} onClick={() => {
          setNotice(null);
          pending.current = null;
          setOpeningProject(true);
          send('project', project.cwd);
        }}><Icon name="plus" size={15} />{t('projects.newSessionIn', { name: project.name })}</button> : null}
      <button type="button" className="btn ghost icon small" aria-label={t('common.close')} onClick={() => {
        setNotice(null);
        if (projectId || bridgeUnavailable) navigate(selected.current ? '/dsh/s/' + selected.current : '/dsh', true);
      }}><Icon name="x" size={15} /></button>
    </div> : null}
    <div className={frameUrl ? 'dsh-content' : 'dsh-content center-page'}>
      {frameUrl ? <iframe className="dsh-frame" data-codexweb-dsh-frame ref={frame} src={frameUrl} title={t('nav.dsh')}
        allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" onLoad={() => send('hello')} /> :
        <div className="card dsh-state" role="status">
          {!status && !error ? <Spinner label={t('dsh.connecting')} /> : <>
            <h1>{t('nav.dsh')}</h1>
            <ErrorAlert error={error} />
            {!error && status ? <><h2>{t(`dsh.${status.state}`)}</h2><p className="muted">{t(`dsh.${status.state}.help`)}</p></> : null}
            <button type="button" className="btn" onClick={() => void refresh()}>{t('common.retry')}</button>
          </>}
        </div>}
    </div>
  </main>;
}
