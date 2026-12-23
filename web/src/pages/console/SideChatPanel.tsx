import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EffectiveSettings, ModelInfo, SessionInfo, SessionSettings } from '../../../../shared/api.js';
import { ApiFailure, del, get, patch, post } from '../../api';
import { ConfirmDialog, ErrorAlert, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { useAppActive } from '../../router';
import { Icon } from '../../icons';
import { fmtDateTime } from '../../format';
import { AsyncQuestionsProvider } from './Questions';
import { History, LiveTurnView, PendingQuestions, useHistoryWithoutLiveItems, type ViewContext } from './Transcript';
import { asyncQuestions } from './asyncQuestions';
import { useSessionStream } from './useSessionStream';
import { ContextWindowMeter } from './ContextWindowMeter';
import { EditMessageDialog } from './EditMessageDialog';
import type { MainDraft } from './mainChatDraft';
import { ModelPicker } from './ModelPicker';
import { SubagentsButton } from './SubagentsPanel';
import { AttachButton, AttachmentChip, AttachmentProgress, pasteAttachments, type Attachment } from './ComposerAttachments';
import { attachSideFiles, discardSideDraft, emptyDraft, sideComposer, updateSideComposer, useSideComposer } from './sideChatDraft';
import { forgetConversationView, saveSidePanel, sidePanelState, useConversationPosition } from './conversationViewState';
import { RetainedConversation } from './RetainedConversation';
import { LatestMessagesButton } from './LatestMessagesButton';
import { MobileComposerPill, useMobileComposer } from '../../components/MobileComposerDock';
import './sideChat.css';

export interface SideChatRequest {
  id: number;
  prompt?: string;
  quote?: string;
  sessionId?: string;
  restore?: boolean;
}

interface OpenChat {
  sessionId?: string;
  newChatId?: string;
  prompt?: string;
  quote?: string;
}

type ChildSettings = { session: SessionInfo; effective: EffectiveSettings };
// A child can be reopened in another panel while its settings request is still in flight.
const pendingSettings = new Map<string, Promise<ChildSettings>>();
// Reopening a panel must wait for a deletion submitted before the panel was hidden.
const pendingDeletes = new Map<string, Promise<unknown>>();
type Started = { requestId: string; turnId: string | null };
function withQuote(question: string, quote?: string) {
  return quote ? quote.split(/\r?\n/).map(line => `> ${line}`).join('\n') + '\n\n' + question : question;
}

function freshChatId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // randomUUID requires HTTPS. Some self-hosted consoles serve the UI over HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function mergeSessions(list: SessionInfo[], additions: SessionInfo[]) {
  return [...new Map([...list, ...additions].map(session => [session.id, session])).values()]
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function SideChatPanel({ parent, models, workspaceRoot, onClose, request, disabledReason, liveUpdates }: {
  parent: SessionInfo;
  models: ModelInfo[];
  workspaceRoot: string | null;
  onClose: () => void;
  request: SideChatRequest;
  disabledReason: string | null;
  liveUpdates: boolean;
}) {
  const panel = usePanelWidth('sideChat');
  const { t, lang } = useI18n();
  const active = useAppActive();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visited, setVisited] = useState(() => new Set<string>());
  const [history, setHistory] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [waitingParent, setWaitingParent] = useState(false);
  const [openError, setOpenError] = useState<unknown>(null);
  const [initialSendError, setInitialSendError] = useState<unknown>(null);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const session = history.find(child => child.id === selectedId);
  const historyRevision = useRef(0);
  const mounted = useRef(true);
  const tabs = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const lastAction = useRef<OpenChat>({});
  const sequence = useRef(0);
  const lastRequest = useRef<number | null>(null);
  const base = `/api/sessions/${parent.id}`;
  const panelId = `side-chat-panel-${parent.id}`;
  const headingId = `side-chat-heading-${parent.id}`;
  const conversationId = `side-chat-conversation-${parent.id}`;
  const rememberSelection = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) setVisited(prev => prev.has(id) ? prev : new Set(prev).add(id));
    saveSidePanel(parent.id, { childId: id });
  }, [parent.id]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const loadHistory = useCallback(async (onRead?: (children: SessionInfo[]) => void) => {
    const revision = ++historyRevision.current;
    const res = await get<{ sessions: SessionInfo[] }>(`${base}/side-chats`);
    if (mounted.current && revision === historyRevision.current) {
      setHistory(res.sessions);
      setHistoryError(null);
      onRead?.(res.sessions);
    }
    return res.sessions;
  }, [base]);

  useLayoutEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedId]);

  const open = useCallback(async (action: OpenChat) => {
    const version = ++sequence.current;
    lastAction.current = action;
    setOpenError(null);
    setDeleteError(null);
    setInitialSendError(null);
    setWaitingParent(false);
    setLoading(true);
    try {
      const pending = pendingDeletes.get(parent.id);
      if (pending) await pending.catch(() => undefined);
      let child: SessionInfo | undefined;
      const target = action.sessionId ?? (action.newChatId ? null : sidePanelState(parent.id).childId);
      if (target) {
        const children = await loadHistory();
        child = children.find(s => s.id === target);
        if (!child && action.sessionId) throw new ApiFailure(404, 'session_not_found');
      }
      if (!child) {
        const payload = action.newChatId ? { newChatId: action.newChatId } : {};
        let res: { session: SessionInfo } | undefined;
        for (let attempt = 0; attempt < 15; attempt++) {
          try {
            res = await post<{ session: SessionInfo }>(`${base}/side-chat`, payload);
            break;
          } catch (cause) {
            const starting = cause instanceof ApiFailure && cause.status === 409 && cause.code === 'turn_in_progress';
            if (!starting || attempt === 14 || !mounted.current || version !== sequence.current) throw cause;
            setWaitingParent(true);
            await new Promise(resolve => window.setTimeout(resolve, 2000));
            if (!mounted.current || version !== sequence.current) return;
          }
        }
        if (!res) throw new ApiFailure(409, 'turn_in_progress');
        setWaitingParent(false);
        child = res.session;
        setHistory(prev => mergeSessions(prev, [res.session]));
        await loadHistory().catch(setHistoryError);
      }
      if (action.prompt || action.quote) {
        const draft = { ...emptyDraft, text: action.prompt ?? '', quote: action.quote ?? '' };
        updateSideComposer(child.id, { draft });
        if (draft.text && !disabledReason) {
          // An inline command addresses this exact new child even if the user opens another in the meantime.
          try {
            await post(`/api/sessions/${child.id}/turns`, { text: withQuote(draft.text, draft.quote) });
            if (sideComposer(child.id).draft === draft) updateSideComposer(child.id, { draft: emptyDraft });
          } catch (error) {
            if (version === sequence.current) setInitialSendError(error);
          }
        }
      }
      if (mounted.current && version === sequence.current) rememberSelection(child.id);
    } catch (error) {
      if (version === sequence.current) setOpenError(error);
    } finally {
      if (version === sequence.current) {
        setLoading(false);
        setWaitingParent(false);
      }
    }
  }, [base, parent.id, disabledReason, loadHistory, rememberSelection]);

  useEffect(() => {
    if (lastRequest.current === request.id) return;
    lastRequest.current = request.id;
    if (!request.restore) closeButton.current?.focus({ preventScroll: true });
    const prompt = request.prompt?.trim();
    void open({ sessionId: request.sessionId, newChatId: prompt || request.quote ? freshChatId() : undefined, prompt, quote: request.quote });
  }, [request, open]);

  const updateSession = useCallback((updated: SessionInfo) => {
    // A delayed stream or settings response must never reinsert a deleted tab.
    setHistory(prev => prev.map(child => child.id === updated.id ? updated : child));
  }, []);

  const close = useCallback(() => {
    onClose();
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(`side-chat-toggle-${parent.id}`)?.focus({ preventScroll: true });
    });
  }, [onClose, parent.id]);

  const refreshTabs = useCallback(() => {
    if (loading || pendingDeletes.has(parent.id)) return;
    const version = sequence.current;
    void loadHistory(children => {
      if (version !== sequence.current || !selectedId || children.some(child => child.id === selectedId)) return;
      // The tab may have been deleted in another browser while this one was away.
      discardSideDraft(selectedId);
      forgetConversationView(selectedId);
      if (children.length) {
        rememberSelection(children[0]!.id);
        setInitialSendError(null);
        setOpenError(null);
      } else {
        rememberSelection(null);
        close();
      }
    }).catch(setHistoryError);
  }, [loading, parent.id, selectedId, loadHistory, close, rememberSelection]);

  useEffect(() => {
    if (!active) return;
    window.addEventListener('focus', refreshTabs);
    return () => window.removeEventListener('focus', refreshTabs);
  }, [active, refreshTabs]);

  function selectTab(child: SessionInfo) {
    if (loading || pendingDeletes.has(parent.id)) return;
    ++sequence.current;
    rememberSelection(child.id);
    setInitialSendError(null);
    setOpenError(null);
    setDeleteError(null);
  }

  async function deleteChat(child: SessionInfo) {
    if (loading || disabledReason || pendingDeletes.has(parent.id) || child.sideChatParentId !== parent.id) return;
    const version = ++sequence.current;
    setDeletingId(child.id);
    setDeleteError(null);
    const deletion = del(`/api/sessions/${child.id}?deleteThread=1&sideChatParentId=${encodeURIComponent(parent.id)}`);
    pendingDeletes.set(parent.id, deletion);
    try {
      await deletion;
    } catch (err) {
      // Another tab may have already deleted this exact chat.
      if (!(err instanceof ApiFailure && err.code === 'session_not_found')) {
        if (mounted.current && version === sequence.current) setDeleteError(err);
        return;
      }
    } finally {
      pendingDeletes.delete(parent.id);
      if (mounted.current) setDeletingId(null);
    }
    discardSideDraft(child.id);
    forgetConversationView(child.id);
    if (!mounted.current) return;
    ++historyRevision.current;
    setHistory(prev => prev.filter(entry => entry.id !== child.id));
    if (version !== sequence.current || selectedId !== child.id) return;
    const index = history.findIndex(entry => entry.id === child.id);
    const next = history[index + 1] ?? history[index - 1];
    if (next) {
      rememberSelection(next.id);
      setInitialSendError(null);
    } else {
      rememberSelection(null);
      close();
    }
  }

  return <aside id={panelId} className="side-chat-panel" style={{ '--side-chat-width': panel.width + 'px' } as CSSProperties} aria-labelledby={headingId}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.currentTarget.querySelector('.popover-panel') && !(event.target as Element).closest('dialog, select')) {
        event.preventDefault();
        close();
      }
    }}>
    <PanelResizer edge="left" controls={panelId} label={t('layout.resizeSideChat')} {...panel} onChange={panel.setWidth} onReset={panel.reset} />
    <header className="panel-head">
      <Icon name="message" size={17} />
      <h2 id={headingId}>{t('sideChat.title')}</h2>
      {parent.running ? <span className="side-chat-running"><span className="spinner" />{t('sideChat.parentRunning')}</span> : null}
      {session && !loading ? <SubagentsButton key={session.id} session={session} workspaceRoot={workspaceRoot} compact /> : null}
      <button type="button" className="btn ghost icon small" disabled={loading || !!deletingId || !!disabledReason} onClick={() => void open({ newChatId: freshChatId() })} aria-label={t('sideChat.new')} title={t('sideChat.new')}><Icon name="plus" size={16} /></button>
      <button ref={closeButton} type="button" className="btn ghost icon small" onClick={close} aria-label={t('sideChat.close')} title={t('sideChat.close')}><Icon name="x" /></button>
    </header>
    {history.length > 0 ? <div className="side-chat-tabs" role="tablist" aria-label={t('sideChat.history')} ref={tabs}>
      {history.map((child, index) => {
        const selected = child.id === selectedId;
        const name = child.title || t('sideChat.new');
        const deleteLabel = t('sideChat.deleteTab', { title: name });
        return <div className="side-chat-tab" role="presentation" key={child.id} data-selected={selected}>
          <button type="button" role="tab" id={`side-tab-${child.id}`} aria-selected={selected} aria-controls={conversationId}
            tabIndex={selected ? 0 : -1} disabled={loading || !!deletingId}
            title={`${name} · ${fmtDateTime(lang, child.createdAt)}`} onClick={() => selectTab(child)}
            onKeyDown={event => {
              let next: SessionInfo | undefined;
              if (event.key === 'ArrowLeft') next = history[(index + history.length - 1) % history.length];
              if (event.key === 'ArrowRight') next = history[(index + 1) % history.length];
              if (event.key === 'Home') next = history[0];
              if (event.key === 'End') next = history[history.length - 1];
              if (next) {
                event.preventDefault();
                selectTab(next);
                document.getElementById(`side-tab-${next.id}`)?.focus();
              }
            }}>
            <span>{name}</span>
          </button>
          <button type="button" className="side-chat-tab-delete" disabled={loading || !!deletingId || !!disabledReason}
            aria-label={deleteLabel} title={deleteLabel} onClick={() => void deleteChat(child)}><Icon name="x" size={13} /></button>
        </div>;
      })}
    </div> : null}
    {deleteError ? <div className="side-chat-status">
      {deleteError instanceof ApiFailure && deleteError.code === 'turn_in_progress'
        ? <div className="alert warn" role="alert">{t('sideChat.stopBeforeDelete')}</div> : <ErrorAlert error={deleteError} />}
    </div> : null}
    {historyError ? <div className="side-chat-status"><ErrorAlert error={historyError} /><button className="btn small" type="button" onClick={() => void loadHistory().catch(setHistoryError)}>{t('common.retry')}</button></div> : null}
    <div className="side-chat-conversation" id={conversationId} role="tabpanel" aria-labelledby={session ? `side-tab-${session.id}` : headingId}
      inert={!!deletingId && deletingId === selectedId}>
    {openError ? <div className="side-chat-status">
      <ErrorAlert error={openError} />
      <button className="btn small" type="button" onClick={() => void open(lastAction.current)}>{t('common.retry')}</button>
    </div> : loading ? <div className="side-chat-status"><Spinner label={t(waitingParent ? 'sideChat.waitingParent' : 'common.loading')} /></div> : null}
    {history.filter(child => visited.has(child.id)).map(child => {
      const current = !loading && !openError && child.id === selectedId;
      return <RetainedConversation key={child.id} current={current} className="retained-side-conversation">
        <SideConversation session={child} models={models} workspaceRoot={workspaceRoot} disabledReason={disabledReason} restore={request.restore}
          initialError={current ? initialSendError : null} onUpdated={updateSession} onMissing={refreshTabs} liveUpdates={current && liveUpdates} />
      </RetainedConversation>;
    })}
    </div>
  </aside>;
}

