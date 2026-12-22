import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { ConsoleProject, FileEntry } from '../../../../shared/api.js';
import { ApiFailure, uploadFiles } from '../../api';
import { useSignedInKey } from '../../auth';
import { copyToClipboard, registerCopyableMessage } from '../../clipboard';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { ReadableImage } from '../../components/ImageViewer';
import { Menu } from '../../components/Menu';
import { MessageTime } from '../../components/MessageTime';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { fmtDuration } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { AskInSideChat } from '../console/AskInSideChat';
import { ContextWindowMeter } from '../console/ContextWindowMeter';
import { ConversationOutlineRail, type OutlineRailItem } from '../console/ConversationOutline';
import { isProcessOpen, saveProcessOpen } from '../console/conversationViewState';
import { downloadText } from '../console/exportMarkdown';
import { FilesPanel } from '../console/FilesPanel';
import { LatestMessagesButton } from '../console/LatestMessagesButton';
import { MobileComposerPill, useMobileComposer } from '../../components/MobileComposerDock';
import { LaunchCollabDialog } from '../../components/LaunchCollabDialog';
import {
  KnowledgeLibraryDialog,
  ReadingNavigatorButton,
  ReadingProgressBar,
  ReadingStudioButton,
  SaveKnowledgeButton,
  useImmersiveReadingScroll,
  useTranscriptHighlights,
  type ReadingTurnItem,
} from '../../components/ReadingSuite';
import { flashReadingTarget } from '../../readingKnowledge';
import { validTime } from '../console/messageTimes';
import { AgyMentionDialog, AgySkillsDialog } from './AgyComposerDialogs';
import { AgyConfigPicker } from './AgyConfigPicker';
import { groupAgyMessages, latestAgyLiveStatus, summarizeAgyProcessGroup } from './agyProcess';
import { AgyQuestionCard } from './AgyQuestionCard';
import { findPendingAgyQuestion } from './agyQuestions';
import { AgySecurityPresetButton } from './AgySecurityPreset';
import { AgySideChatPanel, type AgySideChatRequest } from './AgySideChatPanel';
import { AgySubagentsButton } from './AgySubagentsPanel';
import {
  AGY_API, agyRequest, agySessionPath, relativeWorkspacePath,
  type AgyMessage, type AgySkillInfo, type AgySnapshot, type AgyTool, type HandoffMessage,
} from './api';
import { CodexHandoffHistory } from './CodexHandoff';
import { forgetAgySnapshot, useAgySession } from './useAgySession';

