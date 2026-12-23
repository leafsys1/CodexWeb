import { EditMessageDialog } from './EditMessageDialog';
import { addMainAttachment, mainComposer, setMainDraftField, updateMainComposer, useMainDraftField, type MainDraft } from './mainChatDraft';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CommandResult, ConsoleProject, ConversationOutlineItem, EffectiveSettings, FileEntry, ModelInfo, SavedPrompt, SessionInfo, SessionSettings, ThreadGoal, TurnKind } from '../../../../shared/api.js';
import { ApiFailure, del, get, patch, post, qs } from '../../api';
import { useAppActive, useNavigate, useLocation } from '../../router';
import { useCodexStatus } from '../../codexStatus';
import { Menu, type MenuItem } from '../../components/Menu';
import { ConfirmDialog, ErrorAlert, Spinner } from '../../components/ui';
import { textMatches } from '../../components/HighlightedText';
import { keyCapped, useSignedInKey } from '../../auth';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { Composer, type Attachment, type PromptExtras, type ToolDialog } from './Composer';
import { DeleteSessionDialog, RenameDialog } from './dialogs';
import { FilesPanel } from './FilesPanel';
import { downloadText, transcriptMarkdown } from './exportMarkdown';
import { CommandResultDialog, DiffDialog, FeedbackDialog, FolderDialog, GoalDialog, ReviewDialog, SettingsDialog, StatusDialog, TerminalsDialog, type ClientCommand } from './SessionTools';
import { History, LiveTurnView, PendingQuestions, useHistoryWithoutLiveItems, type ViewContext } from './Transcript';
import { useSessionStream } from './useSessionStream';
import { GoalBar } from './GoalBar';
import { ConversationOutline, type OutlineRailItem } from './ConversationOutline';
import { AsyncQuestionsProvider } from './Questions';
import { asyncQuestions } from './asyncQuestions';
import { AskInSideChat } from './AskInSideChat';
import { SideChatPanel, type SideChatRequest } from './SideChatPanel';
import { saveSidePanel, sidePanelState, useConversationPosition } from './conversationViewState';
import { SubagentsButton } from './SubagentsPanel';
import { LatestMessagesButton } from './LatestMessagesButton';
import { MobileComposerPill, useMobileComposer } from '../../components/MobileComposerDock';
import { useCollaborationAccess } from '../collab/access';
import { LaunchCollabDialog } from '../../components/LaunchCollabDialog';
import {
  KnowledgeLibraryDialog,
  ReadingNavigatorButton,
  ReadingProgressBar,
  ReadingStudioButton,
  useImmersiveReadingScroll,
  useTranscriptHighlights,
  type ReadingTurnItem,
} from '../../components/ReadingSuite';

type Started = { requestId: string; turnId: string | null };

