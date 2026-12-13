import type { MainDraft } from './mainChatDraft';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ReadableImage } from '../../components/ImageViewer';
import { copyToClipboard, registerCopyableMessage } from '../../clipboard';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import type { ApprovalDecision, ApprovalInfo, AutoReview, ConversationOutlineItem, MediaRef, PendingQuestion, SessionInfo, TranscriptEntry, TurnEndData, TurnKind } from '../../../../shared/api.js';
import type { FileUpdateChange, ThreadItem, TurnPlanStep, UserInput } from '../../../../shared/codex.js';
import { fileUrl, post } from '../../api';
import { ErrorAlert, Spinner } from '../../components/ui';
import { SaveKnowledgeButton } from '../../components/ReadingSuite';
import { MessageTime } from '../../components/MessageTime';
import { fmtBytes, fmtCompact, fmtDuration, fmtRelative } from '../../format';
import { useSignedInKey } from '../../auth';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { AsyncQuestions, QuestionCard, QuestionLog } from './Questions';
import { asyncQuestions } from './asyncQuestions';
import { entryTurnKey, groupLiveProcessItems, groupProcessEntries, latestReasoningSummary, liveProcessSummary, omitLiveDuplicates, processFailureCount, reasoningSummaryText, reasoningText } from './transcriptProcess';
import { messageStamp, storedMessageStamp, turnEndStamp, type MessageStamp } from './messageTimes';
import type { LiveTurn } from './useSessionStream';
import { isProcessOpen, saveProcessOpen } from './conversationViewState';

export interface TurnActions {
  fork?: (turnId: string) => void;
  rewind?: (turnId: string) => void;
  edit?: (turnId:string,draft:MainDraft)=>void;
  /** A turn is running: history can't be changed. */
  busy: boolean;
}

export interface ViewContext {
  session: SessionInfo;
  workspaceRoot: string | null;
  readOnly?: boolean;
  actions?: TurnActions | null;
  answerAsync?: (text: string) => Promise<void>;
  liveAsyncItemIds?: ReadonlySet<string>;
  turnOutline?: ReadonlyMap<string, Pick<ConversationOutlineItem, 'ended' | 'entryId'>>;
}

/** Workspace-relative path of an absolute path, if it is inside the workspace. */
export function toWorkspacePath(ctx: ViewContext, abs: string): string | null {
  const root = ctx.workspaceRoot;
  if (!root) return null;
  if (abs === root) return '';
  return abs.startsWith(root + '/') ? abs.slice(root.length + 1) : null;
}

function shortPath(ctx: ViewContext, abs: string): string {
  const cwd = ctx.session.cwd;
  return abs.startsWith(cwd + '/') ? abs.slice(cwd.length + 1) : abs;
}

export function mediaUrl(ref: MediaRef, sessionId: string): string {
  return ref.source === 'store' ? `/api/media/${ref.path.split('/').map(encodeURIComponent).join('/')}` : fileUrl(ref.path, 'view', sessionId);
}

function Markdown({ text, ctx, visualItemId, visualReady }: { text: string; ctx: ViewContext; visualItemId?: string; visualReady?: boolean }) {
  return <ConversationMarkdown text={text} workspace={{
    root: ctx.workspaceRoot, base: ctx.session.workspacePath, sessionId: ctx.session.id, codexCitations: true,
  }} visualItemId={visualItemId} visualReady={visualReady} />;
}

function CopyText({ text, showLabel = false }: { text: string; showLabel?: boolean }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={showLabel ? `btn ghost small msg-copy msg-copy-pill${done ? ' copied' : ''}` : `btn ghost icon small msg-copy${done ? ' copied' : ''}`}
      disabled={!text}
      aria-label={t(done ? 'common.copied' : 'common.copy')}
      title={done ? t('common.copied') : t('common.copy')}
      onClick={() =>
        void copyToClipboard(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        })
      }
    >
      <Icon name={done ? 'check' : 'copy'} size={14} />
      {showLabel ? <span>{t(done ? 'common.copied' : 'common.copy')}</span> : null}
    </button>
  );
}

function MessageActions({ text, stamp, showTime = true, showCopy = true, copyLabel = false, saveCard, onEdit, editReason }: {
  text: string;
  stamp?: MessageStamp | null;
  showTime?: boolean;
  showCopy?: boolean;
  copyLabel?: boolean;
  saveCard?: { app: 'codex' | 'agy'; sessionId: string; sessionTitle: string; messageKey: string } | null;
  onEdit?: () => void;
  editReason?: string;
}) {
  const {t}=useI18n();
  if (!showCopy && !saveCard && !onEdit && !editReason && (!showTime || !stamp)) return null;
  return <div className={`message-actions${copyLabel ? ' always-visible' : ''}`}>
    {showCopy ? <CopyText text={text} showLabel={copyLabel} /> : null}
    {saveCard && text ? <SaveKnowledgeButton app={saveCard.app} sessionId={saveCard.sessionId} sessionTitle={saveCard.sessionTitle} messageKey={saveCard.messageKey} markdown={text} /> : null}
    {onEdit || editReason ? (
      <button type="button" className="btn ghost icon small msg-edit" aria-label={editReason ?? t('turn.editMessage')}
        title={editReason ?? t('turn.editMessage')} aria-disabled={Boolean(editReason)} onClick={editReason ? undefined : onEdit}>
        <Icon name="edit" size={15} />
      </button>
    ) : null}
    {showTime ? <MessageTime stamp={stamp} /> : null}
  </div>;
}

