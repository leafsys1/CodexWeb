import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import type { FileEntry } from '../../../../shared/api.js';
import { ApiFailure, uploadFiles } from '../../api';
import { useSignedInKey } from '../../auth';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { ReadableImage } from '../../components/ImageViewer';
import { Menu } from '../../components/Menu';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { ContextWindowMeter } from '../console/ContextWindowMeter';
import { downloadText } from '../console/exportMarkdown';
import { FilesPanel } from '../console/FilesPanel';
import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { AGY_API, agySessionPath, relativeWorkspacePath, type AgyMessage, type AgySnapshot, type AgyTool } from './api';
import { useAgySession } from './useAgySession';

function ToolDetails({ tool }: { tool: AgyTool }) {
  const values = [tool.input, tool.content, tool.locations].filter(value => value != null);
  return <>{values.map((value, index) => <pre className="agy-tool-data" key={index}>
    {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
  </pre>)}</>;
}

function ConversationMessage({ item, sessionId, root, folder, onReuse }: {
  item: AgyMessage; sessionId: string; root: string | null; folder: string | null; onReuse: (text: string) => void;
}) {
  const { t } = useI18n();
  if (item.role === 'tool' && item.tool) {
    return <details className="agy-process">
      <summary><Icon name="terminal" size={15} />{item.tool.title} <small>{item.tool.status}</small></summary>
      <ToolDetails tool={item.tool} />
    </details>;
  }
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

export function AgySessionView({ id, root, imagesAllowed, onChange, onGatewayError, toggleSidebar }: {
  id: string; root: string | null; imagesAllowed: boolean; onChange: (state: AgySnapshot) => void;
  onGatewayError: (cause: unknown) => void; toggleSidebar: () => void;
}) {
  const { t } = useI18n();
  const key = useSignedInKey();
  const draftKey = 'cc.agy.draft.' + key?.id + '.' + id;
  const [draft, setDraft] = useState(() => readDraft(draftKey));
  const [images, setImages] = useState<ImageInput[]>([]);
  const [localError, setLocalError] = useState<unknown>(null);
  const [working, setWorking] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [files, setFiles] = useState(false);
  const [outline, setOutline] = useState(false);
  const [find, setFind] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string; imageCount: number } | null>(null);
  const [actions, setActions] = useState(false);
  const { snapshot, error, connected, action, retry } = useAgySession(id, onChange, onGatewayError);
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
  const commandReady = connected && snapshot?.loaded && !snapshot.busy && !snapshot.queue.length && !snapshot.configuring && !working;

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

  const queueing = Boolean(snapshot?.busy || snapshot?.queue.length);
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
      <div className="transcript" ref={transcript} onScroll={event => {
        const element = event.currentTarget;
        follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 72;
      }}>
        <div className="transcript-inner">
          {error ? <><ErrorAlert error={error} /><button type="button" className="btn" onClick={retry}>{t('common.retry')}</button></> : null}
          {!snapshot && !error ? <Spinner label={t('common.loading')} /> : null}
          {snapshot && !snapshot.messages.length && !error ? <p className="empty">{t('agy.emptyTranscript')}</p> : null}
          {snapshot?.messages.map(item => <article className="transcript-entry" key={item.id} ref={element => {
            if (element) messageNodes.current.set(item.id, element);
            else messageNodes.current.delete(item.id);
          }}>
            <ConversationMessage item={item} sessionId={id} root={root} folder={relative}
              onReuse={text => { setDraft(old => ({ ...old, text: [old.text, text].filter(Boolean).join('\n\n') })); textarea.current?.focus(); }} />
          </article>)}
          {snapshot?.error ? <p className="alert error" role="alert">{snapshot.error}</p> : null}
          {snapshot?.busy ? <Spinner label={t('sessions.running')} /> : null}
        </div>
      </div>
      {snapshot ? <div className="composer">
        <div className="composer-inner">
          {!connected ? <Spinner label={t('agy.reconnecting')} /> : null}
          {snapshot.activeCommand === 'goal' || snapshot.activeCommand === 'compact' ? <div className="agy-command-status" role="status">
            <Icon name={snapshot.activeCommand === 'goal' ? 'target' : 'compress'} size={15} />
            {t(snapshot.activeCommand === 'goal' ? 'agy.goalRunning' : 'agy.compacting')}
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
          {snapshot.queue.length ? <section className="agy-queue" aria-label={t('queue.title')}>
            <strong>{t(snapshot.queuePaused ? 'queue.paused' : 'queue.title')}</strong>
            {snapshot.queue.map(item => <div className="agy-queue-item" key={item.id}>
              <span title={item.text}>{item.text || t('queue.attachmentsOnly')}{item.text && item.imageCount ? ` · ${item.imageCount}` : ''}</span>
              <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('agy.editQueued')}
                onClick={() => setEditing(item)}><Icon name="edit" size={14} /></button>
              <button type="button" className="btn ghost small icon" disabled={!connected || working} aria-label={t('queue.remove')}
                onClick={() => void perform('queue', { action: 'remove', id: item.id })}><Icon name="x" size={14} /></button>
            </div>)}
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
              {snapshot.configOptions.filter(option => option.type === 'select' && Array.isArray(option.options)).map(option =>
                <select key={option.id} title={option.name} aria-label={option.name} value={option.currentValue}
                  disabled={!connected || snapshot.busy || snapshot.configuring || working}
                  onChange={event => void perform('config', { configId: option.id, value: event.target.value })}>
                  {option.options.map(value => 'options' in value
                    ? <optgroup key={value.name} label={value.name}>{value.options.map(item => <option key={item.value} value={item.value}>{item.name}</option>)}</optgroup>
                    : <option key={value.value} value={value.value}>{value.name}</option>)}
                </select>)}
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
    {files && relative !== null ? <FilesPanel panelId="agy-workspace-files-panel" startPath={relative} workspaceRoot={root}
      onReference={(entry: FileEntry) => attachPath(entry.path)} onClose={() => setFiles(false)} /> : null}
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
        <button className="btn" type="button" disabled={!snapshot.messages.length} onClick={exportConversation}>{t('session.export')}</button>
        {agentCommands.some(command => command.name === 'goal') ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); setGoalDraft(''); }}>{t('session.goal')}</button> : null}
        {agentCommands.some(command => command.name === 'compact') ? <button className="btn" type="button" disabled={!commandReady}
          onClick={() => { setActions(false); void perform('prompt', { prompt: '/compact' }); }}>{t('session.compact')}</button> : null}
      </div>
    </Modal> : null}
    {goalDraft !== null ? <Modal title={t('session.goal')} onClose={() => setGoalDraft(null)}>
      <form className="agy-form" onSubmit={event => {
        event.preventDefault();
        if (!commandReady || !goalDraft.trim()) return;
        void perform('prompt', { prompt: '/goal ' + goalDraft.trim() }).then(ok => { if (ok) setGoalDraft(null); });
      }}>
        <textarea aria-label={t('agy.goalObjective')} value={goalDraft} maxLength={10000}
          onChange={event => setGoalDraft(event.target.value)} />
        <button className="btn primary" type="submit" disabled={!commandReady || !goalDraft.trim()}>{t('composer.run')}</button>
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