function SideConversation({ session, models, workspaceRoot, disabledReason, initialError, onUpdated, onMissing, restore, liveUpdates }: {
  session: SessionInfo;
  models: ModelInfo[];
  workspaceRoot: string | null;
  disabledReason: string | null;
  initialError: unknown;
  onUpdated: (session: SessionInfo) => void;
  onMissing: () => void;
  restore?: boolean;
  liveUpdates: boolean;
}) {
  const { t } = useI18n();
  const active = useAppActive();
  const position = useConversationPosition(session.id);
  const { scroller, pauseFollowing, resetToLatest } = position;
  const stream = useSessionStream(session.id, onUpdated, undefined, position.resumeEntryId, liveUpdates);
  const { optimistic, addSteer } = stream;
  const historyEntries = useHistoryWithoutLiveItems(stream.entries, stream.hasNewer ? null : stream.live);
  const running = stream.connected ? !!stream.live : session.running;
  const canSteer = stream.live?.kind === 'prompt' || stream.live?.kind === 'auto';
  const { draft, upload, sending, error: draftError } = useSideComposer(session.id);
  const [stopping, setStopping] = useState(false);
  const [queueExpandedPref, setQueueExpandedPref] = useState<boolean | null>(null);
  const [editingMessage, setEditingMessage] = useState<{ turnId: string; draft: MainDraft; rewound?: boolean } | null>(null);
  const [rewinding, setRewinding] = useState<string | null>(null);
  const busy = sending || stopping;
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<unknown>(initialError);
  const stopPending = useRef(false);
  const [effective, setEffective] = useState<EffectiveSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(() => pendingSettings.has(session.id));
  const settingsRevision = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  useAutoGrowTextarea(input, draft.text);
  const base = `/api/sessions/${session.id}`;

  useEffect(() => {
    if (active && !restore && window.matchMedia('(min-width: 601px) and (pointer: fine)').matches && !document.activeElement?.closest('.side-chat-tabs')) {
      input.current?.focus({ preventScroll: true });
    }
  }, []);
  useLayoutEffect(() => {
    position.sync(stream.loaded, stream.hasNewer);
  });

  const settingsKey = JSON.stringify(session.settings);
  const readSettings = useCallback(async () => {
    const revision = ++settingsRevision.current;
    const pending = pendingSettings.get(session.id);
    if (pending) {
      try { await pending; }
      catch (err) { if (revision === settingsRevision.current) setError(err); }
      if (revision !== settingsRevision.current) return;
      setSavingSettings(false);
    }
    try {
      const result = await get<ChildSettings>(base);
      if (revision === settingsRevision.current) {
        setEffective(result.effective);
        onUpdated(result.session);
      }
    } catch (err) {
      if (revision !== settingsRevision.current) return;
      if (err instanceof ApiFailure && err.code === 'session_not_found') onMissing();
      else setError(err);
    }
  }, [base, session.id, onUpdated, onMissing]);

  useEffect(() => {
    void readSettings();
    return () => { ++settingsRevision.current; };
  }, [readSettings, settingsKey, stream.connected]);

  async function changeSettings(change: Partial<SessionSettings>) {
    if (pendingSettings.has(session.id) || busy || disabledReason) return;
    const revision = ++settingsRevision.current;
    setSavingSettings(true);
    setError(null);
    const save = patch<ChildSettings>(`${base}/settings`, change);
    pendingSettings.set(session.id, save);
    try {
      const result = await save;
      if (revision === settingsRevision.current) {
        setEffective(result.effective);
        onUpdated(result.session);
      }
    } catch (err) { setError(err); }
    finally {
      pendingSettings.delete(session.id);
      setSavingSettings(false);
    }
  }

  const sendText = useCallback(async (text: string, attachments: Attachment[] = []) => {
    // A message submitted right after a selection must use the confirmed model.
    const settingsSave = pendingSettings.get(session.id);
    if (settingsSave) await settingsSave;
    const body = { text, attachments: attachments.map(file => file.path) };
    if (!running && !stream.queue.queue.length) {
      try {
        const turn = await post<Started>(`${base}/turns`, body);
        resetToLatest();
        optimistic(turn.requestId, turn.turnId, text);
        return;
      } catch (ex) {
        if (!(ex instanceof ApiFailure) || ex.code !== 'turn_in_progress') throw ex;
      }
    }
    await post(`${base}/queue`, body);
    resetToLatest();
  }, [base, session.id, running, stream.queue.queue.length, optimistic, resetToLatest]);

  const steerText = useCallback(async (text: string) => {
    const reply = await post<{ recordedAt?: number }>(`${base}/steer`, { text });
    resetToLatest();
    addSteer(text, reply.recordedAt);
  }, [base, addSteer, resetToLatest]);
  const answerAsync = running ? steerText : sendText;

  const questionIds = JSON.stringify((stream.live?.items ?? []).filter(entry => asyncQuestions(entry.item).length).map(entry => entry.item.id));
  const ctx = useMemo<ViewContext>(() => ({
    session, workspaceRoot, answerAsync: disabledReason ? undefined : answerAsync,
    actions: disabledReason ? undefined : {
      rewind: setRewinding,
      edit: (turnId, editDraft) => setEditingMessage({ turnId, draft: editDraft }),
      busy: running,
    },
    liveAsyncItemIds: new Set<string>(JSON.parse(questionIds)),
  }), [session, workspaceRoot, disabledReason, answerAsync, running, questionIds]);

  const canAttach = session.workspacePath !== null && !disabledReason;
  const canSend = !!draft.text.trim() || draft.attachments.length > 0;
  const sendDisabled = !canSend || busy || !!upload || !!disabledReason || !stream.connected;
  const steeringFiles = running && draft.attachments.length > 0;

  function chooseFiles(files: File[]) {
    if (!canAttach || busy || files.length === 0) return;
    setError(null);
    void attachSideFiles(session, files);
  }

  async function submit(mode: 'send' | 'steer' | 'queue' = 'send') {
    const current = sideComposer(session.id);
    if (sendDisabled || current.sending || current.upload || stopPending.current) return;
    updateSideComposer(session.id, { sending: true, error: null });
    setError(null);
    try {
      const text = withQuote(draft.text.trim(), draft.quote);
      if (running && canSteer && mode !== 'queue' && !draft.attachments.length) await steerText(text);
      else await sendText(text, draft.attachments);
      if (sideComposer(session.id).draft === draft) updateSideComposer(session.id, { draft: emptyDraft });
      mobileComposer.collapseAfterSend();
    } catch (error) { updateSideComposer(session.id, { error }); }
    finally { updateSideComposer(session.id, { sending: false }); }
  }

  async function stop() {
    if (sideComposer(session.id).sending || stopPending.current || disabledReason) return false;
    stopPending.current = true;
    setStopping(true);
    setError(null);
    try { await post(base + '/interrupt'); return true; }
    catch (ex) { setError(ex); return false; }
    finally { stopPending.current = false; setStopping(false); }
  }

  const sendsSteer = running && canSteer && !draft.attachments.length;
  const sendLabel = t(running && !sendsSteer ? 'composer.queue' : 'composer.send');
  const queueExpanded = queueExpandedPref ?? (stream.queue.queue.length <= 3);
  useEffect(() => {
    if (stream.queue.queue.length === 0) setQueueExpandedPref(null);
  }, [stream.queue.queue.length]);
  const sideEmpty = stream.loaded && !stream.entries.length && !running;
  const mobileComposer = useMobileComposer({
    sessionKey: `side:${session.id}`,
    loaded: stream.loaded,
    isEmpty: sideEmpty || Boolean(draft.quote),
    transcriptRef: scroller,
    textareaRef: input,
    revealSignal: draft.quote ? draft.quote.length : 0,
  });

  return <AsyncQuestionsProvider sessionId={session.id} onAnswer={ctx.answerAsync}>
    <div className={`side-chat-transcript-area${mobileComposer.collapsed ? ' mobile-composer-reading' : ''}`}>
      <div className="side-chat-history transcript" ref={scroller}
        onScroll={event => position.onScroll(event.currentTarget, stream.hasNewer, !stream.loaded)}>
        <div className="transcript-inner">
          {!stream.loaded ? <Spinner label={t('common.loading')} /> : null}
          <ErrorAlert error={stream.error} />
          {stream.hasMore ? <button type="button" className="btn small" onClick={() => { pauseFollowing(); void stream.loadOlder(); }}>{t('session.loadOlder')}</button> : null}
          <History entries={historyEntries} ctx={ctx} />
          {stream.hasNewer ? <div className="row">
            <button type="button" className="btn small" onClick={() => void stream.loadNewer()}>{t('search.newer')}</button>
          </div> : stream.live ? <LiveTurnView live={stream.live} approvals={stream.approvals} questions={stream.questions} reviews={stream.reviews} ctx={ctx} /> : <PendingQuestions questions={stream.questions} />}
          {stream.loaded && !stream.error && !running && !stream.entries.length ? <p className="side-chat-empty">{t('sideChat.empty')}</p> : null}
          {!stream.connected && stream.loaded ? <Spinner label={t('turn.reconnecting')} /> : null}
        </div>
      </div>
      {stream.loaded && (stream.hasNewer || !position.following)
        ? <LatestMessagesButton onClick={resetToLatest} />
        : null}
      {mobileComposer.collapsed ? (
        <MobileComposerPill
          dockRef={mobileComposer.dockRef}
          onOpen={() => mobileComposer.openComposer(true)}
          draftPreview={draft.text}
          attachmentCount={draft.attachments.length}
          running={running}
          canStop={running}
          stopDisabled={busy || !!disabledReason}
          onStop={() => void stop()}
        />
      ) : null}
    </div>
    <form className={`side-chat-composer composer${mobileComposer.collapsed ? ' mobile-composer-collapsed' : ''}`} onSubmit={event => { event.preventDefault(); void submit(); }}>
      {stream.queue.queue.length ? <div className={`queue-list${queueExpanded ? '' : ' is-collapsed'}`} aria-label={t('queue.title')}>
        <div className="queue-head">
          <button
            type="button"
            className="queue-toggle"
            aria-expanded={queueExpanded}
            aria-label={t(queueExpanded ? 'queue.collapse' : 'queue.expand')}
            title={t(queueExpanded ? 'queue.collapse' : 'queue.expand')}
            onClick={() => setQueueExpandedPref(!queueExpanded)}
          >
            <Icon name="layers" size={14} />
            <span>{t(stream.queue.paused ? 'queue.paused' : 'queue.title')}</span>
            <span className="queue-count">{stream.queue.queue.length}</span>
            {!queueExpanded ? <span className="queue-preview clip-text">{stream.queue.queue[0]?.text || t('queue.attachmentsOnly')}</span> : null}
            <Icon name={queueExpanded ? 'chevronDown' : 'chevronUp'} size={14} />
          </button>
          {stream.queue.paused && !running ? <button type="button" className="btn small" onClick={() => void post(`${base}/queue/resume`).catch(setError)}>{t('queue.resume')}</button> : null}
        </div>
        {queueExpanded ? <div className="queue-items">
          {stream.queue.queue.map((item, index) => <div className="queue-item" key={item.id}>
            <span className="queue-index">{index + 1}</span>
            <span className="clip-text" title={item.text || t('queue.attachmentsOnly')}>{item.text || t('queue.attachmentsOnly')}</span>
            <button type="button" className="btn ghost icon small" aria-label={t('queue.remove')} onClick={() => void del(`${base}/queue/${item.id}`).catch(setError)}><Icon name="x" size={14} /></button>
          </div>)}
        </div> : null}
      </div> : null}
      <ErrorAlert error={error ?? draftError} />
      {disabledReason ? <div className="alert warn">{disabledReason}</div> : null}
      <div className={`composer-card${dragging ? ' dragging' : ''}`}
        onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            if (canAttach && !busy) setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          setDragging(false);
          chooseFiles(Array.from(event.dataTransfer.files));
        }}>
        {draft.attachments.length > 0 ? <div className="chips">
          {draft.attachments.map(file => <AttachmentChip key={file.path} file={file} sessionId={session.id} disabled={busy} onRemove={() => {
            const latest = sideComposer(session.id).draft;
            updateSideComposer(session.id, { draft: { ...latest, attachments: latest.attachments.filter(f => f.path !== file.path) } });
          }} />)}
        </div> : null}
        {steeringFiles ? <p className="side-chat-attachment-hint">{t('sideChat.queueAttachments')}</p> : null}
        {upload ? <AttachmentProgress upload={upload} /> : null}
        {draft.quote ? <div className="side-chat-quote"><blockquote aria-label={t('sideChat.quote')}>{draft.quote}</blockquote>
          <button type="button" disabled={busy} className="btn ghost icon small" onClick={() => updateSideComposer(session.id, { draft: { ...sideComposer(session.id).draft, quote: '' } })} aria-label={t('sideChat.clearQuote')}><Icon name="x" size={14} /></button>
        </div> : null}
        <textarea ref={input} value={draft.text} readOnly={busy} onChange={event => updateSideComposer(session.id, { draft: { ...sideComposer(session.id).draft, text: event.target.value } })}
          onPaste={event => { if (canAttach) pasteAttachments(event, chooseFiles); }}
          rows={2} enterKeyHint="send" placeholder={t(canSteer ? 'composer.steerPlaceholder' : 'sideChat.placeholder')} aria-label={t('sideChat.placeholder')}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key === 'Enter' && !event.altKey && (!event.shiftKey || event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              if (!event.repeat) void submit(running && event.shiftKey ? 'steer' : 'send');
            }
          }} />
        <div className="side-chat-actions">
          <AttachButton available={canAttach} disabled={busy} onFiles={chooseFiles} />
          <ContextWindowMeter usage={stream.contextWindow} />
          <fieldset className="side-chat-picker" disabled={busy || savingSettings || !!disabledReason}>
            <ModelPicker models={models} settings={session.settings} effective={effective} running={running} onChange={changeSettings} />
          </fieldset>
          {canSteer && running ? <button type="button" className="btn ghost small" disabled={sendDisabled} onClick={() => void submit('queue')}
            aria-label={t('composer.queue')} title={t('composer.queueHint')}>
            <Icon name="layers" size={14} /><span className="phone-compact-label">{t('composer.queue')}</span>
          </button> : null}
          {running ? <button className="stop-btn" type="button" disabled={busy || !!disabledReason} onClick={() => void stop()} aria-label={t('sideChat.stop')} title={t('sideChat.stop')}><Icon name="stop" size={16} /></button> : null}
          {!running || !sendDisabled ? <button type="submit" className={`send-btn${running && !sendsSteer ? ' queue' : ''}`} disabled={sendDisabled} aria-label={sendLabel} title={`${sendLabel} · ${t('composer.hint')}`}>
            <Icon name="arrowUp" size={17} />
          </button> : null}
        </div>
      </div>
    </form>
    {editingMessage ? <EditMessageDialog draft={editingMessage.draft} sessionId={session.id} rewound={editingMessage.rewound}
      onClose={recovered => {
        if (editingMessage.rewound) {
          const existing = sideComposer(session.id).draft;
          if (!existing.text && !existing.attachments.length) {
            updateSideComposer(session.id, { draft: { ...existing, text: recovered.text, attachments: recovered.attachments } });
          }
        }
        setEditingMessage(null);
      }}
      onSubmit={async edited => {
        updateSideComposer(session.id, { sending: true, error: null });
        try {
          const settingsSave = pendingSettings.get(session.id);
          if (settingsSave) await settingsSave;
          if (!editingMessage.rewound) {
            await post(`${base}/undo`, { turnId: editingMessage.turnId });
            setEditingMessage(prev => prev ? { ...prev, rewound: true } : prev);
            void stream.reload();
          }
          const result = await post<Started>(`${base}/turns`, {
            text: edited.text,
            attachments: edited.attachments.map(a => a.path),
            mentions: edited.mentions.map(m => m.path),
            skills: edited.skills.map(s => s.name),
            imageUrls: edited.imageUrls,
          });
          resetToLatest();
          optimistic(result.requestId, result.turnId, edited.text);
          setEditingMessage(null);
        } finally {
          updateSideComposer(session.id, { sending: false });
        }
      }} /> : null}
    {rewinding !== null ? <ConfirmDialog
      title={t('rewind.title')}
      message={rewinding ? t('rewind.body') : t('rewind.bodyLast')}
      confirmLabel={t('turn.rewind')}
      danger
      onClose={() => setRewinding(null)}
      onConfirm={async () => {
        await post(`${base}/undo`, { turnId: rewinding || null });
        void stream.reload();
      }} /> : null}
  </AsyncQuestionsProvider>;
}
