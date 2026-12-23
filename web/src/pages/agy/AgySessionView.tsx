import { AgyQuestionCard } from './AgyQuestionCard';
import { findPendingAgyQuestion } from './agyQuestions';
import { LaunchCollabDialog } from '../../components/LaunchCollabDialog';
import { useCollaborationAccess } from '../collab/access';
import { groupAgyMessages, latestAgyLiveStatus, summarizeAgyProcessGroup } from './agyProcess';
import { isProcessOpen, saveProcessOpen } from '../console/conversationViewState';
import { CodexHandoffHistory } from './CodexHandoff';
import { LocalAgySideChat } from './LocalAgySideChat';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { FileEntry } from '../../../../shared/api.js';
import { ApiFailure, uploadFiles } from '../../api';
import { useSignedInKey } from '../../auth';
import { ConfirmDialog, ErrorAlert, Modal, Spinner } from '../../components/ui';
import { ReadableImage } from '../../components/ImageViewer';
import { Menu } from '../../components/Menu';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { ContextWindowMeter } from '../console/ContextWindowMeter';
import { ConversationOutlineRail, type OutlineRailItem } from '../console/ConversationOutline';
import { downloadText } from '../console/exportMarkdown';
import { FilesPanel } from '../console/FilesPanel';
import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { AGY_API, agyRequest, agySessionPath, relativeWorkspacePath, type AgyMessage, type AgySnapshot, type AgyTool } from './api';
import { useAgySession } from './useAgySession';
import { AgySecurityPresetButton } from './AgySecurityPreset';