export function SessionView({
  session,
  project,
  searchTarget,
  sideChatTarget,
  liveUpdates,
  onOutlineJump,
  workspaceRoot,
  models,
  onSessionUpdated,
  onSessionCreated,
  onDeleted,
  onToggleSidebar,
  sidebarExpanded,
  onImport,
}: {
  session: SessionInfo;
  project?: ConsoleProject;
  searchTarget?: { entryId: number; query: string; revision?: number; outline?: boolean };
  sideChatTarget: string | null;
  liveUpdates: boolean;
  onOutlineJump: (entryId: number) => void;
  workspaceRoot: string | null;
  models: ModelInfo[];
  onSessionUpdated: (s: SessionInfo) => void;
  onSessionCreated: (s: SessionInfo) => void;
  onDeleted: () => void;
  onToggleSidebar: () => void;
  sidebarExpanded: boolean;
  onImport: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const appActive = useAppActive();
  const sessionAddress = useLocation();
  const { status } = useCodexStatus();
  const position = useConversationPosition(session.id, Boolean(searchTarget));
  const { scroller, pauseFollowing, resetToLatest } = position;
  const stream = useSessionStream(session.id, onSessionUpdated, searchTarget?.entryId, position.resumeEntryId, liveUpdates);
  const attachments=useMainDraftField(session.id,'attachments');
  const mentions=useMainDraftField(session.id,'mentions');
  const setAttachments = (next: Attachment[] | ((prev: Attachment[])=>Attachment[])) => setMainDraftField(session.id,'attachments',next);
  const setMentions = (next: Array<{path:string;name:string}> | ((prev:Array<{path:string;name:string}>)=>Array<{path:string;name:string}>)) => setMainDraftField(session.id,'mentions',next);
  const [launchCollabOpen, setLaunchCollabOpen] = useState(false);
  const [sideRequest, setSideRequest] = useState<SideChatRequest | null>(() =>
    !session.sideChatParentId && sidePanelState(session.id).open ? { id: 0, restore: true } : null);
  const sideRequestId = useRef(0);
  const openSideChat = useCallback((prompt?: string, quote?: string) => {
    saveSidePanel(session.id, { open: true });
    setSideRequest({ id: ++sideRequestId.current, prompt, quote });
  }, [session.id]);
  const closeSideChat = useCallback(() => {
    saveSidePanel(session.id, { open: false });
    setSideRequest(null);
  }, [session.id]);
  useEffect(() => {
    if (!appActive || !sideChatTarget || session.sideChatParentId) return;
    saveSidePanel(session.id, { open: true });
    setSideRequest({ id: ++sideRequestId.current, sessionId: sideChatTarget });
    const params = new URLSearchParams(sessionAddress.split('?', 2)[1]);
    params.delete('side');
    const query = params.toString();
    navigate(`/s/${session.id}${query ? '?' + query : ''}`, true);
  }, [appActive, navigate, session.id, session.sideChatParentId, sideChatTarget, sessionAddress]);
  const [filesOpen, setFilesOpen] = useState(() => {
    if (window.matchMedia('(max-width: 600px)').matches) return false;
    try {
      const saved = localStorage.getItem('codexweb.panel.files.open');
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch { /* Use the responsive default when storage is unavailable. */ }
    return window.innerWidth > 1100 && session.workspacePath !== null;
  });
  const setFilesVisible = useCallback((open: boolean) => {
    setFilesOpen(open);
    if (window.matchMedia('(max-width: 600px)').matches) return;
    try { localStorage.setItem('codexweb.panel.files.open', String(open)); } catch { /* The current view still works. */ }
  }, []);
  const [turnOutline, setTurnOutline] = useState<ReadonlyMap<string, Pick<ConversationOutlineItem, 'ended' | 'entryId'>>>(() => new Map());
  const [dialog, setDialog] = useState<ToolDialog | 'rename' | 'delete' | 'deleteGoal' | 'terminals' | 'feedback' | 'folder' | null>(null);
  const [effective, setEffective] = useState<EffectiveSettings | null>(null);
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [rewinding, setRewinding] = useState<string | null>(null);
  const [editingMessage,setEditingMessage]=useState<{turnId:string;draft:MainDraft;rewound?:boolean}|null>(null);
  const [commandResult, setCommandResult] = useState<CommandResult | null>(null);
  const [goalBusy, setGoalBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const locatedSearch = useRef('');
  const locatedSearchNode = useRef<HTMLElement | null>(null);
  const [liveJumpTarget, setLiveJumpTarget] = useState<string | null>(null);
  const locatedLiveNode = useRef<HTMLElement | null>(null);
  const { optimistic, reload, addSteer, goal, refreshGoal, supportsGoalUpdate } = stream;

  useEffect(() => {
    setNotice(null);
    setActionError(null);
  }, [session.id]);

  const settingsKey = JSON.stringify(session.settings);
  useEffect(() => {
    get<{ effective: EffectiveSettings }>(`/api/sessions/${session.id}`)
      .then((r) => setEffective(r.effective))
      .catch(() => undefined);
  }, [session.id, settingsKey]);
  useEffect(() => {
    get<{ prompts: SavedPrompt[] }>('/api/codex/prompts')
      .then((r) => setPrompts(r.prompts))
      .catch(() => setPrompts([]));
  }, []);

  useEffect(() => {
    // A reconnect can miss a goal change made while this page was offline.
    if (session.threadId) void refreshGoal().catch(() => undefined);
  }, [session.threadId, stream.connected, refreshGoal]);

  useLayoutEffect(() => {
    position.sync(stream.loaded, stream.hasNewer, Boolean(searchTarget));
  });

  useLayoutEffect(() => {
    if (!searchTarget) { locatedSearch.current = ''; locatedSearchNode.current = null; return; }
    if (!appActive) return;
    const root = scroller.current;
    const target = root?.querySelector<HTMLElement>(`[data-entry-id="${searchTarget.entryId}"]`);
    if (!root || !target || !stream.loaded) return;
    pauseFollowing();
    const ranges: Range[] = [];
    const needle = searchTarget.query;
    if (needle) {
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode()) && ranges.length < 400) {
        if (node.parentElement?.closest('button')) continue;
        for (const match of textMatches(node.textContent ?? '', needle, 400 - ranges.length)) {
          const range = document.createRange();
          range.setStart(node, match.start);
          range.setEnd(node, match.end);
          ranges.push(range);
        }
      }
    }
    if (typeof Highlight !== 'undefined' && CSS.highlights) CSS.highlights.set('session-search', new Highlight(...ranges));
    const key = `${searchTarget.entryId}:${searchTarget.query}:${searchTarget.revision ?? 0}`;
    if (locatedSearch.current !== key || locatedSearchNode.current !== target) {
      const rect = ranges[0]?.getBoundingClientRect() ?? target.getBoundingClientRect();
      root.scrollTop += rect.top - root.getBoundingClientRect().top - root.clientHeight / 2;
      target.focus({ preventScroll: true });
      locatedSearch.current = key;
      locatedSearchNode.current = target;
    }
    return () => { if (CSS.highlights) CSS.highlights.delete('session-search'); };
  }, [appActive, pauseFollowing, searchTarget, stream.entries, stream.loaded]);

  useLayoutEffect(() => {
    if (searchTarget || !liveJumpTarget || !stream.loaded) return;
    const root = scroller.current;
    const target = root?.querySelector<HTMLElement>('[data-live-turn]');
    if (!root || !target || target.dataset.liveTurn !== liveJumpTarget || locatedLiveNode.current === target) return;
    pauseFollowing();
    root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top - 16;
    target.focus({ preventScroll: true });
    locatedLiveNode.current = target;
  }, [pauseFollowing, searchTarget, liveJumpTarget, stream.loaded, stream.entries, stream.live]);

  const running = stream.live !== null || session.running;
  // A capped key may look at other keys' sessions but only work in its own.
  const key = useSignedInKey();
  const viewOnly = keyCapped(key) && session.apiKey?.id !== key?.id;
  const canOpenSideChat = !viewOnly && !session.sideChatParentId && stream.live?.kind !== 'review';
  useEffect(() => {
    if (!appActive || !canOpenSideChat) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'KeyS' || !event.altKey || !(event.ctrlKey || event.metaKey) || event.shiftKey ||
          event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!event.repeat) openSideChat();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [appActive, canOpenSideChat, openSideChat]);
  const disabledReason = viewOnly
    ? t('composer.viewOnly')
    : !status
      ? null
      : status.state !== 'ready'
        ? t('error.codex_unavailable')
        : !status.signedIn
          ? t('composer.disabledNotSignedIn')
          : null;

  const act = useCallback(async (fn: () => Promise<void>) => {
    setActionError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err);
    }
  }, []);

  const started = useCallback(
    (r: Started, label: string, kind: TurnKind) => {
      resetToLatest();
      if (searchTarget) navigate(`/s/${session.id}`);
      optimistic(r.requestId, r.turnId, label, kind);
    },
    [optimistic, searchTarget, session.id, navigate, resetToLatest],
  );

  const fork = useCallback(
    (turnId: string | null) =>
      void act(async () => {
        const res = await post<{ session: SessionInfo }>(`/api/sessions/${session.id}/fork`, { turnId });
        onSessionCreated(res.session);
      }),
    [act, session.id, onSessionCreated],
  );

  const historyEntries = useHistoryWithoutLiveItems(stream.entries, stream.hasNewer ? null : stream.live, searchTarget?.entryId);
  const liveAsyncIdsKey = JSON.stringify(stream.hasNewer ? [] : (stream.live?.items ?? []).filter(l => asyncQuestions(l.item).length).map(l => l.item.id));
  const liveAsyncItemIds = useMemo(() => new Set<string>(JSON.parse(liveAsyncIdsKey)), [liveAsyncIdsKey]);
  const ctx: ViewContext = useMemo(
    () => ({ session, workspaceRoot, actions: { fork: (turnId: string) => fork(turnId), rewind: setRewinding, edit: viewOnly?undefined:(turnId,draft)=>setEditingMessage({turnId,draft}), busy: running },
      liveAsyncItemIds, turnOutline,
      answerAsync: disabledReason ? undefined : async (text: string) => {
        if (running) {
          const result = await post<{recordedAt?: number}>(`/api/sessions/${session.id}/steer`, { text });
          resetToLatest();
          addSteer(text, result.recordedAt);
        } else {
          // A question reply must not consume unsent composer attachments or text.
          const res = await post<Started>(`/api/sessions/${session.id}/turns`, { text });
          started(res, text, 'prompt');
        }
      },
    }),
    [session, workspaceRoot, fork, running, viewOnly, disabledReason, addSteer, started, liveAsyncItemIds, turnOutline],
  );

  const send = async (text: string, extras: PromptExtras) => {
    const res = await post<Started>(`/api/sessions/${session.id}/turns`, { text, attachments: attachments.map((a) => a.path), ...extras });
    started(res, text, 'prompt');
  };

  const queuePrompt = async (text: string, extras: PromptExtras) => {
    await post(`/api/sessions/${session.id}/queue`, { text, attachments: attachments.map((a) => a.path), ...extras });
  };

  const lastAnswer = () => {
    const live = stream.live?.items.filter((l) => l.item.type === 'agentMessage' && l.done).pop()?.item as { text?: string } | undefined;
    if (live?.text) return live.text;
    const e = [...stream.entries].reverse().find((x) => x.kind === 'agentMessage');
    return (e?.data?.item?.text as string | undefined) ?? '';
  };

  /** Commands handled here, without a server round trip. */
  const clientCommand = (cmd: ClientCommand) => {
    setNotice(null);
    switch (cmd) {
      case '/copy': {
        const text = lastAnswer();
        if (!text) return setNotice(t('copy.nothing'));
        void navigator.clipboard?.writeText(text).then(() => setNotice(t('copy.done')));
        return;
      }
      case '/export':
        downloadText(`${(session.title || 'codex-session').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60)}.md`, transcriptMarkdown(session, stream.entries, { you: t('turn.you'), codex: t('turn.codex') }));
        return;
      case '/feedback':
        return setDialog('feedback');
      case '/ps':
        return setDialog('terminals');
      case '/cd':
        return setDialog('folder');
      case '/rename':
        return setDialog('rename');
      case '/delete':
        return setDialog('delete');
      case '/permissions':
        return setDialog('settings');
      case '/resume':
        return onImport();
      case '/usage':
        return navigate('/admin/account');
      case '/experimental':
      case '/hooks':
      case '/plugins':
      case '/apps':
      case '/memories':
        return navigate(`/admin/codex#${cmd.slice(1)}`);
    }
  };

  const steer = async (text: string) => {
    const result = await post<{recordedAt?: number}>(`/api/sessions/${session.id}/steer`, { text });
    resetToLatest();
    addSteer(text, result.recordedAt);
  };

  const command = async (text: string) => {
    setNotice(null);
    const res = await post<CommandResult>(`/api/sessions/${session.id}/command`, { command: text });
    switch (res.kind) {
      case 'session':
        onSessionCreated(res.session);
        break;
      case 'turn':
        started(res, text, text.startsWith('!') ? 'shell' : text.startsWith('/review') ? 'review' : text.startsWith('/compact') ? 'compact' : 'prompt');
        break;
      case 'settings':
        onSessionUpdated(res.session);
        setNotice(t('settings.updated'));
        break;
      case 'help':
        setCommandResult(canOpenSideChat ? { ...res, commands: [...res.commands, { name: '/side', args: '[…]' }] } : res);
        break;
      case 'goal':
        await refreshGoal();
        if (text.trim() === '/goal') setCommandResult(res);
        break;
      case 'done':
        setNotice(t('commands.done'));
        void reload();
        break;
      default:
        setCommandResult(res);
    }
  };

  const updateSettings = async (p: Partial<SessionSettings>) => {
    const res = await patch<{ session: SessionInfo }>(`/api/sessions/${session.id}/settings`, p);
    onSessionUpdated(res.session);
  };

  const attach = (e: FileEntry) => {
    addMainAttachment(session.id,{path:e.path,name:e.name,size:e.size??0});
    setComposerReveal(n => n + 1);
  };

  // Pause the persistent objective before interrupting the current native turn.
  // This also works before the updated backend has been activated.
  const stopExecution = async () => {
    const base = '/api/sessions/' + session.id;
    let current = goal;
    let nativeStop = false;
    if (session.threadId) {
      try {
        const state = await get<{ goal: ThreadGoal | null; supportsStopExecution?: boolean }>(base + '/goal');
        current = state.goal;
        nativeStop = state.supportsStopExecution === true;
      } catch { /* The interrupt request can still stop work if the status read failed. */ }
    }
    if (nativeStop) {
      await post(base + '/interrupt');
      await refreshGoal().catch(() => undefined);
      return;
    }
    let pauseError: unknown;
    if (current?.status === 'active') {
      try {
        if (supportsGoalUpdate !== false) await patch(base + '/goal', { status: 'paused' });
        else await post(base + '/command', { command: '/goal pause' });
      } catch (error) { pauseError = error; }
    }
    try { await post(base + '/interrupt'); }
    catch (error) { if (!(error instanceof ApiFailure && error.code === 'no_active_turn' && current)) throw error; }
    await refreshGoal().catch(() => undefined);
    if (pauseError) throw pauseError;
  };

  const showGoalBar = goal?.status === 'paused' || goal?.status === 'active';
  const toggleGoal = () => {
    if (!goal || goalBusy) return;
    setGoalBusy(true);
    void act(async () => {
      const resume = goal.status === 'paused';
      if (supportsGoalUpdate) {
        await patch(`/api/sessions/${session.id}/goal`, { status: resume ? 'active' : 'paused' });
      } else {
        await post(`/api/sessions/${session.id}/command`, { command: resume ? '/goal resume' : '/goal pause' });
      }
      await refreshGoal();
    }).finally(() => setGoalBusy(false));
  };
  const hasThread = session.threadId !== null;
  const menu: MenuItem[] = [
    { label: t('session.settings'), icon: 'sliders', onSelect: () => setDialog('settings') },
    { label: t('session.review'), icon: 'eye', onSelect: () => setDialog('review'), disabled: running || !hasThread },
    {
      label: t('session.compact'),
      icon: 'compress',
      disabled: running || !hasThread,
      onSelect: () => void act(async () => started(await post<Started>(`/api/sessions/${session.id}/compact`), '/compact', 'compact')),
    },
    { label: t('session.diff'), icon: 'edit', onSelect: () => setDialog('diff') },
    { label: t('session.status'), icon: 'info', onSelect: () => setDialog('status') },
    { label: t('session.goal'), icon: 'target', onSelect: () => setDialog('goal'), disabled: !hasThread },
    { label: t('session.terminals'), icon: 'terminal', onSelect: () => setDialog('terminals'), disabled: !hasThread },
    { label: t('session.folder'), icon: 'folder', onSelect: () => setDialog('folder'), disabled: running },
    { label: t('session.export'), icon: 'download', onSelect: () => clientCommand('/export') },
    ...(key && !keyCapped(key) && session.workspacePath !== null ? [{
      label: t('agy.handoff.action'), icon: 'fork' as const,
      onSelect: () => navigate('/agy' + qs({ handoff: session.id })),
    }] : []),
    ...(project && key && !keyCapped(key) ? [
      { label: t('harness.newDshProjectSession'), icon: 'folderPlus' as const,
        onSelect: () => navigate('/dsh' + qs({ project: project.id })) },
      { label: t('harness.newAgyProjectSession'), icon: 'folderPlus' as const,
        onSelect: () => navigate('/agy' + qs({ project: project.id })) },
    ] : []),
    { label: t('session.feedback'), icon: 'message', onSelect: () => setDialog('feedback') },
    { label: t('session.fork'), icon: 'fork', onSelect: () => fork(null), disabled: running || !hasThread },
    { label: t('session.rewindLast'), icon: 'undo', onSelect: () => setRewinding(''), disabled: running || !hasThread },
    ...(hasThread
      ? [
          {
            label: t('session.sync'),
            icon: 'sync' as const,
            disabled: running,
            onSelect: () =>
              void act(async () => {
                const res = await post<{ imported: number }>(`/api/sessions/${session.id}/sync`);
                setNotice(t('session.synced', { count: res.imported }));
                void reload();
              }),
          },
        ]
      : []),
    { label: t('session.rename'), icon: 'edit', onSelect: () => setDialog('rename') },
    {
      label: session.archivedAt === null ? t('session.archive') : t('session.unarchive'),
      icon: 'archive',
      onSelect: () =>
        void act(async () => {
          const res = await patch<{ session: SessionInfo }>(`/api/sessions/${session.id}`, { archived: session.archivedAt === null });
          onSessionUpdated(res.session);
        }),
    },
    { label: t('session.delete'), icon: 'trash', danger: true, disabled: running, onSelect: () => setDialog('delete') },
  ];

  const isEmpty = stream.loaded && stream.entries.length === 0 && !stream.live;
  const composerTextarea = useRef<HTMLTextAreaElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const collaborationAllowed = useCollaborationAccess();
  const [navigatorOpen, setNavigatorOpen] = useState(false);
  const [outlineItems, setOutlineItems] = useState<OutlineRailItem[]>([]);
  const [composerReveal, setComposerReveal] = useState(0);
  const draftText = useMainDraftField(session.id, 'text');
  const codexSessionKey = `codex:${session.id}`;
  const mobileComposer = useMobileComposer({
    sessionKey: session.id,
    loaded: stream.loaded,
    isEmpty,
    transcriptRef: scroller,
    textareaRef: composerTextarea,
    revealSignal: composerReveal,
  });
  useImmersiveReadingScroll(scroller, progressBarRef, appActive);
  useTranscriptHighlights(scroller, codexSessionKey, stream.entries.length);
  const navigatorTurns = useMemo<ReadingTurnItem[]>(() => outlineItems.map((item, idx) => ({
    key: item.key,
    index: idx,
    prompt: item.prompt.trim() || t(item.kind === 'auto' ? 'outline.goal' : 'outline.automatic'),
    response: item.response,
    createdAt: item.createdAt,
    onJump: () => {
      if (item.entryId) {
        setLiveJumpTarget(null);
        onOutlineJump(item.entryId);
      } else {
        resetToLatest();
        pauseFollowing();
        locatedLiveNode.current = null;
        setLiveJumpTarget(stream.live?.requestId ?? null);
        navigate(`/s/${session.id}`);
      }
    },
  })), [outlineItems, onOutlineJump, pauseFollowing, resetToLatest, navigate, session.id, stream.live?.requestId, t]);
  const hasMainAttachments = attachments.length + mentions.length;

  return (
    <AsyncQuestionsProvider key={session.id} sessionId={session.id} onAnswer={ctx.answerAsync}>
      <div className="main">
        <div className="session-head">
          <button type="button" className="btn ghost icon small session-sidebar-toggle" onClick={onToggleSidebar} aria-label={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} title={t(sidebarExpanded ? 'sessions.hideSidebar' : 'sessions.showSidebar')} aria-controls="session-sidebar" aria-expanded={sidebarExpanded}>
            <Icon name="panelLeft" />
          </button>
          <div className="titles">
            <h2 title={session.title}>{session.title || t('sessions.untitled')}</h2>
            <div className={project ? "folder" : "folder mono"} title={session.cwd}>
              <span className="session-workdir">{project ? <span className="session-project-name">
                <Icon name="folder" size={12} /> {project.name}
              </span> : session.workspacePath !== null ? session.workspacePath || '/' : `${session.cwd} (${t('session.outsideWorkspace')})`}</span>
              {session.apiKey ? (
                <span className="badge session-key-badge" title={t('session.viaKeyHint')+': '+session.apiKey.label}>
                  <Icon name="key" size={12} /> {session.apiKey.label}
                </span>
              ) : null}
            </div>
          </div>
          <div className="session-header-actions">
          <ReadingNavigatorButton scroller={scroller} sessionKey={codexSessionKey} turns={navigatorTurns}
            open={navigatorOpen} onOpenChange={setNavigatorOpen}
            onOpenLibrary={() => setLibraryOpen(true)} />
          <ReadingStudioButton onOpenLibrary={() => setLibraryOpen(true)} />
          {goal && !showGoalBar ? (
            <button type="button" className="btn ghost small goal-pill hide-mobile" aria-label={t('session.goal')} onClick={() => setDialog('goal')} title={goal.objective}>
              <Icon name="target" size={15} />
              <span>{goal.objective}</span>
            </button>
          ) : null}
          <button type="button" className="btn ghost small session-settings-shortcut" onClick={() => setDialog('settings')} title={t('session.settings')} aria-label={t('session.settings')}>
            <Icon name="sliders" size={16} />
          </button>
          <Menu label={t('session.actions')} items={menu} />
          <SubagentsButton session={session} workspaceRoot={workspaceRoot} running={running} />
          {collaborationAllowed && !session.sideChatParentId ? (
            <button type="button" className="btn small" title={t('hub.launch.button')} aria-label={t('hub.launch.button')}
              onClick={() => setLaunchCollabOpen(true)}>
              <Icon name="layers" size={16} />
              <span className="hide-mobile">{t('hub.launch.button')}</span>
            </button>
          ) : null}
          {canOpenSideChat || sideRequest ? (
            <button id={`side-chat-toggle-${session.id}`} type="button" className="btn small"
              aria-label={t('sideChat.title')} title={t('sideChat.title')}
              aria-controls={`side-chat-panel-${session.id}`} aria-expanded={Boolean(sideRequest)}
              onClick={() => sideRequest ? closeSideChat() : openSideChat()}>
              <Icon name="message" size={16} />
              <span className="hide-mobile">{t('sideChat.title')}</span>
            </button>
          ) : null}
          <button
            type="button"
            id={`session-files-toggle-${session.id}`}
            className="btn small"
            onClick={() => { setFilesVisible(Boolean(sideRequest) || !filesOpen); closeSideChat(); }}
            aria-pressed={filesOpen && !sideRequest}
            aria-controls={`workspace-files-panel-${session.id}`}
            disabled={session.workspacePath === null}
            aria-label={t('session.files')} title={session.workspacePath === null ? t('files.unavailable') : t('session.files')}
          >
            <Icon name="panel" size={16} />
            <span className="hide-mobile">{t('session.files')}</span>
          </button>
          </div>
        </div>

        {status && (status.state !== 'ready' || !status.signedIn) || actionError || notice ? (
          <div className="banners">
            {status && status.state !== 'ready' ? (
              <div className="alert warn">
                <Icon name="alert" />
                <div className="alert-body">{t('codex.unavailable', { state: t(`codex.state.${status.state}`) })}</div>
              </div>
            ) : status && !status.signedIn ? (
              <div className="alert warn">
                <Icon name="key" />
                <div className="alert-body">{t('codex.notSignedIn')}</div>
              </div>
            ) : null}
            {notice ? (
              <div className="alert" role="status">
                <Icon name="check" />
                <div className="alert-body">{notice}</div>
                <button type="button" className="btn ghost icon small alert-close" onClick={() => setNotice(null)} aria-label={t('common.close')} title={t('common.close')}>
                  <Icon name="x" size={14} />
                </button>
              </div>
            ) : null}
            <ErrorAlert error={actionError} onDismiss={() => setActionError(null)} />
          </div>
        ) : null}

        {searchTarget || stream.hasNewer ? (
          <div className="search-context-bar" role="status">
            <span>{searchTarget && !searchTarget.outline ? t('search.context', { query: searchTarget.query }) : t('outline.context')}</span>
          </div>
        ) : null}
        <div className={`transcript-area${mobileComposer.collapsed ? ' mobile-composer-reading' : ''}`}>
          <ReadingProgressBar barRef={progressBarRef} />
          <div
            className="transcript"
            ref={scroller}
            onScroll={e => position.onScroll(e.currentTarget, stream.hasNewer, Boolean(searchTarget) || !stream.loaded)}
          >
            <div className="transcript-inner">
              {stream.hasMore ? (
                <button type="button" className="btn small" style={{ alignSelf: 'center' }} onClick={() => { pauseFollowing(); void stream.loadOlder(); }}>
                  {t('session.loadOlder')}
                </button>
              ) : null}
              {!stream.loaded ? <Spinner label={t('common.loading')} /> : null}
              <ErrorAlert error={stream.error} />
              <History entries={historyEntries} ctx={ctx} highlightEntryId={searchTarget?.entryId} />
              {stream.hasNewer ? (
                <button type="button" className="btn small" style={{ alignSelf: 'center' }} onClick={() => void stream.loadNewer()}>{t('search.newer')}</button>
              ) : stream.live ? (
                <LiveTurnView live={stream.live} approvals={stream.approvals} questions={stream.questions} reviews={stream.reviews} ctx={ctx} />
              ) : (
                <PendingQuestions questions={stream.questions} />
              )}
              {isEmpty ? <p className="empty">{t('session.emptyTranscript')}</p> : null}
              {!stream.connected && stream.loaded ? <div className="muted" style={{ fontSize: 12 }}>{t('turn.reconnecting')}</div> : null}
            </div>
          </div>

          <ConversationOutline sessionId={session.id} scroller={scroller} live={stream.live}
            onTurns={setTurnOutline}
            onItems={setOutlineItems}
            onOpenFullNavigator={() => setNavigatorOpen(true)}
            revision={stream.entries.filter(e => e.kind === 'turnEnd').at(-1)?.id ?? 0}
            onJump={(entryId) => { setLiveJumpTarget(null); onOutlineJump(entryId); }}
            onLive={() => { resetToLatest(); pauseFollowing(); locatedLiveNode.current = null; setLiveJumpTarget(stream.live?.requestId ?? null); navigate(`/s/${session.id}`); }} />
          {stream.loaded && (searchTarget || stream.hasNewer || !position.following)
            ? <LatestMessagesButton onClick={() => {
                setLiveJumpTarget(null);
                resetToLatest();
                if (searchTarget) navigate(`/s/${session.id}`);
              }} />
            : null}
          <AskInSideChat transcript={scroller}
            onAsk={canOpenSideChat ? (quote) => openSideChat(undefined, quote) : undefined}
            highlightContext={{ sessionKey: codexSessionKey, app: 'codex', sessionId: session.id, sessionTitle: session.title || t('sessions.untitled') }} />
          {mobileComposer.collapsed ? (
            <MobileComposerPill
              dockRef={mobileComposer.dockRef}
              onOpen={() => mobileComposer.openComposer(true)}
              draftPreview={draftText}
              attachmentCount={hasMainAttachments}
              running={running}
              canStop={running || goal?.status === 'active'}
              stopDisabled={Boolean(disabledReason)}
              onStop={() => void act(stopExecution)}
            />
          ) : null}
        </div>

        <Composer
          session={session}
          projectRoot={project && workspaceRoot ? `${workspaceRoot.replace(/[/\\]+$/, '')}/${project.path}` : undefined}
          contextWindow={stream.contextWindow}
          goalBar={showGoalBar && goal ? (
            <GoalBar goal={goal} supportsGoalUpdate={supportsGoalUpdate} readOnly={viewOnly} busy={goalBusy}
              onEdit={() => setDialog('goal')} onDelete={() => setDialog('deleteGoal')} onToggle={toggleGoal} />
          ) : null}
          models={models}
          effective={effective}
          running={running}
          canSteer={running && (!stream.live || stream.live.kind === 'prompt' || stream.live.kind === 'auto')}
          canStopExecution={running || goal?.status === 'active'}
          disabledReason={disabledReason}
          attachments={attachments}
          setAttachments={setAttachments}
          mentions={mentions}
          setMentions={setMentions}
          queue={stream.queue}
          savedPrompts={prompts}
          onSend={send}
          onQueue={queuePrompt}
          onCommand={command}
          onSteer={steer}
          onStop={stopExecution}
          onSettings={updateSettings}
          onTool={setDialog}
          onSideChat={canOpenSideChat ? openSideChat : undefined}
          onClientCommand={clientCommand}
          onRemoveQueued={async (id) => {
            await del(`/api/sessions/${session.id}/queue/${id}`);
          }}
          onResumeQueue={async () => {
            await post(`/api/sessions/${session.id}/queue/resume`);
          }}
          textareaRef={composerTextarea}
          mobileCollapsed={mobileComposer.collapsed}
          onAfterSend={mobileComposer.collapseAfterSend}
        />
      </div>
      {sideRequest ? (
        <SideChatPanel parent={{ ...session, running }} models={models} workspaceRoot={workspaceRoot} request={sideRequest} onClose={closeSideChat} disabledReason={disabledReason} liveUpdates={liveUpdates} />
      ) : filesOpen && session.workspacePath !== null ? (
        <FilesPanel panelId={`workspace-files-panel-${session.id}`} startPath={session.workspacePath} sessionId={session.id} workspaceRoot={workspaceRoot} onAttach={attach} onReference={entry => { setMentions(prev => prev.some(x => x.path === entry.path) ? prev : [...prev, {path:entry.path,name:entry.name}]); setComposerReveal(n => n + 1); }} onClose={() => {
          setFilesVisible(false);
          requestAnimationFrame(() => document.getElementById(`session-files-toggle-${session.id}`)?.focus({ preventScroll: true }));
        }} />
      ) : null}
      {collaborationAllowed && launchCollabOpen ? (
        <LaunchCollabDialog
          source="codex"
          sessionId={session.id}
          defaultTitle={session.title || session.id}
          cwd={session.cwd}
          projectName={project?.name || ''}
          workspaceRoot={workspaceRoot ?? ''}
          onClose={() => setLaunchCollabOpen(false)}
        />
      ) : null}
      {dialog === 'rename' ? (
        <RenameDialog
          session={session}
          onClose={() => setDialog(null)}
          onDone={(next) => {
            setDialog(null);
            onSessionUpdated(next);
          }}
        />
      ) : null}
      {dialog === 'delete' ? <DeleteSessionDialog session={session} onClose={() => setDialog(null)} onDeleted={onDeleted} /> : null}
      {dialog === 'settings' ? <SettingsDialog session={session} models={models} onClose={() => setDialog(null)} onSaved={onSessionUpdated} /> : null}
      {dialog === 'review' ? <ReviewDialog sessionId={session.id} onClose={() => setDialog(null)} onStarted={(r, label) => started(r, label, 'review')} /> : null}
      {dialog === 'diff' ? <DiffDialog sessionId={session.id} onClose={() => setDialog(null)} /> : null}
      {dialog === 'status' ? <StatusDialog sessionId={session.id} onClose={() => setDialog(null)} /> : null}
      {dialog === 'goal' ? (
        <GoalDialog sessionId={session.id} initialGoal={goal} supportsGoalUpdate={supportsGoalUpdate} readOnly={viewOnly}
          onDelete={() => setDialog('deleteGoal')} onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); void refreshGoal().catch(setActionError); }} />
      ) : null}
      {dialog === 'deleteGoal' ? (
        <ConfirmDialog title={t('goal.delete')} message={t('goal.confirmDelete')} confirmLabel={t('goal.delete')}
          danger onClose={() => setDialog(null)} onConfirm={async () => {
            await del(`/api/sessions/${session.id}/goal`);
            await refreshGoal();
          }}>
          <p className="goal-delete-objective">{goal?.objective}</p>
        </ConfirmDialog>
      ) : null}
      {commandResult ? <CommandResultDialog result={commandResult} onClose={() => setCommandResult(null)} /> : null}
      {dialog === 'terminals' ? <TerminalsDialog sessionId={session.id} onClose={() => setDialog(null)} /> : null}
      {dialog === 'feedback' ? <FeedbackDialog url={`/api/sessions/${session.id}/feedback`} onClose={() => setDialog(null)} /> : null}
      {dialog === 'folder' ? <FolderDialog session={session} onClose={() => setDialog(null)} onSaved={onSessionUpdated} /> : null}
      {editingMessage?<EditMessageDialog draft={editingMessage.draft} sessionId={session.id} rewound={editingMessage.rewound} onClose={draft=>{
        // If sending failed after the native rewind, recover the edited prompt in an empty composer.
        if(editingMessage.rewound){const existing=mainComposer(session.id).draft;if(!existing.text&&!existing.attachments.length&&!existing.mentions.length&&!existing.skills.length&&!existing.imageUrls.length)updateMainComposer(session.id,{draft});}
        setEditingMessage(null);
      }} onSubmit={async draft=>{
        updateMainComposer(session.id,{sending:true,error:null});
        try {
          if(!editingMessage.rewound){
            await post(`/api/sessions/${session.id}/undo`,{turnId:editingMessage.turnId});
            setEditingMessage(prev=>prev?{...prev,rewound:true}:prev);void reload();
          }
          const result=await post<Started>(`/api/sessions/${session.id}/turns`,{text:draft.text,attachments:draft.attachments.map(a=>a.path),mentions:draft.mentions.map(m=>m.path),skills:draft.skills.map(s=>s.name),imageUrls:draft.imageUrls});
          started(result,draft.text,'prompt');setEditingMessage(null);
        }finally{updateMainComposer(session.id,{sending:false});}
      }}/>:null}
      {rewinding !== null ? (
        <ConfirmDialog
          title={t('rewind.title')}
          message={rewinding ? t('rewind.body') : t('rewind.bodyLast')}
          confirmLabel={t('turn.rewind')}
          danger
          onClose={() => setRewinding(null)}
          onConfirm={async () => {
            await post(`/api/sessions/${session.id}/undo`, { turnId: rewinding || null });
            setNotice(t('rewind.done'));
            void reload();
          }}
        />
      ) : null}
      <KnowledgeLibraryDialog open={libraryOpen} onClose={() => setLibraryOpen(false)} />
    </AsyncQuestionsProvider>
  );
}
