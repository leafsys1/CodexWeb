import { attachMainFiles, clearSentDraft, mainComposer, setMainDraftField, updateMainComposer, useMainComposer } from './mainChatDraft';
import { useAutoGrowTextarea } from '../../components/useAutoGrowTextarea';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { ContextWindowUsage, EffectiveSettings, ModelInfo, PromptQueueState, SavedPrompt, SessionInfo, SessionSettings, SkillInfo } from '../../../../shared/api.js';
import { AttachButton, AttachmentChip, AttachmentProgress, pasteAttachments, type Attachment } from './ComposerAttachments';
export type { Attachment } from './ComposerAttachments';
import { Menu } from '../../components/Menu';
import { ErrorAlert } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { ModelPicker } from './ModelPicker';
import { ContextWindowMeter } from './ContextWindowMeter';
import { usePromptHistory } from './usePromptHistory';
import { CLIENT_COMMANDS, COMPOSER_COMMANDS, commandKey, ImageUrlDialog, MentionDialog, SkillsDialog, type ClientCommand } from './SessionTools';

export interface PromptExtras {
  mentions: string[];
  skills: string[];
  imageUrls: string[];
}

/** Commands that open a dialog instead of being sent as text. */
export type ToolDialog = 'settings' | 'review' | 'goal' | 'status' | 'diff';
const DIALOG_COMMANDS: Record<string, ToolDialog> = {
  '/model': 'settings',
  '/approvals': 'settings',
  '/sandbox': 'settings',
  '/network': 'settings',
  '/review': 'review',
  '/goal': 'goal',
  '/status': 'status',
  '/diff': 'diff',
};

