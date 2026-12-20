import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ConsoleProject, ModelInfo, SessionInfo } from '../../../../shared/api.js';
import { get } from '../../api';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { ErrorAlert, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { AppRouteContext, navigate as globalNavigate } from '../../router';
import type { AgySnapshot } from '../agy/api';
import { AgySessionView } from '../agy/AgySessionView';
import { SessionView } from '../console/SessionView';
import {
  sendMessageToEndpoint,
  stopEndpoint,
  type CollabWorkerEngine,
  type LiveEndpointState,
} from './collabHubApi';

const codexSessionCache = new Map<string, SessionInfo>();
const noopImport = () => undefined;

function CollabCodexHost({
  sessionId,
  active,
  project,
  workspaceRoot,
  models,
  sidebarExpanded,
  onToggleSidebar,
  onSessionReplaced,
  onSessionDeleted,
  onStatusHint,
}: {
  sessionId: string;
  active: boolean;
  project?: ConsoleProject;
  workspaceRoot: string | null;
  models: ModelInfo[];
  sidebarExpanded: boolean;
  onToggleSidebar: () => void;
  onSessionReplaced?: (next: SessionInfo) => void;
  onSessionDeleted?: () => void;
  onStatusHint?: (running: boolean, title: string) => void;
}) {
  const { t } = useI18n();
  const parentRoute = useContext(AppRouteContext);
  const [session, setSession] = useState<SessionInfo | null>(() => codexSessionCache.get(sessionId) ?? null);
  const [error, setError] = useState<unknown>(null);
  const [searchTarget, setSearchTarget] = useState<{ entryId: number; query: string; revision: number; outline?: boolean } | undefined>(undefined);
  const jumpRev = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const cached = codexSessionCache.get(sessionId) ?? null;
    setSession(cached);
    setError(null);
    setSearchTarget(undefined);
    void get<{ session: SessionInfo }>(`/api/sessions/${encodeURIComponent(sessionId)}`)
      .then((res) => {
        if (cancelled) return;
        codexSessionCache.set(sessionId, res.session);
        setSession(res.session);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      });
    return () => { cancelled = true; };
  }, [sessionId]);

  const isolatedRoute = useMemo(() => ({
    address: `/s/${sessionId}`,
    active: active && (parentRoute?.active ?? true),
    navigate: (target: string, replace?: boolean) => {
      // Keep internal Codex self-navigation inside the Collab Hub instead of jumping to the Codex tab
      if (target === `/s/${sessionId}` || target.startsWith(`/s/${sessionId}?`)) {
        setSearchTarget(undefined);
        return;
      }
      (parentRoute?.navigate ?? globalNavigate)(target, replace);
    },
  }), [sessionId, active, parentRoute]);

  const handleSessionUpdated = useCallback((next: SessionInfo) => {
    codexSessionCache.set(next.id, next);
    setSession(next);
    onStatusHint?.(next.running, next.title);
  }, [onStatusHint]);

  const handleSessionCreated = useCallback((created: SessionInfo) => {
    codexSessionCache.set(created.id, created);
    onSessionReplaced?.(created);
  }, [onSessionReplaced]);

  const handleOutlineJump = useCallback((entryId: number) => {
    setSearchTarget({ entryId, query: '', revision: ++jumpRev.current, outline: true });
  }, []);

  const handleDeleted = useCallback(() => {
    codexSessionCache.delete(sessionId);
    onSessionDeleted?.();
  }, [sessionId, onSessionDeleted]);

  if (!session) {
    return (
      <div className="hub-native-placeholder">
        {error ? <ErrorAlert error={error} /> : <Spinner label={t('common.loading')} />}
      </div>
    );
  }

  return (
    <AppRouteContext.Provider value={isolatedRoute}>
      <SessionView
        key={session.id}
        session={session}
        project={project}
        searchTarget={searchTarget}
        sideChatTarget={null}
        liveUpdates={active}
        onOutlineJump={handleOutlineJump}
        workspaceRoot={workspaceRoot}
        models={models}
        onSessionUpdated={handleSessionUpdated}
        onSessionCreated={handleSessionCreated}
        onDeleted={handleDeleted}
        onToggleSidebar={onToggleSidebar}
        sidebarExpanded={sidebarExpanded}
        onImport={noopImport}
      />
    </AppRouteContext.Provider>
  );
}

