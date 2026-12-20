import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { ApiFailure, uploadFiles } from '../../api';
import { copyToClipboard, registerCopyableMessage } from '../../clipboard';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { ReadableImage } from '../../components/ImageViewer';
import { MessageTime } from '../../components/MessageTime';
import { MobileComposerPill, useMobileComposer } from '../../components/MobileComposerDock';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { ContextWindowMeter } from '../console/ContextWindowMeter';
import { isProcessOpen, saveProcessOpen } from '../console/conversationViewState';
import { validTime } from '../console/messageTimes';
import '../console/sideChat.css';
import { AgyMentionDialog } from './AgyComposerDialogs';
import { AgyConfigPicker } from './AgyConfigPicker';
import { groupAgyMessages, latestAgyLiveStatus, summarizeAgyProcessGroup } from './agyProcess';
import { AGY_API, agyRequest, agySessionPath, type AgySession, type AgySnapshot } from './api';
import { CodexHandoffHistory } from './CodexHandoff';
import { forgetAgySnapshot, useAgySession } from './useAgySession';

interface SideImageInput { id: string; name: string; mimeType: string; data: string; size: number }
const sideImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const sideImageLimit = 6 * 1024 * 1024;

async function readSideImageInput(file: File): Promise<SideImageInput> {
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

const LOCAL_SIDECHAT_KEY = 'codexweb.agy.sideChatParents';
const SIDE_DRAFT_PREFIX = 'cc.agy.side-draft.';

function readAgySideDraft(sessionId: string): string {
  try {
    return sessionStorage.getItem(SIDE_DRAFT_PREFIX + sessionId) ?? '';
  } catch {
    return '';
  }
}

function saveAgySideDraft(sessionId: string, text: string) {
  try {
    if (text) sessionStorage.setItem(SIDE_DRAFT_PREFIX + sessionId, text);
    else sessionStorage.removeItem(SIDE_DRAFT_PREFIX + sessionId);
  } catch { /* ignore */ }
}

export function readLocalSideChatParents(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_SIDECHAT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && k && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function rememberLocalSideChatParent(sessionId: string, parentId: string) {
  try {
    const map = readLocalSideChatParents();
    map[sessionId] = parentId;
    localStorage.setItem(LOCAL_SIDECHAT_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

function forgetLocalSideChatParent(sessionId: string) {
  try {
    const map = readLocalSideChatParents();
    if (!(sessionId in map)) return;
    delete map[sessionId];
    localStorage.setItem(LOCAL_SIDECHAT_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

export interface AgySideChatRequest {
  id: number;
  prompt?: string;
  quote?: string;
}

function withQuote(question: string, quote?: string) {
  return quote ? quote.split(/\r?\n/).map(line => `> ${line}`).join('\n') + '\n\n' + question : question;
}

function buildSideFinalOutputMap(messages: AgySnapshot['messages']): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  while (i < messages.length) {
    let end = i + 1;
    while (end < messages.length && messages[end]!.role !== 'user') end++;
    let lastAssistant = -1;
    for (let j = end - 1; j >= i; j--) {
      const m = messages[j]!;
      if (m.role === 'assistant' && m.text?.trim()) {
        lastAssistant = j;
        break;
      }
    }
    if (lastAssistant >= 0) {
      const trailing: AgySnapshot['messages'] = [];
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
        map.set(last.id, trailing.reverse().map(m => m.text!.trim()).join('\n\n'));
      }
    }
    i = end;
  }
  return map;
}

const SideChatMessageItem = memo(function SideChatMessageItem({ item, sessionId, root, folder, copyOutputText, onCopy, onEditRerun }: {
  item: AgySnapshot['messages'][number];
  sessionId: string;
  root: string | null;
  folder: string | null;
  copyOutputText?: string;
  onCopy: (text: string) => void;
  onEditRerun: (target: { id: string; text: string }) => void;
}) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(item.role === 'plan');
  const [copied, setCopied] = useState(false);
  if (item.role === 'tool' && item.tool) {
    return <details className="agy-process">
      <summary><Icon name="terminal" size={14} />{item.tool.title} <small>{item.tool.status}</small></summary>
    </details>;
  }
  if (item.role === 'thinking' || item.role === 'plan') {
    return <details className="agy-process" open={item.role === 'plan' ? true : undefined}
      onToggle={event => setOpened(event.currentTarget.open)}>
      <summary><Icon name={item.role === 'plan' ? 'listCheck' : 'brain'} size={14} />{t(item.role === 'plan' ? 'composer.plan' : 'agy.thinking')}</summary>
      {opened ? <div className="agy-plain">{item.text}</div> : null}
    </details>;
  }
  const images = item.images?.map(image => {
    const url = AGY_API + agySessionPath(sessionId, 'image/' + image.id);
    return <ReadableImage key={image.id} source={{ url, name: t('agy.imageAttachment'), download: url }} />;
  });
  const stamp = item.timestamp && validTime(item.timestamp)
    ? <MessageTime stamp={{ at: item.timestamp, kind: item.role === 'user' ? 'started' : 'completed' }} /> : null;
  if (item.role === 'user') {
    const isOptimistic = item.id.startsWith('optimistic-');
    return <div className="msg-user-block agy-user">
      <div className="msg-user agy-plain">{item.text}{images}</div>
      <footer className="agy-message-footer">
        {item.text ? <>
          <button className="btn ghost icon small" type="button" title={t(copied ? 'common.copied' : 'agy.copyPrompt')}
            aria-label={t(copied ? 'common.copied' : 'agy.copyPrompt')} onClick={() => {
              onCopy(item.text!);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }}><Icon name={copied ? 'check' : 'copy'} size={14} /></button>
          {!isOptimistic ? <button className="btn ghost icon small" type="button" title={t('agy.editRerun')}
            aria-label={t('agy.editRerun')} onClick={() => onEditRerun({ id: item.id, text: item.text! })}>
            <Icon name="edit" size={14} />
          </button> : null}
        </> : null}
        {stamp}
      </footer>
    </div>;
  }
  return <div className="msg-agent" ref={el => registerCopyableMessage(el, copyOutputText)}>
    {item.text ? <ConversationMarkdown text={item.text} workspace={{ root, base: folder }} /> : null}
    {images}
    {copyOutputText || stamp ? <footer className="agy-message-footer">
      {copyOutputText ? <button className={`btn ghost small msg-copy-pill${copied ? ' copied' : ''}`} type="button" title={t(copied ? 'common.copied' : 'common.copy')}
        aria-label={t(copied ? 'common.copied' : 'common.copy')} onClick={() => {
          void copyToClipboard(copyOutputText).then(ok => {
            if (!ok) return;
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}><Icon name={copied ? 'check' : 'copy'} size={14} /><span>{t(copied ? 'common.copied' : 'common.copy')}</span></button> : null}
      {stamp}
    </footer> : null}
  </div>;
});

const SideChatProcessGroup = memo(function SideChatProcessGroup({ sessionId, blockId, items, isLiveTail }: {
  sessionId: string;
  blockId: string;
  items: AgySnapshot['messages'];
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
      {items.map(item => (
        <SideChatMessageItem key={item.id} item={item} sessionId={sessionId} root={null} folder={null}
          onCopy={() => undefined} onEditRerun={() => undefined} />
      ))}
    </div> : null}
  </details>;
});

function SideChatConversation({ parentId, sessionId, root, folder, imagesAllowed, initialPrompt, quote, onClearQuote, onUpdated, onReplaced, onForked, onGatewayError }: {
  parentId: string;
  sessionId: string;
  root: string | null;
  folder: string | null;
  imagesAllowed: boolean;
  initialPrompt?: string;
  quote?: string;
  onClearQuote: () => void;
  onUpdated: (snap: AgySnapshot) => void;
  onReplaced: (oldId: string, created: AgySnapshot) => void;
  onForked: (created: AgySnapshot) => void;
  onGatewayError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(() => initialPrompt || readAgySideDraft(sessionId));
  useEffect(() => {
    saveAgySideDraft(sessionId, text);
  }, [sessionId, text]);
  const [images, setImages] = useState<SideImageInput[]>([]);
  const [paths, setPaths] = useState<string[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState<unknown>(null);
  const [editRerunTarget, setEditRerunTarget] = useState<{ id: string; text: string } | null>(null);
  const [editRerunBusy, setEditRerunBusy] = useState(false);
  const [editRerunError, setEditRerunError] = useState<unknown>(null);
  const { snapshot, error, connected, action, appendOptimistic, rollbackOptimistic, retry } = useAgySession(sessionId, onUpdated, onGatewayError, true);
  const transcript = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const sendingRef = useRef(false);
  const [composerReveal, setComposerReveal] = useState(0);
  useAutoGrowTextarea(textarea, text, snapshot !== null);
  const agySideEmpty = Boolean(snapshot?.loaded && !snapshot.handoff && snapshot.messages.length === 0 && !snapshot.busy);
  const mobileComposer = useMobileComposer({
    sessionKey: `agy-side:${sessionId}`,
    loaded: Boolean(snapshot?.loaded),
    isEmpty: agySideEmpty || Boolean(quote),
    transcriptRef: transcript,
    textareaRef: textarea,
    revealSignal: (quote ? quote.length : 0) + composerReveal,
  });

  function attachPath(path: string) {
    setPaths(old => old.includes(path) ? old : [...old, path]);
    setComposerReveal(n => n + 1);
  }

  async function attach(filesToAttach: File[]) {
    if (attaching || working || !filesToAttach.length) return;
    setAttaching(true);
    setLocalError(null);
    try {
      const nativeImages = filesToAttach.filter(file => imagesAllowed && sideImageTypes.has(file.type));
      const workspaceFiles = filesToAttach.filter(file => !(imagesAllowed && sideImageTypes.has(file.type)));
      if (nativeImages.length + images.length > 4 || [...nativeImages, ...images].reduce((total, file) => total + file.size, 0) > sideImageLimit)
        throw new ApiFailure(413, 'file_too_large', t('agy.imageLimit'));
      if (workspaceFiles.length && folder === null) throw new ApiFailure(403, 'path_outside_workspace', t('agy.workspaceUnavailable'));
      if (workspaceFiles.length + paths.length > 20) throw new ApiFailure(400, 'too_many_attachments', t('agy.fileLimit'));
      const nextImages = await Promise.all(nativeImages.map(readSideImageInput));
      if (workspaceFiles.length && folder !== null) {
        const saved = await uploadFiles([folder, 'uploads'].filter(Boolean).join('/'), workspaceFiles);
        for (const file of saved.files) attachPath(file.path);
      }
      if (nextImages.length) {
        setImages(old => [...old, ...nextImages]);
        setComposerReveal(n => n + 1);
      }
    } catch (cause) {
      setLocalError(cause);
    } finally {
      setAttaching(false);
    }
  }

  function pickAttachments(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    void attach(picked);
  }

  useEffect(() => {
    if (initialPrompt) setText(initialPrompt);
  }, [initialPrompt]);

  useEffect(() => {
    if (!follow.current) return;
    const frame = requestAnimationFrame(() => {
      const el = transcript.current;
      if (el && follow.current) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [snapshot?.revision]);

  async function perform(name: string, body: unknown = {}) {
    setWorking(true);
    setLocalError(null);
    try {
      await action(name, body);
      return true;
    } catch (cause) {
      setLocalError(cause);
      return false;
    } finally {
      setWorking(false);
    }
  }

  async function send() {
    if (!connected || !snapshot?.loaded || snapshot.configuring || attaching || sendingRef.current) return;
    const trimmed = text.trim();
    const hasFiles = images.length > 0 || paths.length > 0;
    if (!trimmed && !hasFiles) return;
    const pathBlock = paths.map(path => '@' + path).join('\n');
    const bodyText = [trimmed, pathBlock].filter(Boolean).join('\n\n');
    const payload = withQuote(bodyText, quote);
    const queueing = Boolean(snapshot.busy || snapshot.queue.length);
    const prevText = text;
    const prevImages = images;
    const prevPaths = paths;
    sendingRef.current = true;
    setText('');
    setImages([]);
    setPaths([]);
    setLocalError(null);
    if (quote) onClearQuote();
    let optimisticId: string | null = null;
    if (!queueing) {
      follow.current = true;
      optimisticId = appendOptimistic(payload);
    }
    try {
      await action('prompt', {
        prompt: payload,
        images: prevImages.map(({ mimeType, data }) => ({ mimeType, data })),
        enqueue: queueing,
      });
      mobileComposer.collapseAfterSend();
    } catch (cause) {
      if (optimisticId) rollbackOptimistic(optimisticId);
      setLocalError(cause);
      setText(cur => cur ? cur : prevText);
      setImages(cur => cur.length ? cur : prevImages);
      setPaths(cur => cur.length ? cur : prevPaths);
    } finally {
      sendingRef.current = false;
    }
  }

  const handleCopyPrompt = useCallback((value: string) => {
    void copyToClipboard(value);
  }, []);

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
      const created = await agyRequest<AgySnapshot>(agySessionPath(sessionId, 'edit-rerun'), {
        messageId: editRerunTarget.id,
        prompt,
        mode,
      });
      // Pre-restart compatibility: if the running backend did not stamp sideChatParentId,
      // record it locally so it stays inside this side-chat panel and never leaks to the main sidebar.
      if (!created.web?.sideChatParentId) {
        rememberLocalSideChatParent(created.sessionId, parentId);
      } else {
        forgetLocalSideChatParent(created.sessionId);
      }
      if (mode === 'replace') {
        let finalCreated = created;
        if (!created.replacedSessionId && !snapshot?.busy) {
          const origTitle = snapshot?.web?.title || snapshot?.title;
          if (origTitle && origTitle !== created.web?.title) {
            try {
              const updated = await agyRequest<AgySnapshot>(agySessionPath(created.sessionId, 'metadata'), { title: origTitle });
              if (updated?.sessionId) finalCreated = updated;
            } catch { /* best effort */ }
          }
          await agyRequest(agySessionPath(sessionId, 'delete'), {}).catch(() => {});
        }
        forgetLocalSideChatParent(sessionId);
        forgetAgySnapshot(sessionId);
        setEditRerunTarget(null);
        onReplaced(sessionId, finalCreated);
      } else {
        setEditRerunTarget(null);
        onForked(created);
      }
    } catch (cause) {
      setEditRerunError(cause);
    } finally {
      setEditRerunBusy(false);
    }
  }, [editRerunTarget, editRerunBusy, sessionId, parentId, snapshot?.busy, snapshot?.title, snapshot?.web?.title, onReplaced, onForked]);

  const sideMessages = snapshot?.messages ?? [];
  const sideFinalCopy = useMemo(() => buildSideFinalOutputMap(sideMessages), [sideMessages]);
  const renderedSideMessages = useMemo(() => {
    const blocks = groupAgyMessages(sideMessages);
    return blocks.map((block, blockIdx) => {
      if (block.kind === 'process') {
        const firstId = block.items[0]!.id;
        return <SideChatProcessGroup key={`process-${firstId}`} sessionId={sessionId} blockId={firstId}
          items={block.items} isLiveTail={Boolean(snapshot?.busy) && blockIdx === blocks.length - 1} />;
      }
      return <SideChatMessageItem key={block.item.id} item={block.item} sessionId={sessionId} root={root} folder={folder}
        copyOutputText={sideFinalCopy.get(block.item.id)}
        onCopy={handleCopyPrompt} onEditRerun={handleOpenEditRerun} />;
    });
  }, [sideMessages, snapshot?.busy, sideFinalCopy, sessionId, root, folder, handleCopyPrompt, handleOpenEditRerun]);

  const sideLiveStatus = useMemo(
    () => (snapshot?.busy ? latestAgyLiveStatus(sideMessages) : ''),
    [snapshot?.busy, sideMessages],
  );

  const composerOptions = snapshot?.configOptions.filter(option => option.type === 'select' && Array.isArray(option.options)) ?? [];
  const canSend = Boolean(connected && snapshot?.loaded && !snapshot.configuring && !attaching && (text.trim() || images.length || paths.length));
  const queueing = Boolean(snapshot?.busy || snapshot?.queue.length);

  const agySideCollapsed = mobileComposer.collapsed && !(snapshot?.permissions.length);

  return <div className="side-chat-body">
    <div className={`side-chat-transcript-area${agySideCollapsed ? ' mobile-composer-reading' : ''}`}>
      <div className="transcript" ref={transcript} onScroll={event => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 72;
      }}>
        <div className="transcript-inner">
          {error ? <><ErrorAlert error={error} /><button type="button" className="btn small" onClick={retry}>{t('common.retry')}</button></> : null}
          {!snapshot && !error ? <Spinner label={t('common.loading')} /> : null}
          {snapshot?.handoff ? <CodexHandoffHistory id={sessionId} info={snapshot.handoff} /> : null}
          {snapshot && !snapshot.handoff && !snapshot.messages.length && !error ? <p className="empty">{t('agy.sideChat.empty')}</p> : null}
          {renderedSideMessages}
          {snapshot?.error ? <p className="alert error" role="alert">{snapshot.error}</p> : null}
          {snapshot?.busy ? (
            sideLiveStatus ? (
              <div className="working live-reasoning-status" role="status">
                <span className="spinner" aria-hidden="true" />
                <span className="live-reasoning-text" title={sideLiveStatus}>{sideLiveStatus}</span>
              </div>
            ) : <Spinner label={t('sessions.running')} />
          ) : null}
        </div>
      </div>
      {snapshot && agySideCollapsed ? (
        <MobileComposerPill
          dockRef={mobileComposer.dockRef}
          onOpen={() => mobileComposer.openComposer(true)}
          draftPreview={text}
          attachmentCount={images.length + paths.length}
          running={snapshot.busy}
          canStop={snapshot.busy}
          stopDisabled={!connected || working || snapshot.cancelling}
          onStop={() => void perform('cancel')}
        />
      ) : null}
    </div>
    {snapshot ? <div className={`composer side-chat-composer${agySideCollapsed ? ' mobile-composer-collapsed' : ''}`}>
      <div className="composer-inner">
        <ErrorAlert error={localError} />
        {snapshot.permissions.map(permission => <div className="alert warn agy-approval" key={permission.id}>
          <strong>{permission.tool.title}</strong>
          <div className="composer-bar">
            {permission.options.map(option => <button type="button" className="btn small" key={option.optionId}
              disabled={!connected || working || snapshot.cancelling}
              onClick={() => void perform('permission', { requestId: permission.id, optionId: option.optionId })}>
              {option.name}
            </button>)}
          </div>
        </div>)}
        {quote ? <div className="side-chat-quote">
          <div className="side-chat-quote-head">
            <span>{t('sideChat.quote')}</span>
            <button type="button" className="btn ghost icon small" aria-label={t('sideChat.clearQuote')} title={t('sideChat.clearQuote')}
              onClick={onClearQuote}><Icon name="x" size={14} /></button>
          </div>
          <p>{quote}</p>
        </div> : null}
        <form className={`composer-card${dragging ? ' dragging' : ''}`}
          onSubmit={event => { event.preventDefault(); void send(); }}
          onDragOver={event => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
              if ((folder !== null || imagesAllowed) && !attaching) setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            setDragging(false);
            void attach(Array.from(event.dataTransfer.files));
          }}>
          <textarea ref={textarea} enterKeyHint="send" value={text} maxLength={200_000} placeholder={t('agy.sideChat.placeholder')}
            aria-label={t('agy.sideChat.placeholder')}
            onChange={event => setText(event.target.value)}
            onPaste={event => {
              if (event.clipboardData.files.length) {
                event.preventDefault();
                void attach(Array.from(event.clipboardData.files));
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (!event.repeat) void send();
              }
            }} />
          {paths.length || images.length ? <div className="chips">
            {paths.map(path => <span className="chip" key={path}><Icon name="at" size={14} /><span title={path}>{path.split('/').at(-1)}</span>
              <button type="button" aria-label={t('composer.removeAttachment', { name: path })}
                onClick={() => setPaths(old => old.filter(item => item !== path))}><Icon name="x" size={14} /></button></span>)}
            {images.map(image => <span className="chip" key={image.id}><Icon name="image" size={15} /><span>{image.name}</span>
              <button type="button" aria-label={t('composer.removeAttachment', { name: image.name })}
                onClick={() => setImages(old => old.filter(item => item.id !== image.id))}><Icon name="x" size={14} /></button></span>)}
          </div> : null}
          <div className="composer-bar">
            <input type="file" hidden multiple ref={picker} accept={folder === null ? Array.from(sideImageTypes).join(',') : undefined}
              onChange={pickAttachments} />
            {folder !== null || imagesAllowed ? <button className="btn ghost icon small" type="button" disabled={attaching}
              title={t('composer.attach')} aria-label={t('composer.attach')} onClick={() => picker.current?.click()}>
              <Icon name="clip" size={15} />
            </button> : null}
            {folder !== null ? <button className="btn ghost icon small" type="button" disabled={attaching}
              title={t('composer.mentionFile')} aria-label={t('composer.mentionFile')} onClick={() => setMentionOpen(true)}>
              <Icon name="at" size={15} />
            </button> : null}
            <AgyConfigPicker
              options={composerOptions}
              disabled={!connected || snapshot.busy || snapshot.configuring || working}
              onChange={(configId, value) => void perform('config', { configId, value })}
            />
            {snapshot.usage ? <ContextWindowMeter usage={{ usedTokens: snapshot.usage.used, maxTokens: snapshot.usage.size }} /> : null}
            <span className="spacer" />
            {snapshot.busy ? <button type="button" className="stop-btn" disabled={!connected || working || snapshot.cancelling}
              aria-label={t('sideChat.stop')} title={t('sideChat.stop')}
              onClick={() => void perform('cancel')}>
              <Icon name="stop" size={15} />
            </button> : null}
            {!snapshot.busy || canSend ? <button type="submit" className="send-btn" disabled={!canSend} aria-label={t(queueing ? 'composer.queue' : 'sideChat.send')} title={t(queueing ? 'composer.queue' : 'sideChat.send')}>
              <Icon name="arrowUp" size={16} />
            </button> : null}
          </div>
        </form>
      </div>
    </div> : null}
    {mentionOpen && folder !== null ? <AgyMentionDialog basePath={folder} onClose={() => setMentionOpen(false)}
      onPick={file => attachPath(file.path)} /> : null}
    {editRerunTarget ? <Modal title={t('agy.editRerunTitle')} className="goal-editor-dialog"
      closeOnBackdropClick={!editRerunBusy} onClose={() => { if (!editRerunBusy) setEditRerunTarget(null); }}
      footer={<>
        <span className="spacer" />
        <button type="button" className="btn" disabled={editRerunBusy} onClick={() => setEditRerunTarget(null)}>{t('common.cancel')}</button>
        <button type="button" className="btn" disabled={editRerunBusy || !editRerunTarget.text.trim()}
          onClick={() => void submitEditRerun('fork')}>
          <Icon name="fork" size={15} />{t('agy.editRerunSubmit')}
        </button>
        <button type="submit" form={`agy-side-edit-rerun-form-${sessionId}`} className="btn primary"
          disabled={editRerunBusy || Boolean(snapshot?.busy) || !editRerunTarget.text.trim()}>
          <Icon name="arrowUp" size={15} />{t('agy.editRerunReplace')}
        </button>
      </>}>
      <p className="muted" style={{ marginTop: 0 }}>{t('agy.editRerunHint')}</p>
      <form id={`agy-side-edit-rerun-form-${sessionId}`} className="agy-form" onSubmit={event => {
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
  </div>;
}

export function AgySideChatPanel({ parentId, parentRunning, root, folder, imagesAllowed = true, request, onClose, onGatewayError }: {
  parentId: string;
  parentRunning: boolean;
  root: string | null;
  folder: string | null;
  imagesAllowed?: boolean;
  request: AgySideChatRequest;
  onClose: () => void;
  onGatewayError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const panel = usePanelWidth('sideChat');
  const [chats, setChats] = useState<AgySession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [quote, setQuote] = useState<string | undefined>(request.quote);
  const [pendingPrompt, setPendingPrompt] = useState<string | undefined>(request.prompt);
  const lastRequestId = useRef<number | null>(null);
  const onGatewayErrorRef = useRef(onGatewayError);
  onGatewayErrorRef.current = onGatewayError;

  const createChat = useCallback(async (prompt?: string) => {
    setCreating(true);
    setError(null);
    try {
      const created = await agyRequest<AgySnapshot>(agySessionPath(parentId, 'side-chats'), {
        ...(prompt ? { prompt } : {}),
      });
      const entry: AgySession = {
        sessionId: created.sessionId, cwd: created.cwd, title: created.web?.title || created.title,
        updatedAt: new Date().toISOString(), web: created.web, running: created.busy,
      };
      setChats(prev => [entry, ...prev.filter(item => item.sessionId !== entry.sessionId)]);
      setActiveId(created.sessionId);
      if (prompt) setPendingPrompt(undefined);
    } catch (cause) {
      setError(cause);
      onGatewayErrorRef.current(cause);
    } finally {
      setCreating(false);
    }
  }, [parentId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const localMap = readLocalSideChatParents();
    const localIds = Object.entries(localMap).filter(([, pid]) => pid === parentId).map(([sid]) => sid);
    void Promise.all([
      agyRequest<{ sessions: AgySession[] }>(agySessionPath(parentId, 'side-chats')),
      localIds.length ? agyRequest<{ sessions: AgySession[] }>('/sessions').catch(() => ({ sessions: [] })) : Promise.resolve({ sessions: [] as AgySession[] }),
    ]).then(([res, allRes]) => {
      if (!alive) return;
      const merged = [...res.sessions];
      const seen = new Set(merged.map(item => item.sessionId));
      for (const sid of localIds) {
        if (seen.has(sid)) {
          forgetLocalSideChatParent(sid);
          continue;
        }
        const found = allRes.sessions.find(item => item.sessionId === sid);
        if (found) {
          merged.unshift(found);
          seen.add(sid);
        }
      }
      setChats(merged);
      setActiveId(prev => prev && merged.some(item => item.sessionId === prev) ? prev : merged[0]?.sessionId ?? null);
      setError(null);
    }).catch(cause => {
      if (alive) { setError(cause); onGatewayErrorRef.current(cause); }
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [parentId]);

  useEffect(() => {
    if (lastRequestId.current === request.id) return;
    lastRequestId.current = request.id;
    if (request.quote) setQuote(request.quote);
    if (request.prompt) setPendingPrompt(request.prompt);
  }, [request]);

  useEffect(() => {
    if (!loading && !creating && chats.length === 0 && !error) {
      void createChat(pendingPrompt);
    }
  }, [loading, creating, chats.length, error, createChat, pendingPrompt]);

  const handleUpdated = useCallback((snap: AgySnapshot) => {
    setChats(prev => prev.map(item => item.sessionId === snap.sessionId
      ? { ...item, title: snap.web?.title || snap.title, running: snap.busy } : item));
  }, []);

  const handleReplaced = useCallback((oldId: string, created: AgySnapshot) => {
    const entry: AgySession = {
      sessionId: created.sessionId,
      cwd: created.cwd,
      title: created.web?.title || created.title,
      updatedAt: new Date().toISOString(),
      web: created.web,
      running: created.busy,
    };
    setChats(prev => {
      const idx = prev.findIndex(item => item.sessionId === oldId);
      const filtered = prev.filter(item => item.sessionId !== oldId && item.sessionId !== entry.sessionId);
      if (idx >= 0) filtered.splice(idx, 0, entry);
      else filtered.unshift(entry);
      return filtered;
    });
    setActiveId(created.sessionId);
  }, []);

  const handleForked = useCallback((created: AgySnapshot) => {
    const entry: AgySession = {
      sessionId: created.sessionId,
      cwd: created.cwd,
      title: created.web?.title || created.title,
      updatedAt: new Date().toISOString(),
      web: created.web,
      running: created.busy,
    };
    setChats(prev => [entry, ...prev.filter(item => item.sessionId !== entry.sessionId)]);
    setActiveId(created.sessionId);
  }, []);

  async function removeChat(id: string) {
    try {
      await agyRequest(agySessionPath(id, 'delete'), {});
      forgetLocalSideChatParent(id);
      saveAgySideDraft(id, '');
      setChats(prev => {
        const next = prev.filter(item => item.sessionId !== id);
        if (activeId === id) setActiveId(next[0]?.sessionId ?? null);
        return next;
      });
    } catch (cause) {
      setError(cause);
    }
  }

  return <aside id={`agy-side-chat-panel-${parentId}`} className="side-chat-panel" aria-label={t('sideChat.title')}
    style={{ '--side-chat-width': `${panel.width}px` } as CSSProperties}>
    <PanelResizer edge="left" controls={`agy-side-chat-panel-${parentId}`} label={t('layout.resizeSideChat')}
      width={panel.width} min={panel.min} max={panel.max} onChange={panel.setWidth} onReset={panel.reset} />
    <header className="side-chat-head">
      <div className="side-chat-title-row">
        <strong><Icon name="message" size={16} />{t('sideChat.title')}</strong>
        {parentRunning ? <span className="badge">{t('sideChat.parentRunning')}</span> : null}
        <span className="spacer" />
        <button type="button" className="btn ghost small" disabled={creating} onClick={() => void createChat()}>
          <Icon name="plus" size={14} />{t('agy.sideChat.new')}
        </button>
        <button type="button" className="btn ghost icon small" aria-label={t('sideChat.close')} title={t('sideChat.close')} onClick={onClose}>
          <Icon name="x" size={15} />
        </button>
      </div>
      {chats.length > 0 ? <div className="side-chat-tabs" role="tablist" aria-label={t('sideChat.history')}>
        {chats.map(chat => {
          const title = chat.web?.title || chat.title || t('sessions.untitled');
          return <div key={chat.sessionId} className={`side-chat-tab${activeId === chat.sessionId ? ' active' : ''}`}>
            <button type="button" role="tab" aria-selected={activeId === chat.sessionId}
              onClick={() => setActiveId(chat.sessionId)} title={title}>
              <span>{title}</span>
            </button>
            <button type="button" className="btn ghost icon small" disabled={Boolean(chat.running)}
              aria-label={t('agy.sideChat.delete')} title={t('agy.sideChat.delete')}
              onClick={() => void removeChat(chat.sessionId)}>
              <Icon name="x" size={12} />
            </button>
          </div>;
        })}
      </div> : null}
    </header>
    <ErrorAlert error={error} />
    {(loading || creating) && !activeId ? <div className="center-page"><Spinner label={t('common.loading')} /></div> : null}
    {activeId ? <SideChatConversation key={activeId} parentId={parentId} sessionId={activeId} root={root} folder={folder}
      imagesAllowed={imagesAllowed} initialPrompt={pendingPrompt} quote={quote} onClearQuote={() => setQuote(undefined)}
      onUpdated={handleUpdated} onReplaced={handleReplaced} onForked={handleForked} onGatewayError={onGatewayError} /> : null}
  </aside>;
}