export function MediaTile({ media, sessionId, single }: { media: MediaRef; sessionId: string; single?: boolean }) {
  const { t } = useI18n();
  const url = mediaUrl(media, sessionId);
  const download = media.source === 'workspace' ? fileUrl(media.path, 'download', sessionId) : url;
  const [natural,setNatural]=useState<{width:number;height:number}|null>(null);
  return (
    <figure className={`media-tile ${single ? 'media-single' : ''}${media.kind==='image'?' media-image-tile':''}`} style={{ margin: 0, ...(natural ? {'--image-natural-width':`${natural.width}px`} : {}) } as CSSProperties}>
      {media.kind === 'image' ? (
        <ReadableImage source={{url,name:media.name,download}} onSize={setNatural}/>
      ) : media.kind === 'video' ? (
        <video src={url} controls preload="metadata" playsInline />
      ) : (
        <audio src={url} controls preload="metadata" />
      )}
      <figcaption className="caption">
        <Icon name={media.kind === 'image' ? 'image' : media.kind === 'video' ? 'video' : 'audio'} size={14} />
        <span title={media.path}>{media.name}</span>
        {natural ? <small className="muted media-dimensions">{natural.width}×{natural.height}</small> : null}
        {media.size !== null ? <small className="muted">{fmtBytes(t, media.size)}</small> : null}
        <a className="btn ghost icon small" href={download} download aria-label={`${t('common.download')} ${media.name}`}>
          <Icon name="download" size={14} />
        </a>
      </figcaption>
    </figure>
  );
}

function AutoCollectedMedia({ files, sessionId }: { files: MediaRef[]; sessionId: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (files.length === 0) return null;
  return (
    <details className="turn-process auto-collected-media" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><Icon name="chevronRight" size={14} className="chev" /><span>{t('turn.media', { count: files.length })}</span></summary>
      {open ? <div className="turn-process-items"><MediaGrid media={files} sessionId={sessionId} /></div> : null}
    </details>
  );
}

function MediaGrid({ media, sessionId }: { media: MediaRef[]; sessionId: string }) {
  if (media.length === 0) return null;
  if (media.length === 1) return <MediaTile media={media[0]!} sessionId={sessionId} single />;
  return (
    <div className="media-grid">
      {media.map((m) => (
        <MediaTile key={`${m.source}:${m.path}`} media={m} sessionId={sessionId} />
      ))}
    </div>
  );
}

export function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n');
  return (
    <pre className="diff">
      {lines.map((l, i) => (
        <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : undefined}>
          {l || ' '}
        </div>
      ))}
    </pre>
  );
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  if (status === 'inProgress') return <span className="spinner" aria-label={t('turn.commandRunning')} />;
  if (status === 'declined') return <span className="badge warn">{t('turn.declined')}</span>;
  if (status === 'failed') return <span className="badge bad">{t('turn.failed')}</span>;
  return null;
}

function Collapsible({ head, children, open }: { head: React.ReactNode; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="item-card" open={open}>
      <summary>
        <Icon name="chevronRight" size={14} className="chev" />
        {head}
      </summary>
      <div className="item-body">{children}</div>
    </details>
  );
}