export function Composer({
  session,
  projectRoot,
  models,
  effective,
  contextWindow,
  goalBar,
  running,
  canSteer,
  canStopExecution,
  disabledReason,
  attachments,
  setAttachments,
  mentions,
  setMentions,
  queue,
  savedPrompts,
  onSend,
  onQueue,
  onCommand,
  onSteer,
  onStop,
  onSettings,
  onTool,
  onSideChat,
  onClientCommand,
  onRemoveQueued,
  onResumeQueue,
  textareaRef,
  mobileCollapsed = false,
  onAfterSend,
}: {
  session: SessionInfo;
  projectRoot?: string;
  models: ModelInfo[];
  effective: EffectiveSettings | null;
  contextWindow: ContextWindowUsage | null;
  goalBar: ReactNode;
  running: boolean;
  canSteer: boolean;
  canStopExecution: boolean;
  disabledReason: string | null;
  attachments: Attachment[];
  setAttachments: (next: Attachment[] | ((prev: Attachment[]) => Attachment[])) => void;
  mentions: Array<{ path: string; name: string }>;
  setMentions: (next: Array<{ path: string; name: string }> | ((prev: Array<{ path: string; name: string }>) => Array<{ path: string; name: string }>)) => void;
  queue: PromptQueueState;
  savedPrompts: SavedPrompt[];
  onSend: (text: string, extras: PromptExtras) => Promise<void>;
  onQueue: (text: string, extras: PromptExtras) => Promise<void>;
  onCommand: (text: string) => Promise<void>;
  onSteer: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
  onSettings: (patch: Partial<SessionSettings>) => Promise<void>;
  onTool: (tool: ToolDialog) => void;
  onSideChat?: (prompt?: string) => void;
  onClientCommand: (cmd: ClientCommand) => void;
  onRemoveQueued: (id: string) => Promise<void>;
  onResumeQueue: () => Promise<void>;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  mobileCollapsed?: boolean;
  onAfterSend?: () => void;
}) {
  const { t } = useI18n();
  const { draft, upload:uploading, sending:busy, error }=useMainComposer(session.id);
  const {text,skills,imageUrls}=draft;
  const setText=(next:string)=>setMainDraftField(session.id,'text',next);
  const setSkills=(next: SkillInfo[] | ((prev:SkillInfo[])=>SkillInfo[]))=>setMainDraftField(session.id,'skills',next);
  const setImageUrls=(next:string[]|((prev:string[])=>string[]))=>setMainDraftField(session.id,'imageUrls',next);
  const setError=(error:unknown)=>updateMainComposer(session.id,{error});
  const [dialog, setDialog] = useState<'mention' | 'skills' | 'imageUrl' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [queueExpandedPref, setQueueExpandedPref] = useState<boolean | null>(null);
  const internalTextarea = useRef<HTMLTextAreaElement>(null);
  const textarea = textareaRef ?? internalTextarea;
  const promptHistory = usePromptHistory(session.id, textarea, setText, setError);
  const lastEditEscape=useRef(0);
  const menuList = useRef<HTMLUListElement>(null);
  useAutoGrowTextarea(textarea, text);

  useEffect(() => {
    setQueueExpandedPref(null);
  }, [session.id]);
  useEffect(() => {
    if (queue.queue.length === 0) setQueueExpandedPref(null);
  }, [queue.queue.length]);
  const queueExpanded = queueExpandedPref ?? (queue.queue.length <= 3);

  const canAttach = session.workspacePath !== null;
  const trimmed = text.trim();
  const isCommand = trimmed.startsWith('/') || trimmed.startsWith('!');
  const hasExtras = attachments.length + mentions.length + skills.length + imageUrls.length > 0;
  const planMode = session.settings.mode === 'plan';

  const changeSettings = (settings: Partial<SessionSettings>) => {
    setError(null);
    void onSettings(settings).catch(setError);
  };

  // Slash-command menu, including saved prompts as `/prompts:<name>`.
  const allCommands = useMemo(() => [
    ...COMPOSER_COMMANDS.filter((c) => c !== '/side' || onSideChat),
    ...savedPrompts.map((p) => `/prompts:${p.name}`),
  ], [savedPrompts, onSideChat]);
  const matches = useMemo(() => {
    if (promptHistory.browsing || menuDismissed || !/^[/!][a-z:_-]*$/i.test(text)) return [];
    return allCommands.filter((c) => c.startsWith(text) || (text === '!' && c === '!'));
  }, [text, menuDismissed, allCommands, promptHistory.browsing]);
  useEffect(() => setMenuIndex(0), [matches.length]);
  useEffect(() => {
    menuList.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [menuIndex]);
  useEffect(() => setMenuDismissed(false), [text === '']); // eslint-disable-line react-hooks/exhaustive-deps

  const describe = (c: string) => {
    if (c.startsWith('/prompts:')) return savedPrompts.find((p) => `/prompts:${p.name}` === c)?.description || t('cmd.prompts');
    return t(commandKey(c));
  };

  const pickCommand = (name: string) => {
    if (name === '/side' && onSideChat) {
      setText('');
      onSideChat();
      return;
    }
    if (name.startsWith('/prompts:')) {
      const p = savedPrompts.find((x) => `/prompts:${x.name}` === name);
      setText(p ? p.content.trim() : '');
      textarea.current?.focus();
      return;
    }
    const tool = DIALOG_COMMANDS[name];
    if (tool) {
      setText('');
      onTool(tool);
      return;
    }
    if (name === '/mention') {
      setText('');
      setDialog('mention');
      return;
    }
    if (name === '/skills') {
      setText('');
      setDialog('skills');
      return;
    }
    if ((CLIENT_COMMANDS as readonly string[]).includes(name)) {
      setText('');
      onClientCommand(name as ClientCommand);
      return;
    }
    setText(name === '!' ? '!' : `${name} `);
    textarea.current?.focus();
  };

  const run = async (fn: () => Promise<void>, clear: () => void) => {
    if(mainComposer(session.id).sending)return;
    updateMainComposer(session.id,{sending:true,error:null});
    try {
      await fn();
      clear();
      onAfterSend?.();
    } catch (err) {
      setError(err);
    } finally {
      updateMainComposer(session.id,{sending:false});
    }
  };

  const extras = (): PromptExtras => ({ mentions: mentions.map((m) => m.path), skills: skills.map((s) => s.name), imageUrls });
  const clearAll = () => clearSentDraft(session.id,draft);
  const clearText = () => {if(mainComposer(session.id).draft.text===text)setText('');};

  const submit = async (mode: 'send' | 'steer' | 'queue' = 'send') => {
    if (busy || uploading || mainComposer(session.id).upload) return;
    if (isCommand) {
      const name = trimmed.split(/\s/, 1)[0]!;
      if (name === '/side' && onSideChat) {
        onSideChat(trimmed.slice(name.length).trim() || undefined);
        setText('');
        return;
      }
      if ((CLIENT_COMMANDS as readonly string[]).includes(name) && trimmed === name) {
        setText('');
        onClientCommand(name as ClientCommand);
        return;
      }
      if (trimmed.length > 1) await run(() => onCommand(trimmed), clearText);
      return;
    }
    if (disabledReason) return;
    if (!trimmed && !hasExtras) return;
    if (running && canSteer && mode !== 'queue' && !hasExtras) {
      if (trimmed) await run(() => onSteer(trimmed), clearText);
      return;
    }
    if (running) {
      await run(() => onQueue(text, extras()), clearAll);
      return;
    }
    await run(() => onSend(text, extras()), clearAll);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter confirms an IME candidate while composition is active, including
    // browsers that report keyCode 229 instead of isComposing on that keydown.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if(e.key==='Escape'&&!trimmed&&!hasExtras&&!running&&!busy&&!uploading){
      const now=Date.now();
      if(now-lastEditEscape.current<600){
        const buttons=[...(e.currentTarget.closest('.main')?.querySelectorAll<HTMLButtonElement>('.msg-edit:not(:disabled)')??[])];
        const last=buttons.at(-1);if(last){e.preventDefault();last.click();}
        lastEditEscape.current=0;
      }else lastEditEscape.current=now;
      return;
    }
    lastEditEscape.current=0;
    if (matches.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.repeat) return;
        pickCommand(matches[menuIndex] ?? matches[0]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }
    if (promptHistory.onKey(e)) return;
    if (e.key === 'Enter' && !e.altKey && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (e.repeat) return;
      void submit(e.shiftKey && (e.ctrlKey || e.metaKey) ? 'steer' : 'send');
    }
  };

  const upload = (files:File[])=>{if(!disabledReason)void attachMainFiles(session,files);};

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.files.length || !canAttach) return;
    e.preventDefault();
    setDragging(false);
    void upload(Array.from(e.dataTransfer.files));
  };

  const sendsSteer = running && canSteer && !isCommand && !hasExtras;
  const sendLabel = isCommand ? t('composer.run') : running && !sendsSteer ? t('composer.queue') : t('composer.send');
  const sendDisabled = busy || !!uploading || (isCommand ? trimmed.length < 2 : Boolean(disabledReason) || (!trimmed && !hasExtras));

  return (
    <div className={`composer${mobileCollapsed ? ' mobile-composer-collapsed' : ''}`}>
      <div className="composer-inner">
        {queue.queue.length > 0 ? (
          <div className={`queue-list${queueExpanded ? '' : ' is-collapsed'}`} aria-label={t('queue.title')}>
            <div className="queue-head">
              <button
                type="button"
                className="queue-toggle"
                aria-expanded={queueExpanded}
                aria-label={t(queueExpanded ? 'queue.collapse' : 'queue.expand')}
                title={t(queueExpanded ? 'queue.collapse' : 'queue.expand')}
                onClick={() => setQueueExpandedPref((prev) => !(prev ?? (queue.queue.length <= 3)))}
              >
                <Icon name={queueExpanded ? 'chevronDown' : 'chevronRight'} size={13} />
                <Icon name="layers" size={14} />
                <span role="status">{t(queue.paused ? 'queue.paused' : queue.waitingForMemory ? 'queue.waitingForMemory'
                  : queue.waitingForCapacity ? 'queue.waitingForCapacity' : 'queue.title')}</span>
                <span className="queue-count">{queue.queue.length}</span>
              </button>
              {queue.paused && !running ? (
                <button type="button" className="btn small" onClick={() => void onResumeQueue().catch(setError)}>
                  <Icon name="play" size={13} />
                  {t('queue.resume')}
                </button>
              ) : null}
            </div>
            {queue.blocked ? <div className="queue-item muted" role="status">{t(`error.${queue.blocked}`)}</div> : null}
            {queueExpanded ? (
              <div className="queue-items">
                {queue.queue.map((q) => (
                  <div className="queue-item" key={q.id}>
                    <span className="clip-text">{q.text || t('queue.attachmentsOnly')}</span>
                    <button type="button" className="btn ghost icon small" onClick={() => void onRemoveQueued(q.id).catch(setError)} aria-label={t('queue.remove')} title={t('queue.remove')}>
                      <Icon name="x" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {disabledReason ? (
          <div className="alert warn">
            <Icon name="alert" />
            {disabledReason}
          </div>
        ) : null}
        {goalBar}
        <div
          className={`composer-card ${dragging ? 'dragging' : ''} ${planMode ? 'plan' : ''}`}
          onDragOver={(e) => {
            if (canAttach && e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          {hasExtras ? (
            <div className="chips">
              {attachments.map(a => <AttachmentChip key={`a:${a.path}`} file={a} sessionId={session.id}
                onRemove={() => setAttachments(prev => prev.filter(x => x.path !== a.path))} />)}
              {mentions.map((m) => (
                <span className="chip" key={`m:${m.path}`}>
                  <Icon name="at" size={14} />
                  <span title={m.path}>{m.name}</span>
                  <button type="button" onClick={() => setMentions((prev) => prev.filter((x) => x.path !== m.path))} aria-label={t('composer.removeAttachment', { name: m.name })}>
                    <Icon name="x" size={14} />
                  </button>
                </span>
              ))}
              {skills.map((s) => (
                <span className="chip" key={`s:${s.name}`}>
                  <Icon name="sparkle" size={14} />
                  <span title={s.description}>{s.name}</span>
                  <button type="button" onClick={() => setSkills((prev) => prev.filter((x) => x.name !== s.name))} aria-label={t('composer.removeAttachment', { name: s.name })}>
                    <Icon name="x" size={14} />
                  </button>
                </span>
              ))}
              {imageUrls.map((u) => (
                <span className="chip" key={`u:${u}`}>
                  <Icon name="link" size={14} />
                  <span title={u}>{u.replace(/^https:\/\//, '')}</span>
                  <button type="button" onClick={() => setImageUrls((prev) => prev.filter((x) => x !== u))} aria-label={t('composer.removeAttachment', { name: u })}>
                    <Icon name="x" size={14} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          {uploading ? <AttachmentProgress upload={uploading} /> : null}
          <div className="composer-field">
            {matches.length > 0 ? (
              <ul className="cmd-menu" role="listbox" aria-label={t('commands.title')} ref={menuList}>
                {matches.map((c, i) => (
                  <li key={c} role="option" aria-selected={i === menuIndex}>
                    <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => pickCommand(c)} onMouseEnter={() => setMenuIndex(i)}>
                      <span className="mono">{c}</span>
                      <span className="muted">{describe(c)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className="sr-only" htmlFor={`composer-text-${session.id}`}>
              {running ? t('composer.steerPlaceholder') : t('composer.placeholder')}
            </label>
            <textarea
              id={`composer-text-${session.id}`}
              ref={textarea}
              value={text}
              onChange={(e) => {
                promptHistory.reset();
                setText(e.target.value);
              }}
              onBlur={promptHistory.reset}
              onCompositionStart={promptHistory.reset}
              onPointerDown={promptHistory.reset}
              onKeyDown={onKey}
              onPaste={event => { if (canAttach) pasteAttachments(event, upload); }}
              placeholder={running ? t('composer.steerPlaceholder') : t('composer.placeholder')}
              rows={2}
              enterKeyHint="send"
              aria-autocomplete="list"
              aria-expanded={matches.length > 0}
            />
          </div>
          <div className="composer-bar">
            <button type="button" className={`btn ghost small${projectRoot ? ' project-skill-trigger' : ''}`} disabled={Boolean(disabledReason)}
              aria-label={t(projectRoot ? 'projects.skills' : 'composer.useSkill')}
              onClick={() => setDialog('skills')}>
              <Icon name="sparkle" size={16} />
              <span className="phone-compact-label">{t(projectRoot ? 'projects.skills' : 'composer.useSkill')}</span>
            </button>
            <AttachButton available={canAttach} disabled={busy || !!disabledReason} onFiles={upload} />
            <Menu
              label={t('composer.addContext')}
              icon="plus"
              items={[
                { label: t('composer.mentionFile'), icon: 'at', onSelect: () => setDialog('mention'), disabled: !canAttach },
                { label: t('composer.imageLink'), icon: 'link', onSelect: () => setDialog('imageUrl') },
              ]}
            />
            <span className="bar-sep" />
            <ContextWindowMeter usage={contextWindow} />
            <ModelPicker models={models} settings={session.settings} effective={effective} running={running} onChange={changeSettings} />
            <button
              type="button"
              className={`chip-btn plan-toggle ${planMode ? 'on' : ''}`}
              aria-label={t('composer.plan')}
              aria-pressed={planMode}
              title={t('composer.planHint')}
              onClick={() => changeSettings({ mode: planMode ? 'default' : 'plan' })}
            >
              <Icon name="listCheck" size={14} />
              <span className="phone-compact-label">{t('composer.plan')}</span>
            </button>
            <span className="spacer" />
            {running ? (
              <>
                <button type="button" className="btn ghost small" onClick={() => void submit('queue')} disabled={busy || !!uploading || (!trimmed && !hasExtras) || isCommand || !!disabledReason} aria-label={t('composer.queue')} title={t('composer.queueHint')}>
                  <Icon name="layers" size={14} />
                  <span className="phone-compact-label">{t('composer.queue')}</span>
                </button>
              </>
            ) : null}
            {canStopExecution ? <button type="button" className="stop-btn" disabled={busy || !!disabledReason} onClick={() => void run(onStop, () => {})} aria-label={t('composer.stop')} title={t('composer.stop')}>
              <Icon name="stop" size={16} />
            </button> : null}
            {!canStopExecution || !sendDisabled ? (
              <button
                type="button"
                className={`send-btn ${running && !sendsSteer && !isCommand ? 'queue' : ''}`}
                onClick={() => void submit('send')}
                disabled={sendDisabled}
                aria-label={sendLabel}
                title={`${sendLabel} · ${t('composer.hint')}`}
              >
                <Icon name={isCommand ? 'terminal' : 'arrowUp'} size={17} />
              </button>
            ) : null}
          </div>
        </div>
        <ErrorAlert error={error} />
      </div>
      {dialog === 'mention' ? (
        <MentionDialog sessionId={session.id} onClose={() => setDialog(null)} onPick={(f) => setMentions((prev) => (prev.some((x) => x.path === f.path) ? prev : [...prev, f]))} />
      ) : null}
      {dialog === 'skills' ? (
        <SkillsDialog sessionId={session.id} projectRoot={projectRoot} onClose={() => setDialog(null)} onPick={(s) => setSkills((prev) => (prev.some((x) => x.name === s.name) ? prev : [...prev, s]))} />
      ) : null}
      {dialog === 'imageUrl' ? <ImageUrlDialog onClose={() => setDialog(null)} onAdd={(u) => setImageUrls((prev) => (prev.includes(u) ? prev : [...prev, u]))} /> : null}
    </div>
  );
}