function CollabOrcaHost({
  workerId,
  title,
  cwd,
  workspaceRoot,
  live,
  onToggleSidebar,
  onRefresh,
}: {
  workerId: string;
  title: string;
  cwd: string;
  workspaceRoot: string;
  live: LiveEndpointState | null;
  onToggleSidebar: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [live?.messages.length, live?.messages[0]?.text.length, workerId]);

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    setErr(null);
    try {
      setInput('');
      await sendMessageToEndpoint('orca', workerId, text);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setInput(text);
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="main hub-orca-stage">
      <header className="session-head">
        <button
          type="button"
          className="btn ghost icon small"
          title={t('sessions.showSidebar')}
          aria-label={t('sessions.showSidebar')}
          onClick={onToggleSidebar}
        >
          <Icon name="panelLeft" />
        </button>
        <div className="titles">
          <h2 title={live?.title || title}>{live?.title || title}</h2>
          <div className="folder">
            <Icon name="terminal" size={14} />
            <span className="session-workdir" title={cwd}>{live?.snippet || cwd}</span>
          </div>
        </div>
        <div className="session-header-actions">
          <button type="button" className="btn small" onClick={onRefresh}>
            <Icon name="sync" size={14} />
            <span className="hide-mobile">{t('overview.refresh')}</span>
          </button>
        </div>
      </header>

      <div className="transcript-area">
        <div className="transcript" ref={scrollRef}>
          <div className="transcript-inner">
            {!live ? (
              <Spinner label={t('common.loading')} />
            ) : live.messages.length === 0 ? (
              <p className="empty">{t('coord.detail.waitingOutput')}</p>
            ) : (
              live.messages.map((m) => (
                <div key={m.id} className="msg-agent">
                  <ConversationMarkdown text={m.text} workspace={{ root: workspaceRoot, base: cwd }} />
                </div>
              ))
            )}
            {live?.running ? <Spinner label={t('sessions.running')} /> : null}
          </div>
        </div>
      </div>

      <div className="composer">
        <div className="composer-inner">
          {err ? <div className="alert bad">{err}</div> : null}
          <div className="composer-box">
            <textarea
              rows={2}
              value={input}
              placeholder={t('collab.orca.mailPlaceholder')}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            <div className="composer-bar">
              <div className="composer-tools">
                <span className="muted" style={{ fontSize: 12 }}>{`${t('overview.harness.orca')} · ${workerId}`}</span>
              </div>
              <div className="composer-actions">
                {live?.running ? (
                  <button
                    type="button"
                    className="stop-btn"
                    title={t('collab.stop')}
                    onClick={() => void stopEndpoint('orca', workerId).then(onRefresh)}
                  >
                    <Icon name="stop" size={14} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="send-btn"
                  disabled={!input.trim() || sending}
                  onClick={() => void handleSend()}
                >
                  <Icon name="send" size={15} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function CollabNativeStage({
  engine,
  sessionId,
  title,
  cwd,
  active,
  project,
  workspaceRoot,
  models,
  agyImagesAllowed,
  sidebarExpanded,
  live,
  onToggleSidebar,
  onAgyChange,
  onAgyReplaced,
  onAgyForked,
  onCodexReplaced,
  onSessionDeleted,
  onGatewayError,
  onRefresh,
  onCodexStatusHint,
}: {
  engine: CollabWorkerEngine;
  sessionId: string;
  title: string;
  cwd: string;
  active: boolean;
  project?: ConsoleProject;
  workspaceRoot: string;
  models: ModelInfo[];
  agyImagesAllowed: boolean;
  sidebarExpanded: boolean;
  live: LiveEndpointState | null;
  onToggleSidebar: () => void;
  onAgyChange: (snap: AgySnapshot) => void;
  onAgyReplaced?: (oldId: string, next: AgySnapshot) => void;
  onAgyForked?: (next: AgySnapshot) => void;
  onCodexReplaced?: (next: SessionInfo) => void;
  onSessionDeleted?: () => void;
  onGatewayError: (cause: unknown) => void;
  onRefresh: () => void;
  onCodexStatusHint?: (running: boolean, title: string) => void;
}) {
  const handleAgyDeleted = useCallback(() => {
    onSessionDeleted?.();
  }, [onSessionDeleted]);

  if (engine === 'agy') {
    return (
      <div className="hub-native-host">
        <AgySessionView
          key={sessionId}
          id={sessionId}
          root={workspaceRoot || null}
          project={project}
          imagesAllowed={agyImagesAllowed}
          isCurrent={true}
          subscribed={active}
          onChange={onAgyChange}
          onForked={onAgyForked}
          onReplaced={onAgyReplaced}
          onDeleted={handleAgyDeleted}
          onGatewayError={onGatewayError}
          toggleSidebar={onToggleSidebar}
        />
      </div>
    );
  }

  if (engine === 'codex') {
    return (
      <div className="hub-native-host">
        <CollabCodexHost
          sessionId={sessionId}
          active={active}
          project={project}
          workspaceRoot={workspaceRoot || null}
          models={models}
          sidebarExpanded={sidebarExpanded}
          onToggleSidebar={onToggleSidebar}
          onSessionReplaced={onCodexReplaced}
          onSessionDeleted={onSessionDeleted}
          onStatusHint={onCodexStatusHint}
        />
      </div>
    );
  }

  return (
    <div className="hub-native-host">
      <CollabOrcaHost
        workerId={sessionId}
        title={title}
        cwd={cwd}
        workspaceRoot={workspaceRoot}
        live={live}
        onToggleSidebar={onToggleSidebar}
        onRefresh={onRefresh}
      />
    </div>
  );
}