export function UserBubble({ content, prompt, ctx, stamp, editTurnId, awaitingTurnEnd }: {
  content?: UserInput[];
  prompt?: string;
  ctx: ViewContext;
  stamp?: MessageStamp | null;
  editTurnId?: string;
  awaitingTurnEnd?: boolean;
}) {
  const { t } = useI18n();
  const texts = content?.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text) ?? [];
  const images = content?.filter((c) => c.type === 'localImage').map((c) => (c as { path: string }).path) ?? [];
  const raw = texts.join('\n') || prompt || '';
  const note = '\n\n[Attached files in the workspace: ';
  const noteStart = raw.endsWith(']') ? raw.lastIndexOf(note) : -1;
  const text = noteStart < 0 ? raw : raw.slice(0, noteStart);
  const filePaths = noteStart < 0 ? '' : raw.slice(noteStart + note.length, -1).replace(/\\/g, '/');
  const root = ctx.workspaceRoot?.replace(/\\/g, '/').replace(/\/$/, '');
  const prefix = root === undefined ? null : root + '/';
  // The server lists absolute paths. Split at the next workspace root so a
  // comma or closing bracket in an uploaded filename stays part of the name.
  const documents = prefix && filePaths.startsWith(prefix)
    ? filePaths.slice(prefix.length).split(', ' + prefix).filter(rel => rel && !rel.split('/').includes('..'))
    : [];
  const edit = editTurnId && ctx.actions?.edit ? () => {
    const paths=[...new Set([...documents,...images.map(p=>toWorkspacePath(ctx,p)).filter((p):p is string=>p!==null)])];
    const input=(content??[]) as Array<Record<string,unknown>>;
    const mentions=input.filter(c=>c.type==='mention').flatMap(c=>{const p=c.path;if(typeof p!=='string')return [];const rel=toWorkspacePath(ctx,p);return rel!==null?[{path:rel,name:typeof c.name==='string'?c.name:rel.split('/').pop()||rel}]:[];});
    const skills=input.filter(c=>c.type==='skill').flatMap(c=>typeof c.name==='string'?[{name:c.name,path:typeof c.path==='string'?c.path:'',description:'',scope:'',enabled:true}]:[]);
    const imageUrls=input.filter(c=>c.type==='image'&&typeof c.url==='string').map(c=>c.url as string);
    ctx.actions?.edit?.(editTurnId,{text,attachments:paths.map(path=>({path,name:path.split('/').pop()||path,size:0})),mentions,skills,imageUrls});
  }:undefined;
  let editReason: string | undefined;
  if (ctx.actions?.edit && (edit || awaitingTurnEnd)) {
    if (ctx.actions.busy) editReason = t('turn.editWhileRunning');
    else if (awaitingTurnEnd) editReason = t('turn.editUntilHistoryComplete');
  }
  return (
    <div className="msg-user-block">
    <div className="msg-user">
      {text}
      {documents.length > 0 || images.length > 0 ? (
        <div className="attachments">
          {documents.map((rel, index) => (
            <a className="chip" key={`doc-${index}`} href={fileUrl(rel, 'download', ctx.session.id)} title={rel.split('/').pop()}>
              <Icon name="file" size={14} /><span>{rel.split('/').pop()}</span>
            </a>
          ))}
          {images.map((p) => {
            const rel = toWorkspacePath(ctx, p);
            return rel !== null ? (
              <a key={p} href={fileUrl(rel, 'view', ctx.session.id)} target="_blank" rel="noopener noreferrer">
                <img src={fileUrl(rel, 'view', ctx.session.id)} alt={t('turn.attachedImage')} loading="lazy" />
              </a>
            ) : (
              <span key={p} className="chip">
                <Icon name="image" size={14} />
                <span>{p.split('/').pop()}</span>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
    <MessageActions text={text} stamp={stamp} onEdit={edit} editReason={editReason} />
    </div>
  );
}

export const ItemView = memo(function ItemView({
  item,
  media,
  done,
  partial,
  progress,
  live = false,
  stamp,
  final = false,
  editTurnId,
  awaitingTurnEnd,
  ctx,
}: {
  item: ThreadItem & Record<string, any>;
  media: MediaRef[];
  done: boolean;
  partial?: boolean;
  progress?: string | null;
  live?: boolean;
  stamp?: MessageStamp | null;
  final?: boolean;
  editTurnId?: string;
  awaitingTurnEnd?: boolean;
  ctx: ViewContext;
}) {
  const { t } = useI18n();
  switch (item.type) {
    case 'userMessage':
      return <UserBubble content={item.content as UserInput[]} ctx={ctx} stamp={stamp} editTurnId={editTurnId} awaitingTurnEnd={awaitingTurnEnd} />;
    case 'agentMessage': {
      const questions = asyncQuestions(item);
      if (questions.length) return <div className="msg-agent">{ctx.readOnly ? <div className="approval question">
        <h3><Icon name="help" size={16}/>{t('question.title')}</h3>
        {questions.map((question, index) => <p key={index}>{question.title}</p>)}
      </div> : <AsyncQuestions sessionId={ctx.session.id} itemId={item.id} questions={questions} autoOpen={live && done} onAnswer={ctx.answerAsync} />}<MessageActions text={String(item.text ?? '')} stamp={stamp} /></div>;
      const finalMessage = final || item.phase === 'final_answer';
      const replyText = String(item.text ?? '');
      return (
        <div className="msg-agent" ref={el => registerCopyableMessage(el, finalMessage ? replyText : undefined)}>
          <Markdown text={replyText} ctx={ctx} visualItemId={item.id} visualReady={done} />
          {partial ? <div className="muted">{t('turn.partial')}</div> : null}
          {done || stamp ? (
            <MessageActions
              text={replyText}
              stamp={stamp}
              showTime={!finalMessage}
              showCopy={finalMessage}
              copyLabel={finalMessage}
              saveCard={finalMessage ? {
                app: 'codex',
                sessionId: ctx.session.id,
                sessionTitle: ctx.session.title || ctx.session.id,
                messageKey: item.id,
              } : null}
            />
          ) : null}
        </div>
      );
    }
    case 'reasoning': {
      const nativeSummary = reasoningSummaryText(item);
      if (nativeSummary) {
        return (
          <div className="reasoning reasoning-summary">
            <Markdown text={nativeSummary} ctx={ctx} />
            {!done ? <span className="spinner" aria-label={t('turn.thinking')} /> : null}
          </div>
        );
      }
      // Other reported reasoning items stay in the execution details.
      const summary = reasoningText(item);
      if (!summary) return done ? null : <Spinner label={t('turn.thinking')} />;
      return (
        <Collapsible head={<><Icon name="brain" size={15} /><span className="label">{t('turn.thinking')}</span>{!done ? <span className="spinner" /> : null}</>}>
          <div className="reasoning">
            <Markdown text={summary} ctx={ctx} />
          </div>
        </Collapsible>
      );
    }
    case 'plan':
      return (
        <div className="item-card plan-card">
          <div className="item-head">
            <Icon name="check" size={15} />
            <span className="label">{t('turn.plan')}</span>
          </div>
          <div className="item-body">
            <Markdown text={String(item.text ?? '')} ctx={ctx} />
          </div>
        </div>
      );
    case 'commandExecution': {
      const output = String(item.aggregatedOutput ?? '');
      return (
        <Collapsible
          head={
            <>
              <Icon name="terminal" size={15} />
              <span className="cmd" title={String(item.command)}>
                {String(item.command)}
              </span>
              <StatusBadge status={String(item.status)} />
              {item.exitCode !== null && item.exitCode !== undefined ? (
                <span className={`badge ${item.exitCode === 0 ? 'good' : 'bad'}`}>{t('turn.exitCode', { code: item.exitCode })}</span>
              ) : null}
              {item.durationMs ? <span className="muted nowrap">{fmtDuration(t, item.durationMs)}</span> : null}
            </>
          }
        >
          {item.cwd && item.cwd !== ctx.session.cwd ? <div className="muted mono">{String(item.cwd)}</div> : null}
          {output ? <pre className="output">{output}</pre> : <span className="muted">{t('turn.noOutput')}</span>}
        </Collapsible>
      );
    }
    case 'fileChange': {
      const changes = (item.changes as FileUpdateChange[] | undefined) ?? [];
      return (
        <Collapsible
          head={
            <>
              <Icon name="edit" size={15} />
              <span className="label">{t('turn.fileChanges')}</span>
              <span className="cmd">{changes.map((c) => shortPath(ctx, c.path)).join(', ')}</span>
              <StatusBadge status={String(item.status)} />
            </>
          }
        >
          {changes.map((c, i) => (
            <div key={i} style={{ marginBottom: 8 }}>
              <div className="row" style={{ marginBottom: 4 }}>
                <span className="badge info">
                  {c.kind.type === 'add' ? t('turn.fileAdded') : c.kind.type === 'delete' ? t('turn.fileDeleted') : t('turn.fileUpdated')}
                </span>
                <span className="mono">{shortPath(ctx, c.path)}</span>
                {c.kind.type === 'update' && c.kind.move_path ? <span className="muted">{t('turn.fileMoved', { path: shortPath(ctx, c.kind.move_path) })}</span> : null}
              </div>
              {c.diff ? <DiffView diff={c.diff} /> : null}
            </div>
          ))}
        </Collapsible>
      );
    }
    case 'webSearch':
      return (
        <div className="approval-log">
          <Icon name="search" size={14} />
          {t('turn.webSearch', { query: String(item.query ?? '') })}
        </div>
      );
    case 'mcpToolCall':
      return (
        <Collapsible
          head={
            <>
              <Icon name="sparkle" size={15} />
              <span className="cmd">{t('turn.toolCall', { server: String(item.server), tool: String(item.tool) })}</span>
              <StatusBadge status={String(item.status)} />
              {!done && progress ? <span className="muted clip-text">{progress}</span> : null}
              {item.durationMs ? <span className="muted nowrap">{fmtDuration(t, item.durationMs)}</span> : null}
            </>
          }
        >
          <pre className="output">{JSON.stringify(item.arguments, null, 2)}</pre>
          {item.error ? <div className="alert error">{String(item.error.message)}</div> : null}
          {item.result ? <pre className="output">{JSON.stringify(item.result.content, null, 2)}</pre> : null}
        </Collapsible>
      );
    case 'subAgentActivity': {
      const kind = String(item.kind ?? '');
      const label = kind === 'started' ? t('turn.subAgentStarted') : kind === 'interacted' ? t('turn.subAgentInteracted')
        : kind === 'completed' ? t('turn.subAgentCompleted') : kind === 'interrupted' ? t('turn.subAgentInterrupted') : t('turn.subAgent');
      const agent = String(item.agentPath || item.agentThreadId || '');
      const model = [item.model, item.reasoningEffort].filter(Boolean).join(' / ');
      return <div className="approval-log">
        <Icon name="sparkle" size={14} />
        {label}
        {agent ? <code className="cmd" title={agent}>{agent}</code> : null}
        {model ? <span className="muted">{model}</span> : null}
      </div>;
    }
    case 'imageView':
    case 'imageGeneration':
      return (
        <div>
          <div className="approval-log" style={{ marginBottom: 6 }}>
            <Icon name="image" size={14} />
            {item.type === 'imageView' ? t('turn.imageViewed') : t('turn.imageGenerated')}
            {item.type === 'imageGeneration' && item.revisedPrompt ? <span className="muted">— {String(item.revisedPrompt)}</span> : null}
          </div>
          {media.length > 0 ? <MediaGrid media={media} sessionId={ctx.session.id} /> : <span className="muted mono">{String(item.path ?? item.savedPath ?? '')}</span>}
        </div>
      );
    case 'sleep': {
      const duration = typeof item.durationMs === 'number' ? fmtDuration(t, item.durationMs) : '';
      return <div className="approval-log muted">
        {!done ? <span className="spinner" aria-hidden="true" /> : <Icon name="pauseCircle" size={14} />}
        {t(done ? 'turn.waited' : 'turn.waiting')}
        {duration ? <span>· {duration}</span> : null}
      </div>;
    }
    case 'contextCompaction':
      return <div className="approval-log">{t('turn.compacted')}</div>;
    default:
      return <div className="approval-log muted">{t('turn.unknownItem', { type: item.type })}</div>;
  }
});

function PlanView({ steps }: { steps: TurnPlanStep[] }) {
  const { t } = useI18n();
  if (steps.length === 0) return null;
  return (
    <div className="item-card">
      <div className="item-head">
        <Icon name="check" size={15} />
        <span className="label">{t('turn.plan')}</span>
      </div>
      <ul className="plan item-body">
        {steps.map((s, i) => (
          <li key={i} className={s.status === 'completed' ? 'done' : undefined}>
            {s.status === 'completed' ? <Icon name="check" size={14} /> : s.status === 'inProgress' ? <span className="spinner" /> : <span className="dot" />}
            {s.step}
          </li>
        ))}
      </ul>
    </div>
  );
}

const KIND_KEYS = { review: 'turn.kind.review', compact: 'turn.kind.compact', shell: 'turn.kind.shell', auto: 'turn.kind.auto' } as const;

function KindBadge({ kind }: { kind: TurnKind | undefined }) {
  const { t } = useI18n();
  if (!kind || kind === 'prompt') return null;
  return <span className="badge info">{t(KIND_KEYS[kind])}</span>;
}

function TurnFooter({ end, turnId, ctx, stamp }: { end: TurnEndData; turnId: string | null; ctx: ViewContext; stamp: MessageStamp | null }) {
  const { t, lang } = useI18n();
  const tone = end.status === 'completed' ? '' : end.status === 'interrupted' ? 'warn' : 'bad';
  const actions = ctx.actions;
  return (
    <>
      {end.error && end.status !== 'interrupted' ? (
        <div className="alert error turn-error" role="note">
          <Icon name="alert" />
          <div>
            <strong>{t(`status.${end.status}`)}</strong> — {end.error}
          </div>
        </div>
      ) : null}
      <div className="turn-foot">
        <KindBadge kind={end.kind} />
        {tone ? <span className={`badge ${tone}`}>{t(`status.${end.status}`)}</span> : null}
        {end.durationMs !== null ? <span>{fmtDuration(t, end.durationMs)}</span> : null}
        {end.usage ? <span>{t('turn.tokens', { input: fmtCompact(lang, end.usage.inputTokens), output: fmtCompact(lang, end.usage.outputTokens) })}</span> : null}
        {end.model && (end.modelSource === 'turn_context' || end.modelSource === 'rerouted') ? <span className="turn-model">{end.model}{end.effort ? ` / ${end.effort}` : ''}</span> : end.model ? <span className="turn-model">{t('requests.legacyModel', { model: end.model })}</span> : end.modelSource === 'unknown' ? <span className="turn-model">{t('turn.modelUnconfirmed')}</span> : null}
        <MessageTime stamp={stamp} />
        {actions && (actions.fork || actions.rewind) && turnId && ctx.session.threadId ? (
          <span className="turn-actions">
            {actions.fork ? <button type="button" className="btn ghost small" disabled={actions.busy} onClick={() => actions.fork!(turnId)} title={t('turn.forkHint')}>
              <Icon name="fork" size={14} />
              {t('turn.fork')}
            </button> : null}
            {actions.rewind ? <button type="button" className="btn ghost small" disabled={actions.busy} onClick={() => actions.rewind!(turnId)} title={t('turn.rewindHint')}>
              <Icon name="undo" size={14} />
              {t('turn.rewind')}
            </button> : null}
          </span>
        ) : null}
      </div>
    </>
  );
}

const OUTCOME_KEYS = {
  accept: 'approval.outcome.accept',
  acceptForSession: 'approval.outcome.acceptForSession',
  acceptAlways: 'approval.outcome.acceptAlways',
  applyNetworkRule: 'approval.outcome.applyNetworkRule',
  decline: 'approval.outcome.decline',
  cancel: 'approval.outcome.cancel',
  timeout: 'approval.outcome.timeout',
  cancelled: 'approval.outcome.cancelled',
} as const;
const ALLOWED_OUTCOMES = new Set(['accept', 'acceptForSession', 'acceptAlways', 'applyNetworkRule']);

function ApprovalLog({ data }: { data: { kind: string; command: string | null; outcome: keyof typeof OUTCOME_KEYS; auto?: boolean } }) {
  const { t } = useI18n();
  return (
    <div className="approval-log">
      <Icon name={ALLOWED_OUTCOMES.has(data.outcome) ? 'check' : 'x'} size={14} />
      <span>{data.auto ? t('approval.outcome.auto') : t(OUTCOME_KEYS[data.outcome] ?? 'approval.outcome.decline')}</span>
      {data.command ? <code className="cmd">{data.command}</code> : null}
    </div>
  );
}

const REVIEW_KEYS = {
  inProgress: 'review.auto.inProgress',
  approved: 'review.auto.approved',
  denied: 'review.auto.denied',
  timedOut: 'review.auto.timedOut',
  aborted: 'review.auto.aborted',
} as const;

/** Codex's automatic reviewer deciding an approval request; a denial can be allowed once. */
function AutoReviewCard({ review, ctx, live }: { review: AutoReview; ctx: ViewContext; live?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<unknown>(null);
  const tone = review.status === 'approved' ? 'good' : review.status === 'denied' ? 'bad' : review.status === 'inProgress' ? 'info' : 'warn';
  return (
    <div className={`review-card ${tone}`}>
      <div className="review-head">
        <Icon name="shield" size={15} />
        <span className="label">{t(REVIEW_KEYS[review.status] ?? 'review.auto.inProgress')}</span>
        {review.status === 'inProgress' ? <span className="spinner" /> : null}
        {review.riskLevel ? <span className={`badge ${tone}`}>{t('review.auto.risk', { level: review.riskLevel })}</span> : null}
        {review.action ? <code className="cmd">{review.action}</code> : null}
      </div>
      {review.rationale ? <div className="review-why">{review.rationale}</div> : null}
      {!ctx.readOnly && review.status === 'denied' && live !== false && state !== 'done' ? (
        <div className="row">
          <button
            type="button"
            className="btn small"
            disabled={state === 'busy'}
            onClick={async () => {
              setState('busy');
              setError(null);
              try {
                await post(`/api/sessions/${ctx.session.id}/reviews/${review.reviewId}/approve`);
                setState('done');
              } catch (err) {
                setError(err);
                setState('idle');
              }
            }}
          >
            {t('review.auto.approveOnce')}
          </button>
        </div>
      ) : null}
      {state === 'done' ? <div className="muted small-text">{t('review.auto.approvedOnce')}</div> : null}
      <ErrorAlert error={error} />
    </div>
  );
}

function SteerBubble({ text, stamp }: { text: string; stamp?: MessageStamp | null }) {
  return (
    <div className="msg-user-block">
    <div className="msg-user">{text}</div>
    <MessageActions text={text} stamp={stamp} />
    </div>
  );
}

function userText(item: { content?: UserInput[] }): string {
  return (item.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => (c as { text: string }).text)
    .join('\n');
}

interface TurnGroup {
  key: string;
  entries: TranscriptEntry[];
}

function groupTurns(entries: TranscriptEntry[]): TurnGroup[] {
  const groups: TurnGroup[] = [];
  for (const e of entries) {
    const key = e.turnId ?? e.requestId ?? `e${e.id}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.entries.push(e);
    else groups.push({ key, entries: [e] });
  }
  return groups;
}

function ProcessDetails({ count, active = 0, failures, children, sessionId, blockId, entryId }: {
  count: number; active?: number; failures: number; children: React.ReactNode;
  sessionId: string; blockId: string; entryId?: number;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(() => isProcessOpen(sessionId, blockId));
  return <details className="turn-process" open={open} data-process-count={count} data-entry-id={entryId}
    onToggle={event => {
      const next = event.currentTarget.open;
      setOpen(next);
      saveProcessOpen(sessionId, blockId, next);
    }}>
    <summary><Icon name="chevronRight" size={14} className="chev" />
      <span>{t('turn.process', { count })}</span>
      {active ? <span className="working"><span className="spinner" />{t('turn.processActive', { count: active })}</span> : null}
      {failures ? <span className="badge bad">{t('turn.processFailures', { count: failures })}</span> : null}
    </summary>
    {open ? <div className="turn-process-items">{children}</div> : null}
  </details>;
}

/** Keep stored controls and unmatched items when only a portion of the current turn is live. */
export function useHistoryWithoutLiveItems(entries: TranscriptEntry[], live: LiveTurn | null, keepId?: number): TranscriptEntry[] {
  // The identity changes only when the live item roster or selected turn changes, not on every text delta.
  const key = JSON.stringify(live ? { turnId: live.turnId, requestId: live.requestId, itemIds: live.items.map(entry => entry.item.id) } : null);
  return useMemo(() => omitLiveDuplicates(entries, JSON.parse(key), keepId), [entries, key, keepId]);
}

/** Completed turns from the stored transcript. Memoised: text deltas do not re-render it. */
export const History = memo(function History({ entries, ctx, highlightEntryId }: { entries: TranscriptEntry[]; ctx: ViewContext; highlightEntryId?: number }) {
  const groups = useMemo(() => groupTurns(entries), [entries]);
  const endedKeys = useMemo(() => new Set(entries.filter(entry => entry.kind === 'turnEnd').map(entryTurnKey)), [entries]);
  return (
    <>
      {groups.map((g) => {
        const endEntry = g.entries.find((e) => e.kind === 'turnEnd');
        const end = endEntry?.data as (TurnEndData & { prompt?: string }) | undefined;
        const lastAgentId = end?.status === 'completed'
          ? [...g.entries].reverse().find(e => e.kind === 'agentMessage')?.data?.item?.id : null;
        const users = g.entries.filter((e) => e.kind === 'userMessage');
        // Codex may echo steering input as a user message; show it once.
        const echoed = new Set(users.slice(1).map((e) => userText(e.data.item)));
        const turnId = g.entries.find((e) => e.turnId)?.turnId ?? null;
        const key = entryTurnKey(g.entries[0]!);
        const outline = ctx.turnOutline?.get(key);
        const hasEnded = outline?.ended || endedKeys.has(key);
        const firstUserId = outline?.entryId ?? users[0]?.id;
        const endOnlyAnchor = endEntry && !end?.prompt && !g.entries.some(e => e.kind === 'userMessage' || e.kind === 'agentMessage') ? endEntry.id : undefined;
        const renderEntry = (e: TranscriptEntry) => {
          if (e.kind === 'turnEnd') return null;
          if (e.kind === 'approval') return <ApprovalLog key={e.id} data={e.data} />;
          if (e.kind === 'question') return <QuestionLog key={e.id} data={e.data} />;
          if (e.kind === 'autoReview') return <AutoReviewCard key={e.id} review={e.data as AutoReview} ctx={ctx} />;
          if (e.kind === 'steer') return echoed.has(String(e.data.text)) ? null : <SteerBubble key={e.id} text={String(e.data.text)} stamp={storedMessageStamp(e)} />;
          if (e.kind === 'media') return <AutoCollectedMedia key={e.id} files={Array.isArray(e.data.files) ? e.data.files : []} sessionId={ctx.session.id} />;
          if (!e.data?.item) return null;
          if (ctx.liveAsyncItemIds?.has(e.data.item.id) && asyncQuestions(e.data.item).length) return null;
          const final = e.kind === 'agentMessage' && e.data.item.id === lastAgentId
            && e.data.item.phase !== 'commentary' && e.data.item.delivery !== 'async';
          const firstUserMessage = e.kind === 'userMessage' && firstUserId === e.id && Boolean(turnId);
          const editable = firstUserMessage && (endEntry || (outline && hasEnded));
          const item = <ItemView item={e.data.item} media={e.data.media ?? []} done partial={e.data.partial}
            ctx={ctx} stamp={storedMessageStamp(e)} final={final} editTurnId={editable ? turnId! : undefined}
            awaitingTurnEnd={firstUserMessage && !editable} />;
          return e.kind === 'userMessage' || e.kind === 'agentMessage' ? (
            <div key={e.id} data-entry-id={e.id} tabIndex={-1} className={`transcript-entry${e.id === highlightEntryId ? ' search-target' : ''}`}>{item}</div>
          ) : <ItemView key={e.id} item={e.data.item} media={e.data.media ?? []} done partial={e.data.partial} ctx={ctx} />;
        };
        return (
          <section className="turn" key={g.key} data-outline-key={g.entries[0]?.turnId ? `t:${g.entries[0].turnId}` : g.entries[0]?.requestId ? `r:${g.entries[0].requestId}` : `e:${g.entries[0]?.id}`} data-entry-id={endOnlyAnchor} tabIndex={-1} data-outline-entry={g.entries.find(e => e.kind === 'userMessage' || e.kind === 'agentMessage' || e.kind === 'turnEnd')?.id}>
            {users.length === 0 && end?.prompt && endEntry ? <div data-entry-id={endEntry.id} tabIndex={-1}><UserBubble prompt={end.prompt} ctx={ctx} stamp={messageStamp({startedAt: end.startedAt})} editTurnId={turnId??undefined}/></div> : null}
            {groupProcessEntries(g.entries, !!ctx.readOnly || hasEnded).map(block => block.kind === 'message'
              ? renderEntry(block.entry)
              : <ProcessDetails key={`process-${block.entries[0]!.id}`} count={block.entries.length} sessionId={ctx.session.id}
                blockId={block.entries[0]!.data.item?.id ?? `entry-${block.entries[0]!.id}`} entryId={block.entries[0]!.id}
                active={ctx.readOnly ? block.entries.filter(e => e.data?.item?.status === 'inProgress').length : 0}
                failures={processFailureCount(block.entries)}>{block.entries.map(renderEntry)}</ProcessDetails>)}
            {end && endEntry ? <TurnFooter end={end} turnId={turnId} ctx={ctx} stamp={turnEndStamp(endEntry)} /> : null}
          </section>
        );
      })}
    </>
  );
});

export function ApprovalCard({ approval, ctx }: { approval: ApprovalInfo; ctx: ViewContext }) {
  const { t, lang } = useI18n();
  // A key with caps may only decline: allowing could lift Codex past them.
  const key = useSignedInKey();
  const canAllow = !key || key.canAllow;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const decide = async (decision: ApprovalDecision, ruleIndex?: number) => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/approvals/${approval.id}`, { decision, ...(ruleIndex !== undefined ? { ruleIndex } : {}) });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <div className="approval" role="group" aria-label={t(`approval.title.${approval.kind}`)}>
      <h3>
        <Icon name="shield" size={16} />
        {t(`approval.title.${approval.kind}`)}
      </h3>
      {approval.command ? <pre>{approval.command}</pre> : null}
      {approval.cwd && approval.cwd !== ctx.session.cwd ? <div className="muted mono">{t('approval.cwd', { cwd: shortPath(ctx, approval.cwd) })}</div> : null}
      {approval.grantRoot ? <div className="mono">{t('approval.grantRoot', { path: approval.grantRoot })}</div> : null}
      {approval.changes?.map((c, i) => (
        <div key={i}>
          <div className="mono">{shortPath(ctx, c.path)}</div>
          {c.diff ? <DiffView diff={c.diff} /> : null}
        </div>
      ))}
      {approval.permissions ? <pre>{JSON.stringify(approval.permissions, null, 2)}</pre> : null}
      {approval.reason ? <div>{t('approval.reason', { reason: approval.reason })}</div> : null}
      <div className="row">
        {canAllow ? (
          <>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void decide('accept')}>
              {t('approval.accept')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void decide('acceptForSession')}>
              {t('approval.acceptForSession')}
            </button>
            {approval.proposedRule ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void decide('acceptAlways')} title={approval.proposedRule.join(' ')}>
                {t('approval.acceptAlways', { rule: approval.proposedRule.join(' ') })}
              </button>
            ) : null}
            {approval.networkRules?.map((r, i) => (
              <button key={`${r.action}:${r.host}`} type="button" className="btn" disabled={busy} onClick={() => void decide('applyNetworkRule', i)}>
                {r.action === 'deny' ? t('approval.denyHost', { host: r.host }) : t('approval.allowHost', { host: r.host })}
              </button>
            ))}
          </>
        ) : null}
        <button type="button" className="btn danger" disabled={busy} onClick={() => void decide('decline')}>
          {t('approval.decline')}
        </button>
        <button type="button" className="btn ghost danger" disabled={busy} onClick={() => void decide('cancel')} title={t('approval.cancelHint')}>
          {t('approval.cancel')}
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          {t('approval.expires', { time: fmtRelative(lang, t, approval.expiresAt) })}
        </span>
      </div>
      <ErrorAlert error={error} />
    </div>
  );
}

export function LiveTurnView({ live, approvals, questions, reviews, ctx }: { live: LiveTurn; approvals: ApprovalInfo[]; questions: PendingQuestion[]; reviews: AutoReview[]; ctx: ViewContext }) {
  const { t } = useI18n();
  const user = live.items.find((l) => l.item.type === 'userMessage');
  const rest = live.items.filter((l) => l !== user);
  const echoed = new Set(rest.filter((l) => l.item.type === 'userMessage').map((l) => userText(l.item as { content?: UserInput[] })));
  const blocks = groupLiveProcessItems(rest);
  const latestSummary = latestReasoningSummary(rest);
  const detailedDiff = live.diff ? (
    <Collapsible head={<><Icon name="edit" size={15} /><span className="label">{t('turn.diff')}</span></>}>
      <DiffView diff={live.diff} />
    </Collapsible>
  ) : null;
  const diffInGroup = !!detailedDiff && blocks.at(-1)?.kind === 'process';
  const renderItem = (l: LiveTurn['items'][number]) => (
    <ItemView key={l.item.id} item={l.item as ThreadItem & Record<string, any>} media={l.media} done={l.done} progress={l.progress} live ctx={ctx} stamp={messageStamp(l.timing)} />
  );
  return (
    <section className="turn" aria-live="polite" data-live-turn={live.requestId} tabIndex={-1}>
      {user ? (
        <ItemView item={user.item as ThreadItem & Record<string, any>} media={user.media} done ctx={ctx} stamp={messageStamp(user.timing, live.startedAt)} awaitingTurnEnd />
      ) : live.prompt ? (
        <UserBubble prompt={live.prompt} ctx={ctx} stamp={messageStamp(undefined, live.startedAt)} awaitingTurnEnd />
      ) : null}
      {live.kind !== 'prompt' ? (
        <div>
          <KindBadge kind={live.kind} />
        </div>
      ) : null}
      {live.plan ? <PlanView steps={live.plan.steps} /> : null}
      {blocks.map((block, index) => {
        if (block.kind === 'message') return renderItem(block.entry);
        const summary = liveProcessSummary(block.entries);
        const includeDiff = diffInGroup && index === blocks.length - 1;
        const count = summary.count + (includeDiff ? 1 : 0);
        return count > 0 ? (
          <ProcessDetails key={`process-${block.entries[0]!.item.id}`} sessionId={ctx.session.id} blockId={block.entries[0]!.item.id}
            count={count} active={summary.active} failures={summary.failures}>
            {block.entries.map(renderItem)}
            {includeDiff ? detailedDiff : null}
          </ProcessDetails>
        ) : null;
      })}
      {live.steers
        .filter((s) => !echoed.has(s.text))
        .map((s, i) => (
          <SteerBubble key={i} text={s.text} stamp={messageStamp(undefined, s.recordedAt)} />
        ))}
      {reviews.map((r) => (
        <AutoReviewCard key={r.reviewId} review={r} ctx={ctx} live />
      ))}
      {approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} ctx={ctx} />
      ))}
      {questions.map((q) => (
        <QuestionCard key={q.id} question={q} />
      ))}
      {!diffInGroup ? detailedDiff : null}
      {approvals.length ? (
        <div className="working" role="status">{t('turn.awaitingApproval')}</div>
      ) : latestSummary ? (
        <div className="working live-reasoning-status" role="status">
          <span className="spinner" aria-hidden="true" />
          {live.statusMessage ? <span className="live-reasoning-native-status">{live.statusMessage}</span> : null}
          <span className="live-reasoning-text" title={latestSummary}>{latestSummary}</span>
        </div>
      ) : <Spinner label={live.statusMessage ?? t('turn.working')} />}
    </section>
  );
}

/** Questions that arrived while no turn is shown (e.g. after a reload). */
export function PendingQuestions({ questions }: { questions: PendingQuestion[] }) {
  if (questions.length === 0) return null;
  return (
    <section className="turn">
      {questions.map((q) => (
        <QuestionCard key={q.id} question={q} />
      ))}
    </section>
  );
}