function ToolDetails({ tool }: { tool: AgyTool }) {
  const values = [tool.input, tool.content, tool.locations].filter(value => value != null);
  return <>{values.map((value, index) => <pre className="agy-tool-data" key={index}>
    {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
  </pre>)}</>;
}

function CollapsibleTool({ sessionId, messageId, tool }: { sessionId: string; messageId: string; tool: AgyTool }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const [loadedTool, setLoadedTool] = useState<AgyTool | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const loadedStatus = useRef<string | undefined>(undefined);
  const hasInlineDetails = tool.input != null || tool.content != null || tool.locations != null;

  useEffect(() => {
    if (!opened || hasInlineDetails || !tool.hasDetails) return;
    if (loadedTool && loadedStatus.current === tool.status) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    void agyRequest<AgyTool>(agySessionPath(sessionId, 'tool/' + encodeURIComponent(messageId)))
      .then(full => {
        if (!alive) return;
        loadedStatus.current = tool.status;
        setLoadedTool(full);
      })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [opened, hasInlineDetails, tool.hasDetails, tool.status, loadedTool, sessionId, messageId]);

  const effectiveTool = hasInlineDetails ? tool : loadedTool;
  return <details className="agy-process" onToggle={event => setOpened(event.currentTarget.open)}>
    <summary><Icon name="terminal" size={15} />{tool.title} <small>{tool.status}</small></summary>
    {opened ? (effectiveTool ? <ToolDetails tool={effectiveTool} />
      : loading ? <div className="agy-tool-loading"><Spinner label={t('agy.toolLoading')} /></div>
      : failed ? <p className="muted agy-tool-loading">{t('agy.toolLoadError')}</p> : null) : null}
  </details>;
}

function CollapsibleThought({ role, text }: { role: 'thinking' | 'plan'; text?: string }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(role === 'plan');
  return <details className="agy-process" open={role === 'plan' ? true : undefined}
    onToggle={event => setOpened(event.currentTarget.open)}>
    <summary><Icon name={role === 'plan' ? 'listCheck' : 'brain'} size={15} />
      {t(role === 'plan' ? 'composer.plan' : 'agy.thinking')}</summary>
    {opened ? <div className="agy-plain">{text}</div> : null}
  </details>;
}

const AgyProcessGroup = memo(function AgyProcessGroup({ sessionId, blockId, items, isLiveTail }: {
  sessionId: string;
  blockId: string;
  items: AgyMessage[];
  isLiveTail: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(() => isProcessOpen(sessionId, blockId));
  const summary = summarizeAgyProcessGroup(items, isLiveTail);
  if (summary.count === 0) return null;
  return <details className="turn-process agy-turn-process" open={open} data-process-count={summary.count}
    onToggle={event => {
      const next = event.currentTarget.open;
      setOpen(next);
      saveProcessOpen(sessionId, blockId, next);
    }}>
    <summary>
      <Icon name="chevronRight" size={14} className="chev" />
      <span>{t('turn.process', { count: summary.count })}</span>
      {summary.active ? <span className="working"><span className="spinner" />{t('turn.processActive', { count: summary.active })}</span> : null}
      {summary.failures ? <span className="badge bad">{t('turn.processFailures', { count: summary.failures })}</span> : null}
    </summary>
    {open ? <div className="turn-process-items">
      {items.map(item => item.role === 'tool' && item.tool
        ? <CollapsibleTool key={item.id} sessionId={sessionId} messageId={item.id} tool={item.tool} />
        : item.role === 'thinking' || item.role === 'plan'
          ? <CollapsibleThought key={item.id} role={item.role} text={item.text} />
          : null)}
    </div> : null}
  </details>;
});

/** Collect only each turn's final assistant output (excluding intermediate thinking/tool/narration steps). */
function buildFinalOutputCopyMap(messages: AgyMessage[]): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  while (i < messages.length) {
    let end = i + 1;
    while (end < messages.length && messages[end]!.role !== 'user') end++;
    // Find the last non-empty assistant message in this turn, even if trailing thinking/plan/tool markers follow it.
    let lastAssistant = -1;
    for (let j = end - 1; j >= i; j--) {
      const m = messages[j]!;
      if (m.role === 'assistant' && m.text?.trim()) {
        lastAssistant = j;
        break;
      }
    }
    if (lastAssistant >= 0) {
      const trailing: AgyMessage[] = [];
      for (let j = lastAssistant; j >= i; j--) {
        const m = messages[j]!;
        if (m.role === 'assistant') {
          if (m.text?.trim()) trailing.push(m);
        } else {
          break;
        }
      }
      if (trailing.length > 0) {
        const last = trailing[0]!;
        const fullText = trailing.reverse().map(m => m.text!.trim()).join('\n\n');
        map.set(last.id, fullText);
      }
    }
    i = end;
  }
  return map;
}

const ConversationMessage = memo(function ConversationMessage({ item, sessionId, sessionTitle, root, folder, copyOutputText, onCopy, onEditRerun }: {
  item: AgyMessage; sessionId: string; sessionTitle: string; root: string | null; folder: string | null;
  copyOutputText?: string;
  onCopy: (text: string) => void;
  onEditRerun: (item: { id: string; text: string }) => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  if (item.role === 'tool' && item.tool) {
    return <CollapsibleTool sessionId={sessionId} messageId={item.id} tool={item.tool} />;
  }
  if (item.role === 'thinking' || item.role === 'plan') {
    return <CollapsibleThought role={item.role} text={item.text} />;
  }
  const images = item.images?.map(image => {
    const url = AGY_API + agySessionPath(sessionId, 'image/' + image.id);
    return <ReadableImage key={image.id} source={{ url, name: t('agy.imageAttachment'), download: url }} />;
  });
  const time = item.timestamp === null ? null : <MessageTime stamp={validTime(item.timestamp)
    ? { at: item.timestamp, kind: item.role === 'user' ? 'started' : 'completed' } : null} />;
  if (item.role === 'user') {
    const canEditRerun = !item.id.startsWith('optimistic-') && !item.id.startsWith('handoff:');
    return <div className="msg-user-block agy-user" ref={el => registerCopyableMessage(el, item.text)}>
      <div className="msg-user agy-plain">{item.text}{images}</div>
      <footer className="agy-message-footer">
        {item.text ? <>
          <button className="btn ghost icon small" type="button" title={t(copied ? 'common.copied' : 'agy.copyPrompt')}
            aria-label={t(copied ? 'common.copied' : 'agy.copyPrompt')} onClick={() => {
              onCopy(item.text!);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}><Icon name={copied ? 'check' : 'copy'} size={15} /></button>
          {canEditRerun ? <button className="btn ghost icon small" type="button" title={t('agy.editRerun')}
            aria-label={t('agy.editRerun')} onClick={() => onEditRerun({ id: item.id, text: item.text! })}>
            <Icon name="edit" size={15} />
          </button> : null}
        </> : null}
        {time}
      </footer>
    </div>;
  }
  return <div className="msg-agent" ref={el => registerCopyableMessage(el, copyOutputText)}>
    {item.text ? <ConversationMarkdown text={item.text} workspace={{ root, base: folder }} /> : null}
    {images}
    {copyOutputText || time ? <footer className="agy-message-footer">
      {copyOutputText ? <>
        <button className={`btn ghost small msg-copy-pill${copied ? ' copied' : ''}`} type="button" title={t(copied ? 'common.copied' : 'common.copy')}
          aria-label={t(copied ? 'common.copied' : 'common.copy')} onClick={() => {
            void copyToClipboard(copyOutputText).then(ok => {
              if (!ok) return;
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}><Icon name={copied ? 'check' : 'copy'} size={14} /><span>{t(copied ? 'common.copied' : 'common.copy')}</span></button>
        <SaveKnowledgeButton app="agy" sessionId={sessionId} sessionTitle={sessionTitle} messageKey={item.id} markdown={copyOutputText} />
      </> : null}
      {time}
    </footer> : null}
  </div>;
});

interface ImageInput { id: string; name: string; mimeType: string; data: string; size: number }
type Draft = { text: string; paths: string[]; skills: string[] };
const emptyDraft: Draft = { text: '', paths: [], skills: [] };
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const imageLimit = 6 * 1024 * 1024;
const MAX_GOAL_CHARS = 10000;
const INITIAL_WINDOW = 120;
const WINDOW_STEP = 120;

function readDraft(key: string): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null') as Partial<Draft> | null;
    if (typeof value?.text === 'string' && Array.isArray(value.paths) && value.paths.every(p => typeof p === 'string')) {
      const skills = Array.isArray(value.skills) && value.skills.every(s => typeof s === 'string') ? value.skills : [];
      return { text: value.text, paths: value.paths, skills };
    }
  } catch { /* unavailable storage */ }
  return emptyDraft;
}

async function imageInput(file: File): Promise<ImageInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const data = String(reader.result).split(',', 2)[1];
      if (!data) { reject(new Error('Could not read image')); return; }
      resolve({ id: crypto.randomUUID(), name: file.name, mimeType: file.type, data, size: file.size });
    };
    reader.readAsDataURL(file);
  });
}

export const AgySessionView = memo(function AgySessionView({ id, root, project, imagesAllowed, isCurrent = true, subscribed = true, onChange, onForked, onReplaced, onDeleted, onGatewayError, toggleSidebar }: {
  id: string; root: string | null; project?: ConsoleProject; imagesAllowed: boolean; isCurrent?: boolean; subscribed?: boolean;
  onChange: (state: AgySnapshot) => void;
  onForked?: (session: AgySnapshot) => void;
  onReplaced?: (oldSessionId: string, session: AgySnapshot) => void;
  onDeleted: (sessionId: string) => void;
  onGatewayError: (cause: unknown) => void;
  toggleSidebar: () => void;
}) {
  const { t } = useI18n();
  const key = useSignedInKey();
  const draftKey = 'cc.agy.draft.' + key?.id + '.' + id;
  const [draft, setDraft] = useState(() => readDraft(draftKey));
  const [images, setImages] = useState<ImageInput[]>([]);
  const [localError, setLocalError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [working, setWorking] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [files, setFiles] = useState(false);
  const [launchCollabOpen, setLaunchCollabOpen] = useState(false);
  const [sideRequest, setSideRequest] = useState<AgySideChatRequest | null>(null);
  const sideRequestId = useRef(0);
  const [outline, setOutline] = useState(false);
  const [find, setFind] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [goalBudgetDraft, setGoalBudgetDraft] = useState('');
  const [deletingGoal, setDeletingGoal] = useState(false);
  const [goalTick, setGoalTick] = useState(() => Date.now());
  const [editing, setEditing] = useState<{ id: string; text: string; imageCount: number } | null>(null);
  const [queueExpandedPref, setQueueExpandedPref] = useState<boolean | null>(null);
  const [editRerunTarget, setEditRerunTarget] = useState<{ id: string; text: string } | null>(null);
  const [editRerunBusy, setEditRerunBusy] = useState(false);
  const [editRerunError, setEditRerunError] = useState<unknown>(null);
  const [actions, setActions] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [composerDialog, setComposerDialog] = useState<'mention' | 'skills' | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [navigatorOpen, setNavigatorOpen] = useState(false);
  const [handoffMessages, setHandoffMessages] = useState<AgyMessage[]>([]);
  const [handoffError, setHandoffError] = useState(false);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [showLatest, setShowLatest] = useState(false);
  const showLatestRef = useRef(false);
  const scrollFrameRef = useRef(0);
  const smoothJumpUntilRef = useRef(0);
  const autoLoadAtRef = useRef(0);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_WINDOW);
  const prependScrollHeight = useRef<number | null>(null);
  const { snapshot, error, connected, action, appendOptimistic, rollbackOptimistic, retry } = useAgySession(id, onChange, onGatewayError, subscribed);
  const agyQueueCount = snapshot?.queue.length ?? 0;
  useEffect(() => {
    if (agyQueueCount === 0) setQueueExpandedPref(null);
  }, [agyQueueCount]);
  const agyQueueExpanded = queueExpandedPref ?? (agyQueueCount <= 3);
  const handoffCount = snapshot?.handoff?.count ?? 0;
  useEffect(() => {
    if (!snapshot?.handoff) {
      setHandoffMessages([]);
      setHandoffError(false);
      return;
    }
    const controller = new AbortController();
    setHandoffError(false);
    void agyRequest<{ messages: HandoffMessage[] }>(agySessionPath(id, 'handoff'), undefined, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        const converted: AgyMessage[] = (result.messages ?? []).map((msg, idx) => ({
          id: `handoff:${idx}`,
          role: msg.role,
          text: msg.text,
          timestamp: null,
        }));
        setHandoffMessages(converted);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHandoffError(true);
      });
    return () => controller.abort();
  }, [id, handoffCount, snapshot?.handoff]);
  const allMessages = useMemo(
    () => (handoffMessages.length ? [...handoffMessages, ...(snapshot?.messages ?? [])] : (snapshot?.messages ?? [])),
    [handoffMessages, snapshot?.messages],
  );
  const transcript = useRef<HTMLDivElement>(null);
  const messageNodes = useRef(new Map<string, HTMLElement>());
  const follow = useRef(true);
  const sendingRef = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [composerReveal, setComposerReveal] = useState(0);
  useAutoGrowTextarea(textarea, draft.text, snapshot !== null && isCurrent);
  const agyEmpty = Boolean(snapshot?.loaded && !snapshot.handoff && snapshot.messages.length === 0 && !snapshot.busy);
  const agySessionKey = `agy:${id}`;
  const mobileComposer = useMobileComposer({
    sessionKey: agySessionKey,
    loaded: Boolean(snapshot?.loaded),
    isEmpty: agyEmpty,
    transcriptRef: transcript,
    textareaRef: textarea,
    revealSignal: composerReveal,
  });
  useImmersiveReadingScroll(transcript, progressBarRef, isCurrent);
  useTranscriptHighlights(transcript, agySessionKey, allMessages.length);

  const relative = root && snapshot ? relativeWorkspacePath(root, snapshot.cwd) : null;
  const projectRoot = project && root ? `${root.replace(/[/\\]+$/, '')}/${project.path}` : undefined;
  const title = snapshot?.web?.title || snapshot?.title || t('sessions.untitled');
  const trimmedDraft = draft.text.trim();
  const hasAttachments = images.length > 0 || draft.paths.length > 0 || draft.skills.length > 0;
  const isSlash = trimmedDraft.startsWith('/');
  const canSend = Boolean(connected && snapshot?.loaded && !snapshot.configuring && !attaching && (trimmedDraft || hasAttachments));
  const canSteerNow = Boolean(snapshot?.busy && !snapshot.queue.length && !isSlash && !images.length);
  const matches = useMemo(() => allMessages.filter(item => item.text && (!find.trim()
    ? item.role === 'user' : item.text.toLocaleLowerCase().includes(find.trim().toLocaleLowerCase()))), [allMessages, find]);
  const slash = /^\/([\w:/.-]*)$/.exec(draft.text)?.[1];
  const clientSlashCommands = useMemo(() => [
    { name: 'copy', description: t('cmd.copy'), hint: '' },
    { name: 'side', description: t('sideChat.command'), hint: '' },
    ...(relative !== null ? [{ name: 'mention', description: t('cmd.mention'), hint: '' }] : []),
    { name: 'skills', description: t('cmd.skills'), hint: '' },
    ...(snapshot?.supportsFork ? [{ name: 'fork', description: t('cmd.fork'), hint: '' }] : []),
  ], [t, relative, snapshot?.supportsFork]);
  const agentCommands = snapshot?.commands ?? [];
  const allCommands = useMemo(() => {
    const seen = new Set(agentCommands.map(c => c.name));
    return [...agentCommands, ...clientSlashCommands.filter(c => !seen.has(c.name))];
  }, [agentCommands, clientSlashCommands]);
  const commands = slash === undefined ? [] : allCommands
    .filter(command => command.name.startsWith(slash)).slice(0, 8);
  const goalAvailable = agentCommands.some(command => command.name === 'goal');
  const goal = snapshot?.goal;
  const commandReady = Boolean(connected && snapshot?.loaded && !snapshot.busy && !snapshot.queue.length && !snapshot.configuring && !working);

  const openGoalEditor = useCallback(() => {
    setGoalDraft(goal?.objective ?? '');
    setGoalBudgetDraft(goal?.budgetTokens ? String(goal.budgetTokens) : '');
  }, [goal?.objective, goal?.budgetTokens]);

  const goalBaseRef = useRef<{ elapsed: number; at: number }>({ elapsed: 0, at: Date.now() });
  useEffect(() => {
    goalBaseRef.current = { elapsed: snapshot?.goalElapsedMs ?? 0, at: Date.now() };
  }, [snapshot?.goalElapsedMs, snapshot?.goalStartedAt]);

  useEffect(() => {
    if (!isCurrent || goal?.status !== 'active' || !snapshot?.goalStartedAt) return;
    setGoalTick(Date.now());
    const timer = window.setInterval(() => setGoalTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isCurrent, goal?.status, snapshot?.goalStartedAt]);

  const liveGoalElapsedMs = goal?.status === 'active' && snapshot?.goalStartedAt
    ? goalBaseRef.current.elapsed + Math.max(0, goalTick - goalBaseRef.current.at)
    : (snapshot?.goalElapsedMs ?? 0);

  const openSideChat = useCallback((prompt?: string, quote?: string) => {
    setFiles(false);
    setSideRequest({ id: ++sideRequestId.current, prompt, quote });
  }, []);

  const handleCopyPrompt = useCallback((text: string) => {
    void copyToClipboard(text).then(ok => { if (ok) setNotice(t('copy.done')); });
  }, [t]);

  const handleOpenEditRerun = useCallback((target: { id: string; text: string }) => {
    setEditRerunError(null);
    setEditRerunTarget(target);
  }, []);

  const submitEditRerun = useCallback(async (mode: 'replace' | 'fork' = 'replace') => {
    if (!editRerunTarget || editRerunBusy) return;
    const prompt = editRerunTarget.text.trim();
    if (!prompt) return;
    setEditRerunBusy(true);
    setEditRerunError(null);
    try {
      const created = await agyRequest<AgySnapshot>(agySessionPath(id, 'edit-rerun'), {
        messageId: editRerunTarget.id,
        prompt,
        mode,
      });
      if (mode === 'replace') {
        let finalCreated = created;
        // Fallback when running against pre-restart backend that hasn't implemented server-side replace yet
        if (!created.replacedSessionId && !snapshot?.busy) {
          const metaPatch: Record<string, unknown> = {};
          const origTitle = snapshot?.web?.title || snapshot?.title;
          if (origTitle && origTitle !== created.web?.title) metaPatch.title = origTitle;
          if (snapshot?.web?.pinned) metaPatch.pinned = true;
          if (snapshot?.web?.attentionLabel) metaPatch.attentionLabel = snapshot.web.attentionLabel;
          if (Object.keys(metaPatch).length) {
            try {
              const updated = await agyRequest<AgySnapshot>(agySessionPath(created.sessionId, 'metadata'), metaPatch);
              if (updated?.sessionId) finalCreated = updated;
            } catch { /* best effort */ }
          }
          await agyRequest(agySessionPath(id, 'delete'), {}).catch(() => {});
        }
        forgetAgySnapshot(id);
        try { sessionStorage.removeItem(draftKey); } catch { /* unavailable storage */ }
        setEditRerunTarget(null);
        if (onReplaced) onReplaced(id, finalCreated);
        else onForked?.(finalCreated);
      } else {
        setEditRerunTarget(null);
        onForked?.(created);
      }
    } catch (cause) {
      setEditRerunError(cause);
    } finally {
      setEditRerunBusy(false);
    }
  }, [editRerunTarget, editRerunBusy, id, draftKey, snapshot?.busy, snapshot?.title, snapshot?.web?.title, snapshot?.web?.pinned, snapshot?.web?.attentionLabel, onForked, onReplaced]);

  useEffect(() => {
    if (!isCurrent) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'KeyS' || !event.altKey || !(event.ctrlKey || event.metaKey) || event.shiftKey ||
          event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      if (!event.repeat) openSideChat();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openSideChat, isCurrent]);

  const outlineCache = useRef<{ sig: string; items: OutlineRailItem[] }>({ sig: '', items: [] });
  const outlineItems = useMemo(() => {
    const msgs = allMessages;
    let userCount = 0;
    let lastUserId = '';
    for (let i = 0; i < msgs.length; i++) {
      if (msgs[i]!.role === 'user') { userCount++; lastUserId = msgs[i]!.id; }
    }
    const sig = `${handoffMessages.length}:${msgs.length}:${userCount}:${lastUserId}:${snapshot?.busy ? '1' : '0'}`;
    if (outlineCache.current.sig === sig) return outlineCache.current.items;
    const items: OutlineRailItem[] = [];
    for (let i = 0; i < msgs.length; i++) {
      const message = msgs[i]!;
      if (message.role === 'user') {
        const entryId = i + 1;
        items.push({ key: message.id, entryId, firstId: entryId, lastId: entryId, kind: 'prompt',
          prompt: message.text?.trim().slice(0, 160) || t('agy.imageAttachment'), response: '', createdAt: message.timestamp ?? null });
      } else if (message.role === 'assistant' && message.text) {
        if (!items.length) {
          const entryId = i + 1;
          items.push({ key: message.id, entryId, firstId: entryId, lastId: entryId, kind: 'prompt',
            prompt: message.text.trim().slice(0, 160), response: message.text.slice(0, 300), createdAt: message.timestamp ?? null });
        } else {
          items[items.length - 1]!.response = message.text.slice(0, 300);
        }
      }
    }
    outlineCache.current = { sig, items };
    return items;
  }, [allMessages, handoffMessages.length, snapshot?.busy, t]);

  const hasSubagentHint = useMemo(() => {
    for (const m of snapshot?.messages ?? []) {
      if (m.role !== 'tool' || !m.tool) continue;
      if (/invoke_subagent|subagent/i.test(m.tool.title || '')) return true;
      const input = m.tool.input as Record<string, unknown> | null | undefined;
      if (input && typeof input === 'object' && ('TypeName' in input || 'Role' in input || 'typeName' in input)) return true;
    }
    return false;
  }, [snapshot?.messages]);

  const jumpToMessageIndex = useCallback((index: number, messageId: string) => {
    const total = allMessages.length;
    const needed = total - index;
    follow.current = false;
    setShowLatest(true);
    if (needed > visibleLimit) {
      prependScrollHeight.current = null;
      setVisibleLimit(needed + 20);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const node = messageNodes.current.get(messageId) ?? null;
          node?.scrollIntoView({ block: 'start' });
          flashReadingTarget(node);
        });
      });
    } else {
      const node = messageNodes.current.get(messageId) ?? null;
      node?.scrollIntoView({ block: 'start' });
      flashReadingTarget(node);
    }
  }, [allMessages.length, visibleLimit]);

  useEffect(() => {
    try {
      if (draft.text || draft.paths.length || draft.skills.length) sessionStorage.setItem(draftKey, JSON.stringify(draft));
      else sessionStorage.removeItem(draftKey);
    } catch { /* unavailable storage */ }
  }, [draft, draftKey]);

  useLayoutEffect(() => {
    if (prependScrollHeight.current === null) return;
    const el = transcript.current;
    const prevHeight = prependScrollHeight.current;
    prependScrollHeight.current = null;
    if (el) el.scrollTop += el.scrollHeight - prevHeight;
  }, [visibleLimit]);

  const loadOlderMessages = useCallback(() => {
    const el = transcript.current;
    if (el) prependScrollHeight.current = el.scrollHeight;
    follow.current = false;
    setVisibleLimit(prev => prev + WINDOW_STEP);
  }, []);

  useEffect(() => {
    if (!isCurrent || !follow.current) return;
    const frame = requestAnimationFrame(() => {
      const element = transcript.current;
      if (element && follow.current) element.scrollTop = element.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [snapshot?.revision, isCurrent]);

  const perform = useCallback(async (name: string, body: unknown = {}) => {
    setWorking(true);
    setLocalError(null);
    setNotice(null);
    try {
      await action(name, body);
      return true;
    } catch (cause) {
      setLocalError(cause);
      return false;
    } finally {
      setWorking(false);
    }
  }, [action]);

  const forkSession = useCallback(async () => {
    setWorking(true);
    setLocalError(null);
    try {
      const created = await agyRequest<AgySnapshot>(agySessionPath(id, 'fork'), {});
      onForked?.(created);
    } catch (cause) {
      setLocalError(cause);
    } finally {
      setWorking(false);
    }
  }, [id, onForked]);

  function copyLastResponse() {
    const last = [...(snapshot?.messages ?? [])].reverse().find(m => m.role === 'assistant' && m.text?.trim());
    if (!last?.text) {
      setNotice(t('copy.nothing'));
      return;
    }
    void navigator.clipboard?.writeText(last.text).then(() => setNotice(t('copy.done')));
  }

  async function send(mode: 'auto' | 'queue' = 'auto') {
    if (!canSend || !snapshot || sendingRef.current) return;
    const trimmed = draft.text.trim();
    const clearDraftNow = (next: Draft = emptyDraft) => {
      setDraft(next);
      try {
        if (next.text || next.paths.length || next.skills.length) sessionStorage.setItem(draftKey, JSON.stringify(next));
        else sessionStorage.removeItem(draftKey);
      } catch { /* unavailable storage */ }
    };
    if (trimmed === '/copy') {
      clearDraftNow({ ...draft, text: '' });
      copyLastResponse();
      return;
    }
    if (trimmed === '/side' || trimmed.startsWith('/side ')) {
      const prompt = trimmed.slice('/side'.length).trim() || undefined;
      clearDraftNow({ ...draft, text: '' });
      openSideChat(prompt);
      return;
    }
    if (trimmed === '/mention' && relative !== null) {
      clearDraftNow({ ...draft, text: '' });
      setComposerDialog('mention');
      return;
    }
    if (trimmed === '/skills') {
      clearDraftNow({ ...draft, text: '' });
      setComposerDialog('skills');
      return;
    }
    if (trimmed === '/fork' && snapshot.supportsFork) {
      clearDraftNow({ ...draft, text: '' });
      void forkSession();
      return;
    }
    if (goalAvailable && (trimmed === '/goal' || trimmed.startsWith('/goal '))) {
      const arg = trimmed.slice('/goal'.length).trim();
      clearDraftNow({ ...draft, text: '' });
      if (!arg) {
        openGoalEditor();
        return;
      }
      const lower = arg.toLowerCase();
      if (lower === 'pause') {
        if (goal) void perform('goal', { action: 'pause' });
        else setNotice(t('goal.none'));
        return;
      }
      if (lower === 'resume') {
        if (goal) void perform('goal', { action: 'resume' });
        else setNotice(t('goal.none'));
        return;
      }
      if (lower === 'clear' || lower === 'delete') {
        if (goal) setDeletingGoal(true);
        else setNotice(t('goal.none'));
        return;
      }
      if (!snapshot.busy) {
        void perform('goal', { action: 'set', objective: arg, startNow: true });
        return;
      }
    }
    const skillPrefix = draft.skills.map(s => `[Skill: ${s}]`).join(' ');
    const pathBlock = draft.paths.map(path => '@' + path).join('\n');
    const prompt = [skillPrefix, trimmed, pathBlock].filter(Boolean).join('\n\n');
    const willSteer = mode !== 'queue' && canSteerNow;
    const willQueue = !willSteer && (mode === 'queue' || Boolean(snapshot.busy || snapshot.queue.length));
    const prevDraft = draft;
    const prevImages = images;
    sendingRef.current = true;
    // Optimistic synchronous clear (state + sessionStorage) + instant user bubble
    clearDraftNow(emptyDraft);
    setImages([]);
    setLocalError(null);
    setNotice(null);
    let optimisticId: string | null = null;
    if (!willQueue) {
      follow.current = true;
      optimisticId = appendOptimistic(prompt);
    }
    try {
      await action('prompt', {
        prompt,
        images: prevImages.map(({ mimeType, data }) => ({ mimeType, data })),
        enqueue: willQueue,
        steer: willSteer,
      });
      mobileComposer.collapseAfterSend();
    } catch (cause) {
      if (optimisticId) rollbackOptimistic(optimisticId);
      setLocalError(cause);
      // Only restore previous draft if user hasn't started typing a new one
      setDraft(cur => (cur.text || cur.paths.length || cur.skills.length) ? cur : prevDraft);
      setImages(cur => cur.length ? cur : prevImages);
    } finally {
      sendingRef.current = false;
    }
  }

  async function submitGoal(event?: FormEvent, startNow = false) {
    event?.preventDefault();
    if (goalDraft === null || !goalDraft.trim() || !snapshot) return;
    const objective = goalDraft.trim();
    const parsedBudget = goalBudgetDraft.trim() ? Math.floor(Number(goalBudgetDraft.trim())) : null;
    const budgetTokens = parsedBudget && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null;
    const isRunningActive = Boolean(snapshot.busy && goal?.status === 'active');
    const body = isRunningActive
      ? { action: 'update', objective, budgetTokens }
      : goal
        ? (startNow
            ? { action: 'resume', objective, budgetTokens }
            : { action: 'update', objective, budgetTokens, paused: true })
        : { action: 'set', objective, budgetTokens, startNow, paused: !startNow };
    const ok = await perform('goal', body);
    if (ok) setGoalDraft(null);
  }

  function draftCommand(name: string) {
    if (name === 'copy') { copyLastResponse(); return; }
    if (name === 'side') { openSideChat(); return; }
    if (name === 'mention' && relative !== null) { setComposerDialog('mention'); return; }
    if (name === 'skills') { setComposerDialog('skills'); return; }
    if (name === 'fork' && snapshot?.supportsFork) { void forkSession(); return; }
    if (name === 'goal') { openGoalEditor(); return; }
    setDraft(old => ({ ...old, text: '/' + name + ' ' }));
    textarea.current?.focus();
  }

  function attachPath(path: string) {
    setDraft(old => old.paths.includes(path) ? old : { ...old, paths: [...old.paths, path] });
    setComposerReveal(n => n + 1);
  }

  function addSkill(skill: AgySkillInfo) {
    setDraft(old => old.skills.includes(skill.name) ? old : { ...old, skills: [...old.skills, skill.name] });
    textarea.current?.focus();
  }

  async function attach(filesToAttach: File[]) {
    if (attaching || working || !filesToAttach.length) return;
    setAttaching(true);
    setLocalError(null);
    try {
      const nativeImages = filesToAttach.filter(file => imagesAllowed && imageTypes.has(file.type));
      const workspaceFiles = filesToAttach.filter(file => !(imagesAllowed && imageTypes.has(file.type)));
      if (nativeImages.length + images.length > 4 || [...nativeImages, ...images].reduce((total, file) => total + file.size, 0) > imageLimit)
        throw new ApiFailure(413, 'file_too_large', t('agy.imageLimit'));
      if (workspaceFiles.length && relative === null) throw new ApiFailure(403, 'path_outside_workspace', t('agy.workspaceUnavailable'));
      if (workspaceFiles.length + draft.paths.length > 20) throw new ApiFailure(400, 'too_many_attachments', t('agy.fileLimit'));
      const nextImages = await Promise.all(nativeImages.map(imageInput));
      if (workspaceFiles.length && relative !== null) {
        const saved = await uploadFiles([relative, 'uploads'].filter(Boolean).join('/'), workspaceFiles);
        for (const file of saved.files) attachPath(file.path);
      }
      if (nextImages.length) setImages(old => [...old, ...nextImages]);
    } catch (cause) { setLocalError(cause); }
    finally { setAttaching(false); }
  }

  function pickAttachments(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    void attach(picked);
  }

  function exportConversation() {
    const body = allMessages.map(item => {
      if (item.role === 'user') return '## ' + t('search.user') + '\n\n' + (item.text ?? '');
      if (item.role === 'assistant') return '## Antigravity\n\n' + (item.text ?? '');
      if (item.role === 'plan') return '## ' + t('composer.plan') + '\n\n' + (item.text ?? '');
      if (item.role === 'tool') return '- ' + item.tool?.title + (item.tool?.status ? ' (' + item.tool.status + ')' : '');
      return '';
    }).filter(Boolean);
    downloadText(title.replace(/[^\p{L}\p{N}._ -]/gu, '-').slice(0, 100) + '.md', ['# ' + title, ...body].join('\n\n'));
  }

  const finalOutputCopy = useMemo(() => buildFinalOutputCopyMap(allMessages), [allMessages]);
  const hiddenCount = Math.max(0, allMessages.length - visibleLimit);
  const hiddenCountRef = useRef(hiddenCount);
  hiddenCountRef.current = hiddenCount;
  // Memoize windowed transcript list independently from composer `draft` so typing is 60fps
  const renderedMessages = useMemo(() => {
    const start = Math.max(0, allMessages.length - visibleLimit);
    const handoffBoundary = handoffMessages.length;
    const blocks = groupAgyMessages(allMessages.slice(start), start, handoffBoundary);
    return blocks.map((block, blockIdx) => {
      if (block.kind === 'process') {
        const firstId = block.items[0]!.id;
        const isLiveTail = Boolean(snapshot?.busy) && blockIdx === blocks.length - 1;
        return <div className="transcript-entry agy-process-entry" key={`process-${firstId}`}>
          {block.showDivider ? (
            <div className="agy-handoff-divider" role="separator">
              <span>{t('agy.handoff.divider', { count: handoffBoundary })}</span>
            </div>
          ) : null}
          <AgyProcessGroup sessionId={id} blockId={firstId} items={block.items} isLiveTail={isLiveTail} />
        </div>;
      }
      const { item, index, showDivider } = block;
      const isOutlineTarget = item.role === 'user' || (index === 0 && item.role === 'assistant');
      return <article className="transcript-entry" key={item.id}
        data-outline-entry={isOutlineTarget ? index + 1 : undefined}
        data-outline-key={isOutlineTarget ? item.id : undefined}
        ref={element => {
          if (element) messageNodes.current.set(item.id, element);
          else messageNodes.current.delete(item.id);
        }}>
        {showDivider ? (
          <div className="agy-handoff-divider" role="separator">
            <span>{t('agy.handoff.divider', { count: handoffBoundary })}</span>
          </div>
        ) : null}
        <ConversationMessage item={item} sessionId={id} sessionTitle={title} root={root} folder={relative}
          copyOutputText={finalOutputCopy.get(item.id)}
          onCopy={handleCopyPrompt} onEditRerun={handleOpenEditRerun} />
      </article>;
    });
  }, [allMessages, handoffMessages.length, snapshot?.busy, finalOutputCopy, visibleLimit, id, title, root, relative, handleCopyPrompt, handleOpenEditRerun, t]);

  const liveStatusText = useMemo(
    () => (snapshot?.busy ? latestAgyLiveStatus(snapshot.messages) : ''),
    [snapshot?.busy, snapshot?.messages],
  );

  const navigatorTurns = useMemo<ReadingTurnItem[]>(() => outlineItems.map((item, idx) => ({
    key: item.key,
    index: idx,
    prompt: item.prompt || t('outline.automatic'),
    response: item.response,
    createdAt: item.createdAt,
    onJump: () => {
      const msgIdx = item.entryId - 1;
      const message = allMessages[msgIdx];
      if (message) jumpToMessageIndex(msgIdx, message.id);
    },
  })), [outlineItems, allMessages, jumpToMessageIndex, t]);

  const composerOptions = snapshot?.configOptions.filter(option => option.type === 'select' && Array.isArray(option.options)) ?? [];
  const canStopExecution = Boolean(snapshot?.busy || goal?.status === 'active');
  const pendingQuestion = useMemo(
    () => findPendingAgyQuestion(snapshot?.messages ?? [], Boolean(snapshot?.busy)),
    [snapshot?.messages, snapshot?.busy],
  );
  const agyCollapsed = mobileComposer.collapsed && !(snapshot?.permissions.length);
  const primaryLabel = canSteerNow ? t('agy.steerSend') : (snapshot?.busy || snapshot?.queue.length) ? t('composer.queue') : t('composer.send');

  return <>
    <section className="main agy-session">
      <header className="session-head">
        <button type="button" className="btn ghost icon small" title={t('sessions.showSidebar')}
          aria-label={t('sessions.showSidebar')} onClick={toggleSidebar}><Icon name="panelLeft" /></button>
        <div className="titles">
          <h2 title={title}>{title}</h2>
          {snapshot ? <div className="folder"><Icon name="folder" size={14} />
            <span className="session-workdir" title={snapshot.cwd}>{project ? project.name : snapshot.cwd}</span></div> : null}
        </div>
        {snapshot ? <div className="session-header-actions">
          <ReadingNavigatorButton scroller={transcript} sessionKey={agySessionKey} turns={navigatorTurns}
            open={navigatorOpen} onOpenChange={setNavigatorOpen}
            onOpenLibrary={() => setLibraryOpen(true)} />
          <ReadingStudioButton onOpenLibrary={() => setLibraryOpen(true)} />
          <button type="button" className="btn ghost icon small hide-mobile" title={t('outline.title')} aria-label={t('outline.title')}
            aria-pressed={outline} onClick={() => setOutline(value => !value)}><Icon name="search" /></button>
          <AgySubagentsButton sessionId={id} running={snapshot.busy} root={root} folder={relative}
            active={subscribed} hasHint={hasSubagentHint} />
          <button type="button" className="btn small" title={t('hub.launch.button')} aria-label={t('hub.launch.button')}
            onClick={() => setLaunchCollabOpen(true)}>
            <Icon name="layers" size={15} />
            <span className="hide-mobile">{t('hub.launch.button')}</span>
          </button>
          <button type="button" className="btn small" title={t('sideChat.title')} aria-label={t('sideChat.title')}
            aria-expanded={Boolean(sideRequest)}
            onClick={() => sideRequest ? setSideRequest(null) : openSideChat()}>
            <Icon name="message" size={15} />
            <span className="hide-mobile">{t('sideChat.title')}</span>
          </button>
          {relative !== null ? <button type="button" className="btn small" title={t('session.files')}
            aria-label={t('session.files')} aria-pressed={files && !sideRequest}
            onClick={() => { setFiles(value => Boolean(sideRequest) || !value); setSideRequest(null); }}>
            <Icon name="panel" size={15} />
            <span className="hide-mobile">{t('session.files')}</span>
          </button> : null}
          <button type="button" className="btn ghost icon small" title={t('session.actions')} aria-label={t('session.actions')}
            onClick={() => setActions(true)}><Icon name="more" /></button>
        </div> : null}
      </header>
      {notice ? (
        <div className="banners">
          <div className="alert" role="status">
            <Icon name="check" />
            <div className="alert-body">{notice}</div>
            <button type="button" className="btn ghost icon small alert-close" onClick={() => setNotice(null)} aria-label={t('common.close')} title={t('common.close')}>
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>
      ) : null}
      {outline ? <div className="agy-outline">
        <input type="search" aria-label={t('search.messages')} placeholder={t('search.messages')} value={find}
          onChange={event => setFind(event.target.value)} />
        <div>{matches.map(item => <button key={item.id} type="button" className="btn ghost small" title={item.text}
          onClick={() => {
            const idx = allMessages.findIndex(m => m.id === item.id);
            if (idx >= 0) jumpToMessageIndex(idx, item.id);
          }}>
          {item.text!.trim().slice(0, 140)}
        </button>)}</div>
      </div> : null}
      <div className={`transcript-area agy-transcript-area${agyCollapsed ? ' mobile-composer-reading' : ''}`}>
        <ReadingProgressBar barRef={progressBarRef} />
        <div className="transcript" ref={transcript} onScroll={event => {
          const element = event.currentTarget;
          if (scrollFrameRef.current) return;
          scrollFrameRef.current = requestAnimationFrame(() => {
            scrollFrameRef.current = 0;
            const atBottom = element.scrollHeight - element.clientHeight - element.scrollTop < 72;
            if (atBottom) smoothJumpUntilRef.current = 0;
            if (Date.now() < smoothJumpUntilRef.current) return;
            follow.current = atBottom;
            const nextShow = !atBottom && element.scrollHeight > element.clientHeight + 120;
            if (showLatestRef.current !== nextShow) {
              showLatestRef.current = nextShow;
              setShowLatest(nextShow);
            }
            if (!atBottom && element.scrollTop < 260 && hiddenCountRef.current > 0) {
              const now = Date.now();
              if (now - autoLoadAtRef.current > 260) {
                autoLoadAtRef.current = now;
                loadOlderMessages();
              }
            }
          });
        }}>
          <div className="transcript-inner">
            {error ? <>
              <ErrorAlert error={error} />
              {error instanceof ApiFailure && error.code === 'session_not_found'
                ? <a className="btn" href="/agy">{t('sessions.title')}</a>
                : <button type="button" className="btn" onClick={retry}>{t('common.retry')}</button>}
            </> : null}
            {!snapshot && !error ? <Spinner label={t('common.loading')} /> : null}
            {snapshot?.handoff && handoffError && !handoffMessages.length ? <CodexHandoffHistory id={id} info={snapshot.handoff} /> : null}
            {snapshot?.handoff?.truncated && hiddenCount === 0 ? <p className="hint">{t('agy.handoff.truncated')}</p> : null}
            {snapshot?.handoff?.pending ? <p className="hint">{t('agy.handoff.pending')}</p> : null}
            {hiddenCount > 0 ? <div className="agy-load-older">
              <button type="button" className="btn small" onClick={loadOlderMessages}>
                {t('session.loadOlder')} ({hiddenCount})
              </button>
            </div> : null}
            {snapshot && !snapshot.handoff && !allMessages.length && !error ? <p className="empty">{t('agy.emptyTranscript')}</p> : null}
            {renderedMessages}
            {snapshot?.error ? <p className="alert error" role="alert">{snapshot.error}</p> : null}
            {snapshot?.busy ? (
              liveStatusText ? (
                <div className="working live-reasoning-status" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <span className="live-reasoning-text" title={liveStatusText}>{liveStatusText}</span>
                </div>
              ) : <Spinner label={t('sessions.running')} />
            ) : null}
          </div>
        </div>
        {isCurrent ? <ConversationOutlineRail blocks={outlineItems} revision={outlineItems.length} scroller={transcript}
          onOpenFullNavigator={() => setNavigatorOpen(true)}
          onJump={entryId => {
            const idx = entryId - 1;
            const message = allMessages[idx];
            if (message) jumpToMessageIndex(idx, message.id);
          }} /> : null}
        {showLatest ? <LatestMessagesButton onClick={() => {
          const element = transcript.current;
          if (element) {
            follow.current = true;
            showLatestRef.current = false;
            setShowLatest(false);
            const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            const dist = Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
            if (!reduceMotion && dist > 0 && dist < 2400 && typeof element.scrollTo === 'function') {
              smoothJumpUntilRef.current = Date.now() + 1000;
              element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
            } else {
              smoothJumpUntilRef.current = 0;
              element.scrollTop = element.scrollHeight;
            }
          }
        }} /> : null}
        {snapshot ? <AskInSideChat transcript={transcript} onAsk={quote => openSideChat(undefined, quote)}
          highlightContext={{ sessionKey: agySessionKey, app: 'agy', sessionId: id, sessionTitle: title }} /> : null}
        {snapshot && agyCollapsed ? (
          <MobileComposerPill
            dockRef={mobileComposer.dockRef}
            onOpen={() => mobileComposer.openComposer(true)}
            draftPreview={draft.text}
            attachmentCount={images.length + draft.paths.length + draft.skills.length}
            running={snapshot.busy}
            canStop={canStopExecution}
            stopDisabled={!connected || working || snapshot.cancelling}
            onStop={() => void perform('cancel')}
          />
        ) : null}
      </div>
      {snapshot ? <div className={`composer${agyCollapsed ? ' mobile-composer-collapsed' : ''}`}>
        <div className="composer-inner">
          {subscribed && !connected && !error ? <Spinner label={t('agy.reconnecting')} /> : null}
          <ErrorAlert error={localError} />
          {goal ? <div className={`goal-bar agy-goal-bar status-${goal.status}`} role="group" aria-label={t('agy.goalMode')}>
            <Icon name="target" size={16} />
            <div className="goal-bar-info" onClick={openGoalEditor} style={{ cursor: 'pointer' }}>
              <strong>{t(`agy.goalStatus.${goal.status}`)}</strong>
              <span className="goal-bar-objective" title={goal.objective}>{goal.objective}</span>
              {liveGoalElapsedMs > 1000 ? <span className="goal-bar-time">· {fmtDuration(t, liveGoalElapsedMs)}</span> : null}
              {(snapshot.goalTurns ?? 0) > 1 ? <span className="goal-bar-time">· {t('agy.goalTurns', { turns: snapshot.goalTurns! })}</span> : null}
            </div>
            <div className="goal-bar-actions">
              <button type="button" className="btn ghost icon small" title={t('goal.delete')} aria-label={t('goal.delete')}
                disabled={!connected || working} onClick={() => setDeletingGoal(true)}>
                <Icon name="trash" size={16} />
              </button>
              {goal.status === 'active' ? <button type="button" className="btn ghost icon small" title={t('goal.pause')} aria-label={t('goal.pause')}
                disabled={!connected || working || snapshot.cancelling} onClick={() => void perform('goal', { action: 'pause' })}>
                <Icon name="pauseCircle" size={17} />
              </button> : <button type="button" className="btn ghost icon small" title={t('goal.resume')} aria-label={t('goal.resume')}
                disabled={!connected || working || snapshot.busy} onClick={() => void perform('goal', { action: 'resume' })}>
                <Icon name="playCircle" size={17} />
              </button>}
              <button type="button" className="btn ghost icon small" title={t('goal.edit')} aria-label={t('goal.edit')}
                disabled={!connected || working} onClick={openGoalEditor}>
                <Icon name="edit" size={16} />
              </button>
            </div>
          </div> : null}
          {snapshot.activeCommand === 'compact' && snapshot.busy ? <div className="alert agy-command-status" role="status">
            <Spinner /><span>{t('agy.compacting')}</span>
          </div> : null}
          {snapshot.permissions.map(permission => <div className="alert warn agy-approval" key={permission.id}>
            <strong>{permission.tool.title}</strong>
            <ToolDetails tool={permission.tool} />
            <div className="composer-bar">{permission.options.map(option => <button type="button" className="btn"
              key={option.optionId} disabled={!connected || working || snapshot.cancelling}
              onClick={() => void perform('permission', { requestId: permission.id, optionId: option.optionId })}>
              {option.name}</button>)}</div>
          </div>)}
          {pendingQuestion ? (
            <AgyQuestionCard
              sessionId={id}
              pending={pendingQuestion}
              disabled={!connected || working || Boolean(snapshot.busy)}
              onSubmit={answerText => perform('prompt', { prompt: answerText, images: [], enqueue: false, steer: false })}
            />
          ) : null}
          {snapshot.queue.length ? <section className={`agy-queue${agyQueueExpanded ? '' : ' is-collapsed'}`} aria-label={t('queue.title')}>
            <div className="queue-head">
              <button
                type="button"
                className="queue-toggle"
                aria-expanded={agyQueueExpanded}
                aria-label={t(agyQueueExpanded ? 'queue.collapse' : 'queue.expand')}
                title={t(agyQueueExpanded ? 'queue.collapse' : 'queue.expand')}
                onClick={() => setQueueExpandedPref(!agyQueueExpanded)}
              >
                <Icon name="layers" size={14} />
                <span>{t(snapshot.queuePaused ? 'queue.paused' : 'queue.title')}</span>
                <span className="queue-count">{snapshot.queue.length}</span>
                {!agyQueueExpanded ? <span className="queue-preview clip-text">{snapshot.queue[0]?.text || t('queue.attachmentsOnly')}</span> : null}
                <Icon name={agyQueueExpanded ? 'chevronDown' : 'chevronUp'} size={14} />
              </button>
              {snapshot.queuePaused ? <button type="button" className="btn small" disabled={!connected || working || snapshot.busy}
                onClick={() => void perform('queue', { action: 'resume' })}>{t('queue.resume')}</button> : null}
            </div>
            {agyQueueExpanded ? <div className="queue-items">
              {snapshot.queue.map((item, index) => <div className="agy-queue-item" key={item.id}>
                <span className="queue-index">{index + 1}</span>
                <span className="agy-queue-text" title={item.text}>{item.text || t('queue.attachmentsOnly')}{item.text && item.imageCount ? ` · ${item.imageCount}` : ''}</span>
                <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('agy.editQueued')}
                  onClick={() => setEditing(item)}><Icon name="edit" size={14} /></button>
                <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('queue.remove')}
                  onClick={() => void perform('queue', { action: 'remove', id: item.id })}><Icon name="x" size={14} /></button>
              </div>)}
            </div> : null}
          </section> : null}
          <form className="composer-card" onSubmit={event => { event.preventDefault(); void send('auto'); }}
            onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
            onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void attach(Array.from(event.dataTransfer.files)); } }}>
            <textarea ref={textarea} rows={2} enterKeyHint="send" value={draft.text} maxLength={200_000}
              placeholder={snapshot.busy ? t('agy.steerPlaceholder') : t('agy.prompt')}
              aria-label={snapshot.busy ? t('agy.steerPlaceholder') : t('agy.prompt')}
              onChange={event => setDraft(old => ({ ...old, text: event.target.value }))}
              onPaste={event => {
                if (event.clipboardData.files.length) { event.preventDefault(); void attach(Array.from(event.clipboardData.files)); }
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  event.preventDefault();
                  if (!event.repeat) void send('auto');
                }
              }} />
            {commands.length ? <div className="agy-commands">{commands.map(command => <button type="button"
              key={command.name} className="btn ghost small" title={[command.description, command.hint].filter(Boolean).join('\n')}
              onClick={() => draftCommand(command.name)}>/{command.name}</button>)}</div> : null}
            {draft.paths.length || images.length || draft.skills.length ? <div className="chips">
              {draft.skills.map(skill => <span className="chip" key={`skill:${skill}`}><Icon name="sparkle" size={14} /><span>{skill}</span>
                <button type="button" aria-label={t('composer.removeAttachment', { name: skill })}
                  onClick={() => setDraft(old => ({ ...old, skills: old.skills.filter(item => item !== skill) }))}><Icon name="x" size={14} /></button></span>)}
              {draft.paths.map(path => <span className="chip" key={path}><Icon name="at" size={14} /><span title={path}>{path.split('/').at(-1)}</span>
                <button type="button" aria-label={t('composer.removeAttachment', { name: path })}
                  onClick={() => setDraft(old => ({ ...old, paths: old.paths.filter(item => item !== path) }))}><Icon name="x" size={14} /></button></span>)}
              {images.map(image => <span className="chip" key={image.id}><Icon name="image" size={15} /><span>{image.name}</span>
                <button type="button" aria-label={t('composer.removeAttachment', { name: image.name })}
                  onClick={() => setImages(old => old.filter(item => item.id !== image.id))}><Icon name="x" size={14} /></button></span>)}
            </div> : null}
            <div className="composer-bar">
              <input type="file" hidden multiple ref={picker} accept={relative === null ? Array.from(imageTypes).join(',') : undefined}
                onChange={pickAttachments} />
              {relative !== null || imagesAllowed ? <button className="btn ghost icon small" type="button" disabled={attaching}
                title={t('composer.attach')} aria-label={t('composer.attach')} onClick={() => picker.current?.click()}><Icon name="clip" /></button> : null}
              <span className="agy-desktop-tools">
                <button type="button" className="btn ghost small" disabled={!snapshot.loaded}
                  title={t(projectRoot ? 'projects.skills' : 'composer.useSkill')} aria-label={t(projectRoot ? 'projects.skills' : 'composer.useSkill')}
                  onClick={() => setComposerDialog('skills')}>
                  <Icon name="sparkle" size={15} /><span className="hide-mobile">{t(projectRoot ? 'projects.skills' : 'composer.useSkill')}</span>
                </button>
                {relative !== null ? <button type="button" className="btn ghost icon small" title={t('composer.mentionFile')}
                  aria-label={t('composer.mentionFile')} onClick={() => setComposerDialog('mention')}>
                  <Icon name="at" size={15} />
                </button> : null}
                {allCommands.length ? <Menu label={t('agy.commands')} icon="terminal" items={allCommands.map(command => ({
                  label: '/' + command.name,
                  onSelect: () => draftCommand(command.name),
                }))} /> : null}
                {goalAvailable ? <button type="button" className="btn ghost small" aria-label={t('agy.goalMode')} title={t('agy.goalMode')}
                  disabled={!connected || !snapshot.loaded} onClick={openGoalEditor}>
                  <Icon name="target" size={15} /><span className="hide-mobile">{t('agy.goalMode')}</span>
                </button> : null}
              </span>
              <span className="agy-mobile-tools">
                <Menu label={t('composer.addContext')} icon="plus" items={[
                  { label: t(projectRoot ? 'projects.skills' : 'composer.useSkill'), icon: 'sparkle', disabled: !snapshot.loaded, onSelect: () => setComposerDialog('skills') },
                  ...(relative !== null ? [{ label: t('composer.mentionFile'), icon: 'at' as const, onSelect: () => setComposerDialog('mention') }] : []),
                  ...(goalAvailable ? [{ label: t('agy.goalMode'), icon: 'target' as const, disabled: !connected || !snapshot.loaded, onSelect: openGoalEditor }] : []),
                  ...allCommands.slice(0, 8).map(command => ({
                    label: '/' + command.name,
                    icon: 'terminal' as const,
                    onSelect: () => draftCommand(command.name),
                  })),
                ]} />
              </span>
              <AgyConfigPicker
                options={composerOptions}
                disabled={!connected || snapshot.busy || snapshot.configuring || working}
                onChange={(configId, value) => void perform('config', { configId, value })}
                footer={<div className="agy-mobile-security-slot"><AgySecurityPresetButton composer onGatewayError={onGatewayError} /></div>}
              />
              <span className="agy-desktop-tools"><AgySecurityPresetButton composer onGatewayError={onGatewayError} /></span>
              {snapshot.usage ? <ContextWindowMeter usage={{ usedTokens: snapshot.usage.used, maxTokens: snapshot.usage.size }} /> : null}
              {attaching ? <Spinner /> : null}
              <span className="spacer" />
              {snapshot.busy ? <button type="button" className="btn ghost small agy-queue-btn" disabled={!canSend || isSlash}
                title={t('composer.queueHint')} onClick={() => void send('queue')}>
                <Icon name="layers" size={14} /><span className="hide-mobile">{t('composer.queue')}</span>
              </button> : null}
              {canStopExecution ? <button className="stop-btn" type="button"
                title={t('composer.stop')} aria-label={t('composer.stop')}
                disabled={!connected || working || snapshot.cancelling} onClick={() => void perform('cancel')}>
                <Icon name="stop" size={16} />
              </button> : null}
              {!canStopExecution || canSend ? <button className={`send-btn${!canSteerNow && (snapshot.busy || snapshot.queue.length) ? ' queue' : ''}`}
                type="submit" disabled={!canSend} aria-label={primaryLabel} title={primaryLabel}>
                <Icon name="arrowUp" size={17} />
              </button> : null}
            </div>
          </form>
        </div>
      </div> : null}
    </section>
    {sideRequest && snapshot ? <AgySideChatPanel parentId={id} parentRunning={snapshot.busy} root={root} folder={relative}
      imagesAllowed={imagesAllowed} request={sideRequest} onClose={() => setSideRequest(null)} onGatewayError={onGatewayError} />
      : files && relative !== null ? <FilesPanel panelId={`agy-workspace-files-panel-${id}`} startPath={relative} workspaceRoot={root}
        onReference={(entry: FileEntry) => attachPath(entry.path)} onClose={() => setFiles(false)} /> : null}
    {launchCollabOpen && snapshot ? <LaunchCollabDialog source="agy" sessionId={id} defaultTitle={title}
      cwd={snapshot.cwd} projectName={project?.name || ''} workspaceRoot={root ?? ''}
      onClose={() => setLaunchCollabOpen(false)} /> : null}
    {composerDialog === 'mention' && relative !== null ? <AgyMentionDialog basePath={relative} onClose={() => setComposerDialog(null)}
      onPick={file => attachPath(file.path)} /> : null}
    {composerDialog === 'skills' && snapshot ? <AgySkillsDialog cwd={snapshot.cwd} projectRoot={projectRoot}
      onClose={() => setComposerDialog(null)} onPick={addSkill} /> : null}
    {actions && snapshot ? <Modal title={t('session.actions')} onClose={() => setActions(false)}>
      <div className="agy-session-actions">
        <button className="btn" type="button" onClick={() => { setActions(false); setRename(title); }}>{t('session.rename')}</button>
        <button className="btn" type="button" disabled={working} onClick={() => {
          setActions(false);
          void perform('metadata', { pinned: !snapshot.web?.pinned });
        }}>{t(snapshot.web?.pinned ? 'agy.unpin' : 'agy.pin')}</button>
        <button className="btn" type="button" disabled={working} onClick={() => {
          setActions(false);
          void perform('metadata', { archived: !snapshot.web?.archived });
        }}>{t(snapshot.web?.archived ? 'session.unarchive' : 'session.archive')}</button>
        {snapshot.supportsFork ? <button className="btn" type="button" disabled={working || snapshot.busy} onClick={() => {
          setActions(false);
          void forkSession();
        }}>{t('session.fork')}</button> : null}
        <button className="btn" type="button" disabled={!snapshot.messages.length} onClick={() => { setActions(false); copyLastResponse(); }}>{t('agy.copyLast')}</button>
        <button className="btn" type="button" disabled={!snapshot.messages.length} onClick={exportConversation}>{t('session.export')}</button>
        <button className="btn danger" type="button" disabled={!commandReady} onClick={() => {
          setActions(false);
          setDeleting(true);
        }}>{t('session.delete')}</button>
        {goalAvailable ? <button className="btn" type="button" disabled={!connected || !snapshot.loaded}
          onClick={() => { setActions(false); openGoalEditor(); }}>{t('session.goal')}</button> : null}
        {agentCommands.some(command => command.name === 'compact') ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); void perform('prompt', { prompt: '/compact' }); }}>{t('session.compact')}</button> : null}
      </div>
    </Modal> : null}
    <KnowledgeLibraryDialog open={libraryOpen} onClose={() => setLibraryOpen(false)} />
    {deleting ? <ConfirmDialog title={t('session.delete')} message={t('agy.deleteConfirm', { title })}
      confirmLabel={t('common.delete')} danger onClose={() => setDeleting(false)} onConfirm={async () => {
        await agyRequest(agySessionPath(id, 'delete'), {});
        forgetAgySnapshot(id);
        try { sessionStorage.removeItem(draftKey); } catch { /* unavailable storage */ }
        onDeleted(id);
      }} /> : null}
    {goalDraft !== null ? <Modal title={t(goal ? 'goal.edit' : 'goal.title')} className="goal-editor-dialog"
      closeOnBackdropClick={false} onClose={() => setGoalDraft(null)}
      footer={<>
        {goal ? <button type="button" className="btn danger" disabled={working}
          onClick={() => { setGoalDraft(null); setDeletingGoal(true); }}>
          {t('goal.delete')}
        </button> : null}
        <span className="spacer" />
        <button type="button" className="btn" disabled={working} onClick={() => setGoalDraft(null)}>{t('common.cancel')}</button>
        {snapshot?.busy && goal?.status === 'active' ? (
          <button type="submit" form={`agy-goal-form-${id}`} className="btn primary" disabled={working || !goalDraft.trim()}>
            {t('common.save')}
          </button>
        ) : <>
          <button type="submit" form={`agy-goal-form-${id}`} className="btn" disabled={working || !goalDraft.trim()}>
            {t('common.save')}
          </button>
          <button type="button" className="btn primary" disabled={working || Boolean(snapshot?.busy) || !goalDraft.trim()}
            title={snapshot?.busy ? t('agy.goalBusyResumeHint') : undefined}
            onClick={() => void submitGoal(undefined, true)}>
            {t(goal ? 'goal.resume' : 'agy.goalStart')}
          </button>
        </>}
      </>}>
      <p className="muted" style={{ marginTop: 0 }}>
        {t(snapshot?.busy && goal?.status === 'active'
          ? 'agy.goalEditRunningHint'
          : snapshot?.busy
            ? 'agy.goalBusyResumeHint'
            : 'agy.goalBody')}
      </p>
      {goal ? <p className="agy-goal-progress-line">
        <span className={`badge agy-goal-status-badge status-${goal.status}`}>{t(`agy.goalStatus.${goal.status}`)}</span>
        {liveGoalElapsedMs > 0 ? <span className="muted">{fmtDuration(t, liveGoalElapsedMs)}</span> : null}
        {(snapshot?.goalTurns ?? 0) > 0 ? <span className="muted">· {t('agy.goalTurns', { turns: snapshot!.goalTurns! })}</span> : null}
      </p> : null}
      <form id={`agy-goal-form-${id}`} onSubmit={event => void submitGoal(event, false)}
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (!working && goalDraft.trim()) void submitGoal(undefined, false);
          }
        }}>
        <div className="field goal-objective-field">
          <label htmlFor={`agy-goal-objective-${id}`}>{t('goal.objective')}</label>
          <textarea id={`agy-goal-objective-${id}`} className="agy-goal-textarea" rows={12}
            value={goalDraft} maxLength={MAX_GOAL_CHARS}
            onChange={event => setGoalDraft(event.target.value)} autoFocus />
          <div className="goal-objective-meta">
            <span className="muted">{t('goal.editorHint')}</span>
            <span className="muted">{t('goal.characterCount', { count: goalDraft.length, max: MAX_GOAL_CHARS })}</span>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`agy-goal-budget-${id}`}>{t('goal.budget')}</label>
          <input id={`agy-goal-budget-${id}`} type="number" min={1} value={goalBudgetDraft}
            onChange={event => setGoalBudgetDraft(event.target.value)} placeholder="200000" />
        </div>
        <ErrorAlert error={localError} />
      </form>
    </Modal> : null}
    {deletingGoal && goal ? <ConfirmDialog title={t('goal.delete')} message={t('goal.confirmDelete')}
      confirmLabel={t('goal.delete')} danger onClose={() => setDeletingGoal(false)}
      onConfirm={async () => {
        await perform('goal', { action: 'delete', stopIfRunning: true });
      }}>
      <p className="goal-delete-objective">{goal.objective}</p>
    </ConfirmDialog> : null}
    {rename !== null ? <Modal title={t('session.rename')} onClose={() => setRename(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        void perform('metadata', { title: rename.trim() }).then(ok => { if (ok) setRename(null); });
      }}>
        <input aria-label={t('session.rename')} value={rename} maxLength={200} onChange={event => setRename(event.target.value)} />
        <button className="btn primary" type="submit" disabled={working || !rename.trim()}>{t('common.save')}</button>
        <ErrorAlert error={localError} />
      </form>
    </Modal> : null}
    {editRerunTarget ? <Modal title={t('agy.editRerunTitle')} className="goal-editor-dialog"
      closeOnBackdropClick={!editRerunBusy} onClose={() => { if (!editRerunBusy) setEditRerunTarget(null); }}
      footer={<>
        <span className="spacer" />
        <button type="button" className="btn" disabled={editRerunBusy} onClick={() => setEditRerunTarget(null)}>{t('common.cancel')}</button>
        <button type="button" className="btn" disabled={editRerunBusy || !editRerunTarget.text.trim()}
          onClick={() => void submitEditRerun('fork')}>
          <Icon name="fork" size={15} />{t('agy.editRerunSubmit')}
        </button>
        <button type="submit" form={`agy-edit-rerun-form-${id}`} className="btn primary"
          disabled={editRerunBusy || Boolean(snapshot?.busy) || !editRerunTarget.text.trim()}>
          <Icon name="arrowUp" size={15} />{t('agy.editRerunReplace')}
        </button>
      </>}>
      <p className="muted" style={{ marginTop: 0 }}>{t('agy.editRerunHint')}</p>
      <form id={`agy-edit-rerun-form-${id}`} className="agy-form" onSubmit={event => {
        event.preventDefault();
        void submitEditRerun(snapshot?.busy ? 'fork' : 'replace');
      }} onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          void submitEditRerun(snapshot?.busy ? 'fork' : 'replace');
        }
      }}>
        <textarea aria-label={t('agy.editRerunTitle')} className="agy-goal-textarea" rows={8}
          value={editRerunTarget.text} maxLength={200_000} disabled={editRerunBusy} autoFocus
          onChange={event => setEditRerunTarget(prev => prev ? { ...prev, text: event.target.value } : prev)} />
        <ErrorAlert error={editRerunError} />
      </form>
    </Modal> : null}
    {editing ? <Modal title={t('agy.editQueued')} onClose={() => setEditing(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        void perform('queue', { action: 'edit', id: editing.id, text: editing.text }).then(ok => { if (ok) setEditing(null); });
      }}>
        <textarea aria-label={t('agy.editQueued')} value={editing.text} maxLength={200_000}
          onChange={event => setEditing({ ...editing, text: event.target.value })} />
        <button className="btn primary" type="submit" disabled={working || (!editing.text.trim() && !editing.imageCount)}>{t('common.save')}</button>
        <ErrorAlert error={localError} />
      </form>
    </Modal> : null}
  </>;
});