function ToolDetails({ tool }: { tool: AgyTool }) {
  const values = [tool.input, tool.content, tool.locations].filter(value => value != null);
  return <>{values.map((value, index) => <pre className="agy-tool-data" key={index}>
    {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
  </pre>)}</>;
}

function LazyToolDetails({ tool, sessionId, messageId }: { tool: AgyTool; sessionId: string; messageId: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<AgyTool | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open || !tool.hasDetails) return;
    const controller = new AbortController();
    setError(null);
    void agyRequest<AgyTool>(agySessionPath(sessionId, 'tool/' + encodeURIComponent(messageId)), undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setDetail(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [open, tool.hasDetails, tool.status, sessionId, messageId]);

  return <details className="agy-process" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Icon name="terminal" size={15} />{tool.title} <small>{tool.status}</small></summary>
    {open ? <>
      <ErrorAlert error={error} />
      {tool.hasDetails && !detail && !error ? <Spinner label={t('agy.toolLoading')} /> : null}
      <ToolDetails tool={detail ?? tool} />
    </> : null}
  </details>;
}

export function AgyProcessGroup({ sessionId, items, live }: {
  sessionId: string; items: AgyMessage[]; live: boolean;
}) {
  const { t } = useI18n();
  const blockId = 'agy-' + items[0]!.id;
  const [open, setOpen] = useState(() => isProcessOpen(sessionId, blockId));
  const summary = summarizeAgyProcessGroup(items, live);
  return <details className="turn-process agy-turn-process" open={open}
    onToggle={event => {
      setOpen(event.currentTarget.open);
      saveProcessOpen(sessionId, blockId, event.currentTarget.open);
    }}>
    <summary>
      <Icon name="chevronRight" size={14} className="chev" />
      <span>{t('turn.process', { count: summary.count })}</span>
      {summary.active ? <Spinner label={t('turn.processActive', { count: summary.active })} /> : null}
      {summary.failures ? <span className="badge bad">{t('turn.processFailures', { count: summary.failures })}</span> : null}
    </summary>
    {open ? <div className="turn-process-items">
      {items.map(item => <ConversationMessage key={item.id} item={item} sessionId={sessionId}
        root={null} folder={null} onReuse={() => {}} />)}
    </div> : null}
  </details>;
}

function ConversationMessage({ item, sessionId, root, folder, onReuse }: {
  item: AgyMessage; sessionId: string; root: string | null; folder: string | null; onReuse: (text: string) => void;
}) {
  const { t } = useI18n();
  if (item.role === 'tool' && item.tool) return (
    <LazyToolDetails tool={item.tool} sessionId={sessionId} messageId={item.id} />
  );
  if (item.role === 'thinking' || item.role === 'plan') {
    return <details className="agy-process" open={item.role === 'plan' ? true : undefined}>
      <summary><Icon name={item.role === 'plan' ? 'listCheck' : 'brain'} size={15} />
        {t(item.role === 'plan' ? 'composer.plan' : 'session.effort')}</summary>
      <div className="agy-plain">{item.text}</div>
    </details>;
  }
  const images = item.images?.map(image => {
    const url = AGY_API + agySessionPath(sessionId, 'image/' + image.id);
    return <ReadableImage key={image.id} source={{ url, name: t('agy.imageAttachment'), download: url }} />;
  });
  if (item.role === 'user') {
    return <div className="msg-user-block agy-user">
      <div className="msg-user agy-plain">{item.text}{images}</div>
      {item.text ? <button className="btn ghost icon small" type="button" title={t('agy.reusePrompt')}
        aria-label={t('agy.reusePrompt')} onClick={() => onReuse(item.text!)}><Icon name="edit" size={15} /></button> : null}
    </div>;
  }
  return <div className="msg-agent">
    {item.text ? <ConversationMarkdown text={item.text} workspace={{ root, base: folder }} /> : null}
    {images}
  </div>;
}

interface ImageInput { id: string; name: string; mimeType: string; data: string; size: number }
type Draft = { text: string; paths: string[] };
const emptyDraft: Draft = { text: '', paths: [] };
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const imageLimit = 6 * 1024 * 1024;

function readDraft(key: string): Draft {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null') as Partial<Draft> | null;
    if (typeof value?.text === 'string' && Array.isArray(value.paths) && value.paths.every(path => typeof path === 'string'))
      return { text: value.text, paths: value.paths };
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

export function AgySessionView({ id, root, imagesAllowed, featuresReady, onChange, onDeleted, onForked, onGatewayError, toggleSidebar }: {
  id: string; root: string | null; imagesAllowed: boolean; featuresReady: boolean; onChange: (state: AgySnapshot) => void;
  onDeleted: (sessionId: string) => void; onForked: (child: AgySnapshot) => void;
  onGatewayError: (cause: unknown) => void; toggleSidebar: () => void;
}) {
  const { t } = useI18n();
  const key = useSignedInKey();
  const canCollaborate = useCollaborationAccess();
  const [launch, setLaunch] = useState(false);
  const [queueExpanded, setQueueExpanded] = useState<boolean | null>(null);
  const draftKey = 'cc.agy.draft.' + key?.id + '.' + id;
  const [draft, setDraft] = useState(() => readDraft(draftKey));
  const [images, setImages] = useState<ImageInput[]>([]);
  const [localError, setLocalError] = useState<unknown>(null);
  const [working, setWorking] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [files, setFiles] = useState(false);
  const [side, setSide] = useState(false);
  const [outline, setOutline] = useState(false);
  const [find, setFind] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const goalDraftKey = draftKey + '.goal';
  function editGoal() {
    try { setGoalDraft(sessionStorage.getItem(goalDraftKey) ?? ''); }
    catch { setGoalDraft(''); }
  }
  async function forkSession() {
    setLocalError(null);
    setWorking(true);
    try { onForked(await agyRequest<AgySnapshot>(agySessionPath(id, 'fork'), {})); }
    catch (cause) { setLocalError(cause); }
    finally { setWorking(false); }
  }
  const [editing, setEditing] = useState<{ id: string; text: string; imageCount: number } | null>(null);
  const [actions, setActions] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { snapshot, error, connected, action, retry } = useAgySession(id, onChange, onGatewayError);
  const blocks = useMemo(() => groupAgyMessages(snapshot?.messages ?? []), [snapshot?.messages]);
  const count = snapshot?.queue.length ?? 0;
  const expanded = queueExpanded ?? count <= 3;
  useEffect(() => { if (!count) setQueueExpanded(null); }, [count]);
  const transcript = useRef<HTMLDivElement>(null);
  const messageNodes = useRef(new Map<string, HTMLElement>());
  const follow = useRef(true);
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useAutoGrowTextarea(textarea, draft.text, snapshot !== null);
  const relative = root && snapshot ? relativeWorkspacePath(root, snapshot.cwd) : null;
  const title = snapshot?.web?.title || snapshot?.title || t('sessions.untitled');
  const canSend = Boolean(connected && snapshot?.loaded && !snapshot.configuring && !working && !attaching &&
    (draft.text.trim() || images.length || draft.paths.length));
  const matches = (snapshot?.messages ?? []).filter(item => item.text && (!find.trim()
    ? item.role === 'user' : item.text.toLocaleLowerCase().includes(find.trim().toLocaleLowerCase())));
  const slash = /^\/([\w:/.-]*)$/.exec(draft.text)?.[1];
  const commands = slash === undefined ? [] : (snapshot?.commands ?? [])
    .filter(command => command.name.startsWith(slash)).slice(0, 8);
  const agentCommands = snapshot?.commands ?? [];
  const goalAvailable = agentCommands.some(command => command.name === 'goal');
  const goal = snapshot?.goal;
  const commandReady = connected && snapshot?.loaded && !snapshot.busy && !snapshot.queue.length && !snapshot.configuring && !working;
  const outlineItems = useMemo(() => {
    const items: OutlineRailItem[] = [];
    for (const [i, message] of (snapshot?.messages ?? []).entries()) {
      if (message.role === 'user') {
        const entryId = i + 1;
        items.push({ key: message.id, entryId, firstId: entryId, lastId: entryId, kind: 'prompt',
          prompt: message.text?.trim().slice(0, 160) || t('agy.imageAttachment'), response: '', createdAt: null });
      } else if (message.role === 'assistant' && message.text && items.length) {
        items[items.length - 1]!.response = message.text.slice(0, 300);
      }
    }
    return items;
  }, [snapshot?.messages, t]);

  useEffect(() => {
    try {
      if (draft.text || draft.paths.length) sessionStorage.setItem(draftKey, JSON.stringify(draft));
      else sessionStorage.removeItem(draftKey);
    } catch { /* unavailable storage */ }
  }, [draft, draftKey]);

  useLayoutEffect(() => {
    if (follow.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [snapshot]);

  async function perform(name: string, body: unknown = {}) {
    setLocalError(null);
    setWorking(true);
    try { await action(name, body); return true; }
    catch (cause) { setLocalError(cause); onGatewayError(cause); return false; }
    finally { setWorking(false); }
  }

  function runGoal(objective: string) {
    return perform('prompt', { prompt: '/goal ' + objective.trim() });
  }

  async function send() {
    if (!snapshot || !canSend) return;
    const queue = snapshot.busy || snapshot.queue.length > 0;
    const sent = draft;
    const references = sent.paths.map(path => `@${JSON.stringify(path)}`).join('\n');
    const prompt = [sent.text, references].filter(Boolean).join('\n\n');
    if (await perform('prompt', { prompt, enqueue: queue, images: images.map(({ data, mimeType }) => ({ data, mimeType })) })) {
      setDraft(old => ({
        text: old.text === sent.text ? '' : old.text,
        paths: old.paths.filter(path => !sent.paths.includes(path)),
      }));
      setImages([]);
      follow.current = true;
      if (transcript.current && !queue) transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }

  function attachPath(path: string) {
    if (!root) return;
    const absolute = root.replace(/\/$/, '') + '/' + path;
    setDraft(old => old.paths.includes(absolute) ? old : { ...old, paths: [...old.paths, absolute].slice(0, 20) });
  }

  function draftCommand(name: string) {
    setDraft(old => ({ ...old, text: '/' + name + ' ' + (slash === undefined ? old.text : '') }));
    textarea.current?.focus();
  }

  async function attach(files: File[]) {
    if (attaching || working || !files.length) return;
    setAttaching(true);
    setLocalError(null);
    try {
      const nativeImages = files.filter(file => imagesAllowed && imageTypes.has(file.type));
      const workspaceFiles = files.filter(file => !(imagesAllowed && imageTypes.has(file.type)));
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
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void attach(files);
  }

  function exportConversation() {
    const body = (snapshot?.messages ?? []).map(item => {
      if (item.role === 'user') return '## ' + t('search.user') + '\n\n' + (item.text ?? '');
      if (item.role === 'assistant') return '## Antigravity\n\n' + (item.text ?? '');
      if (item.role === 'plan') return '## ' + t('composer.plan') + '\n\n' + (item.text ?? '');
      if (item.role === 'tool') return '- ' + item.tool?.title + (item.tool?.status ? ' (' + item.tool.status + ')' : '');
      return '';
    }).filter(Boolean);
    downloadText(title.replace(/[^\p{L}\p{N}._ -]/gu, '-').slice(0, 100) + '.md', ['# ' + title, ...body].join('\n\n'));
  }

  const pendingQuestion = useMemo(() => findPendingAgyQuestion(snapshot?.messages ?? [], Boolean(snapshot?.busy)),
    [snapshot?.messages, snapshot?.busy]);
  const queueing = Boolean(snapshot?.busy || snapshot?.queue.length);
  const composerOptions = snapshot?.configOptions.filter(option => option.type === 'select' && Array.isArray(option.options)) ?? [];
  const mode = composerOptions.find(option => option.category === 'mode' || option.id === 'mode') ?? composerOptions.at(-1);
  return <>
    <section className="main agy-session">
      <header className="session-head">
        <button type="button" className="btn ghost icon small" title={t('sessions.showSidebar')}
          aria-label={t('sessions.showSidebar')} onClick={toggleSidebar}><Icon name="panelLeft" /></button>
        <div className="titles"><h2 title={title}>{title}</h2>
          {snapshot ? <div className="folder"><Icon name="folder" size={14} />
            <span className="session-workdir" title={snapshot.cwd}>{snapshot.cwd}</span></div> : null}
        </div>
        {snapshot ? <div className="session-header-actions">
          {featuresReady ? <button type="button" className="btn ghost icon small" title={t('sideChat.title')}
            aria-label={t('sideChat.title')} aria-pressed={side} onClick={() => setSide(value => !value)}>
            <Icon name="message" />
          </button> : null}
          <button type="button" className="btn ghost icon small" title={t('outline.title')} aria-label={t('outline.title')}
            aria-pressed={outline} onClick={() => setOutline(value => !value)}><Icon name="search" /></button>
          {relative !== null ? <button type="button" className="btn ghost icon small" title={t('session.files')}
            aria-label={t('session.files')} aria-pressed={files} onClick={() => setFiles(value => !value)}><Icon name="folder" /></button> : null}
          <button type="button" className="btn ghost icon small" title={t('session.actions')} aria-label={t('session.actions')}
            onClick={() => setActions(true)}><Icon name="more" /></button>
        </div> : null}
      </header>
      {outline ? <div className="agy-outline">
        <input type="search" aria-label={t('search.messages')} placeholder={t('search.messages')} value={find}
          onChange={event => setFind(event.target.value)} />
        <div>{matches.map(item => <button key={item.id} type="button" className="btn ghost small" title={item.text}
          onClick={() => { follow.current = false; messageNodes.current.get(item.id)?.scrollIntoView({ block: 'start' }); }}>
          {item.text!.trim().slice(0, 140)}
        </button>)}</div>
      </div> : null}
      <div className="transcript-area agy-transcript-area">
      <div className="transcript" ref={transcript} onScroll={event => {
        const element = event.currentTarget;
        follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 72;
      }}>
        <div className="transcript-inner">
          {error ? <>
            <ErrorAlert error={error} />
            {error instanceof ApiFailure && error.code === 'session_not_found'
              ? <a className="btn" href="/agy">{t('sessions.title')}</a>
              : <button type="button" className="btn" onClick={retry}>{t('common.retry')}</button>}
          </> : null}
          {!snapshot && !error ? <Spinner label={t('common.loading')} /> : null}
          {snapshot && !snapshot.messages.length && !error ? <p className="empty">{t('agy.emptyTranscript')}</p> : null}
          {snapshot?.handoff ? <CodexHandoffHistory id={id} info={snapshot.handoff} /> : null}
          {blocks.map((block, i) => {
            if (block.kind === 'process') return <AgyProcessGroup key={block.items[0]!.id} sessionId={id}
              items={block.items} live={Boolean(snapshot?.busy && i === blocks.length - 1)} />;
            const { item, index } = block;
            return <article className="transcript-entry" key={item.id}
            data-outline-entry={item.role === 'user' ? index + 1 : undefined}
            data-outline-key={item.role === 'user' ? item.id : undefined} ref={element => {
            if (element) messageNodes.current.set(item.id, element);
            else messageNodes.current.delete(item.id);
          }}>
            <ConversationMessage item={item} sessionId={id} root={root} folder={relative}
              onReuse={text => { setDraft(old => ({ ...old, text: [old.text, text].filter(Boolean).join('\n\n') })); textarea.current?.focus(); }} />
          </article>;
          })}
          {snapshot?.error ? <p className="alert error" role="alert">{snapshot.error}</p> : null}
          {snapshot?.busy ? <Spinner label={latestAgyLiveStatus(snapshot.messages) || t('sessions.running')} /> : null}
        </div>
      </div>
      <ConversationOutlineRail blocks={outlineItems} revision={snapshot?.revision ?? 0} scroller={transcript}
        onJump={entryId => {
          const message = snapshot?.messages[entryId - 1];
          if (!message) return;
          follow.current = false;
          messageNodes.current.get(message.id)?.scrollIntoView({ block: 'start' });
        }} />
      </div>
      {snapshot ? <div className="composer">
        <div className="composer-inner">
          {!connected && !error ? <Spinner label={t('agy.reconnecting')} /> : null}
          {goal ? <div className="goal-bar" role="group" aria-label={t('agy.goalMode')}>
            <Icon name="target" size={16} />
            <div className="goal-bar-info" role="status">
              <strong>{t(`agy.goalStatus.${goal.status}`)}</strong>
              <span className="goal-bar-objective" title={goal.objective}>{goal.objective}</span>
            </div>
            <div className="goal-bar-actions">
              {goal.status === 'active' ? (
                <button type="button" className="btn ghost icon" aria-label={t('agy.goalStop')} title={t('agy.goalStop')}
                  disabled={!connected || working || !snapshot.busy || snapshot.cancelling} onClick={() => void perform('cancel')}>
                  <Icon name="stop" size={16} />
                </button>
              ) : <>
                {goal.status !== 'complete' ? (
                  <button type="button" className="btn ghost icon" aria-label={t('goal.resume')} title={t('goal.resume')}
                    disabled={!goalAvailable || !commandReady} onClick={() => void runGoal(goal.objective)}>
                    <Icon name="playCircle" size={17} />
                  </button>
                ) : null}
                <button type="button" className="btn ghost icon" aria-label={t('goal.edit')} title={t('goal.edit')}
                  disabled={!goalAvailable || !commandReady} onClick={() => setGoalDraft(goal.objective)}>
                  <Icon name="edit" size={16} />
                </button>
              </>}
            </div>
          </div> : null}
          {snapshot.activeCommand === 'compact' ? <div className="agy-command-status" role="status">
            <Icon name="compress" size={15} />
            {t('agy.compacting')}
          </div> : null}
          <ErrorAlert error={localError} />
          {snapshot.permissions.map(permission => <div className="approval agy-approval" key={permission.id}>
            <strong>{permission.tool.title}</strong>
            <ToolDetails tool={permission.tool} />
            <div className="composer-bar">{permission.options.map(option => <button type="button" className="btn"
              key={option.optionId} disabled={!connected || working || snapshot.cancelling}
              onClick={() => void perform('permission', { requestId: permission.id, optionId: option.optionId })}>
              {option.name}</button>)}</div>
          </div>)}
          {pendingQuestion ? <AgyQuestionCard key={pendingQuestion.toolId}
            sessionId={id} pending={pendingQuestion} disabled={!connected || working || snapshot.busy}
            onSubmit={prompt => perform('prompt', { prompt, images: [], enqueue: false, answerToolId: pendingQuestion.toolId })} /> : null}
          {count ? <section className={expanded ? 'agy-queue' : 'agy-queue is-collapsed'} aria-label={t('queue.title')}>
            <button type="button" className="queue-toggle" aria-expanded={expanded}
              title={t(expanded ? 'queue.collapse' : 'queue.expand')} onClick={() => setQueueExpanded(!expanded)}>
              <Icon name="layers" size={14} />
              <span>{t(snapshot.queuePaused ? 'queue.paused' : 'queue.title')}</span>
              <span className="queue-count">{count}</span>
              {!expanded ? <span className="queue-preview clip-text">{snapshot.queue[0]?.text || t('queue.attachmentsOnly')}</span> : null}
              <Icon name={expanded ? 'chevronDown' : 'chevronUp'} size={14} />
            </button>
            {expanded ? <div className="queue-items">
            {snapshot.queue.map((item, i) => <div className="agy-queue-item" key={item.id}>
              <span className="queue-index">{i + 1}</span>
              <span className="agy-queue-text" title={item.text}>{item.text || t('queue.attachmentsOnly')}{item.text && item.imageCount ? ` · ${item.imageCount}` : ''}</span>
              <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('agy.editQueued')}
                onClick={() => setEditing(item)}><Icon name="edit" size={14} /></button>
              <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('queue.remove')}
                onClick={() => void perform('queue', { action: 'remove', id: item.id })}><Icon name="x" size={14} /></button>
            </div>)}
            </div> : null}
            {snapshot.queuePaused ? <button type="button" className="btn small" disabled={!connected || working || snapshot.busy}
              onClick={() => void perform('queue', { action: 'resume' })}>{t('queue.resume')}</button> : null}
          </section> : null}
          <form className="composer-card" onSubmit={event => { event.preventDefault(); void send(); }}
            onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
            onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void attach(Array.from(event.dataTransfer.files)); } }}>
            <textarea ref={textarea} value={draft.text} maxLength={200_000} placeholder={t('agy.prompt')}
              aria-label={t('agy.prompt')} onChange={event => setDraft(old => ({ ...old, text: event.target.value }))}
              onPaste={event => {
                if (event.clipboardData.files.length) { event.preventDefault(); void attach(Array.from(event.clipboardData.files)); }
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }} />
            {commands.length ? <div className="agy-commands">{commands.map(command => <button type="button"
              key={command.name} className="btn ghost small" title={[command.description, command.hint].filter(Boolean).join('\n')}
              onClick={() => draftCommand(command.name)}>/{command.name}</button>)}</div> : null}
            {draft.paths.length || images.length ? <div className="chips">
              {draft.paths.map(path => <span className="chip" key={path}><span title={path}>{path.split('/').at(-1)}</span>
                <button type="button" aria-label={t('composer.removeAttachment', { name: path })}
                  onClick={() => setDraft(old => ({ ...old, paths: old.paths.filter(item => item !== path) }))}><Icon name="x" size={14} /></button></span>)}
              {images.map(image => <span className="chip" key={image.id}><Icon name="image" size={15} /><span>{image.name}</span>
                <button type="button" aria-label={t('composer.removeAttachment', { name: image.name })}
                  onClick={() => setImages(old => old.filter(item => item.id !== image.id))}><Icon name="x" size={14} /></button></span>)}
            </div> : null}
            <div className="composer-bar">
              <input type="file" hidden multiple ref={picker} accept={relative === null ? Array.from(imageTypes).join(',') : undefined}
                onChange={pickAttachments} />
              {relative !== null || imagesAllowed ? <button className="btn ghost icon small" type="button" disabled={attaching || working}
                title={t('composer.attach')} aria-label={t('composer.attach')} onClick={() => picker.current?.click()}><Icon name="clip" /></button> : null}
              {agentCommands.length ? <Menu label={t('agy.commands')} icon="terminal" items={agentCommands.map(command => ({
                label: '/' + command.name,
                onSelect: () => draftCommand(command.name),
              }))} /> : null}
              {goalAvailable ? <button type="button" className="btn small" aria-label={t('agy.goalMode')} title={t('agy.goalMode')}
                disabled={!commandReady} onClick={editGoal}>
                <Icon name="target" size={15} />{t('agy.goalMode')}
              </button> : null}
              {composerOptions.map(option => <Fragment key={option.id}>
                <select title={option.name} aria-label={option.name} value={option.currentValue}
                  disabled={!connected || snapshot.busy || snapshot.configuring || working}
                  onChange={event => void perform('config', { configId: option.id, value: event.target.value })}>
                  {option.options.map(value => 'options' in value
                    ? <optgroup key={value.name} label={value.name}>{value.options.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}</optgroup>
                    : <option key={value.value} value={value.value}>{value.name}</option>)}
                </select>
                {option === mode ? <AgySecurityPresetButton composer onGatewayError={onGatewayError} /> : null}
              </Fragment>)}
              {!mode ? <AgySecurityPresetButton composer onGatewayError={onGatewayError} /> : null}
              {snapshot.usage ? <ContextWindowMeter usage={{ usedTokens: snapshot.usage.used, maxTokens: snapshot.usage.size }} /> : null}
              {attaching ? <Spinner /> : null}
              <span className="spacer" />
              {snapshot.busy ? <button className="btn small" type="button"
                disabled={!connected || working || snapshot.cancelling} onClick={() => void perform('cancel')}>
                <Icon name="stop" size={14} />{t('composer.stop')}</button> : null}
              <button className="btn primary small" type="submit" disabled={!canSend}>
                <Icon name={queueing ? 'listCheck' : 'send'} size={15} />{t(queueing ? 'composer.queue' : 'composer.send')}
              </button>
            </div>
          </form>
        </div>
      </div> : null}
    </section>
    {featuresReady && side && snapshot ? <LocalAgySideChat parentId={id} parentRunning={snapshot.busy} root={root} folder={relative}
      onClose={() => setSide(false)} onGatewayError={onGatewayError} /> : null}
    {files && relative !== null ? <FilesPanel panelId="agy-workspace-files-panel" startPath={relative} workspaceRoot={root}
      onReference={(entry: FileEntry) => attachPath(entry.path)} onClose={() => setFiles(false)} /> : null}
    {canCollaborate && launch && snapshot ? <LaunchCollabDialog source="agy" sessionId={id} cwd={snapshot.cwd}
      projectName="" workspaceRoot={root ?? ''} defaultTitle={title} onClose={() => setLaunch(false)} /> : null}
    {actions && snapshot ? <Modal title={t('session.actions')} onClose={() => setActions(false)}>
      <div className="agy-session-actions">
        {canCollaborate ? <button className="btn" type="button" onClick={() => { setActions(false); setLaunch(true); }}>
          {t('hub.launch.button')}
        </button> : null}
        <button className="btn" type="button" onClick={() => { setActions(false); setRename(title); }}>{t('session.rename')}</button>
        <button className="btn" type="button" disabled={working} onClick={() => {
          setActions(false);
          void perform('metadata', { pinned: !snapshot.web?.pinned });
        }}>{t(snapshot.web?.pinned ? 'agy.unpin' : 'agy.pin')}</button>
        <button className="btn" type="button" disabled={working} onClick={() => {
          setActions(false);
          void perform('metadata', { archived: !snapshot.web?.archived });
        }}>{t(snapshot.web?.archived ? 'session.unarchive' : 'session.archive')}</button>
        <button className="btn" type="button" disabled={!snapshot.messages.length} onClick={exportConversation}>{t('session.export')}</button>
        {snapshot.supportsFork ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); void forkSession(); }}>{t('session.fork')}</button> : null}
        <button className="btn danger" type="button" disabled={!commandReady} onClick={() => {
          setActions(false);
          setDeleting(true);
        }}>{t('session.delete')}</button>
        {goalAvailable ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); editGoal(); }}>{t('session.goal')}</button> : null}
        {agentCommands.some(command => command.name === 'compact') ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); void perform('prompt', { prompt: '/compact' }); }}>{t('session.compact')}</button> : null}
      </div>
    </Modal> : null}
    {deleting ? <ConfirmDialog title={t('session.delete')} message={t('agy.deleteConfirm', { title })}
      confirmLabel={t('common.delete')} danger onClose={() => setDeleting(false)} onConfirm={async () => {
        await agyRequest(agySessionPath(id, 'delete'), {});
        try { sessionStorage.removeItem(draftKey); } catch { /* unavailable storage */ }
        onDeleted(id);
      }} /> : null}
    {goalDraft !== null ? <Modal title={t('agy.goalMode')} onClose={() => setGoalDraft(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        if (!commandReady || !goalDraft.trim()) return;
        void runGoal(goalDraft).then(ok => {
          if (!ok) return;
          try { sessionStorage.removeItem(goalDraftKey); } catch { /* unavailable storage */ }
          setGoalDraft(null);
        });
      }}>
        <textarea aria-label={t('agy.goalObjective')} value={goalDraft} maxLength={10000}
          onChange={event => setGoalDraft(event.target.value)} />
        <div className="row">
          <button className="btn" type="button" disabled={!goalDraft.trim()} onClick={() => {
            try { sessionStorage.setItem(goalDraftKey, goalDraft); setGoalDraft(null); }
            catch (cause) { setLocalError(cause); }
          }}>{t('agy.goalKeepDraft')}</button>
          <button className="btn primary" type="submit" disabled={!commandReady || !goalDraft.trim()}>{t('agy.goalStart')}</button>
        </div>
        <ErrorAlert error={localError} />
      </form>
    </Modal> : null}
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
}
