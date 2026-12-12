import { useEffect, useState } from 'react';
import type { SessionInfo, TranscriptPage } from '../../../../shared/api.js';
import { ApiFailure, get, qs } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { agyRequest, agySessionPath, agySessionUrl, type AgySnapshot, type CodexHandoffInfo, type HandoffMessage } from './api';

const maximumCharacters = 120_000;
const maximumMessages = 300;

async function readHistory(sourceId: string, signal: AbortSignal) {
  const path = '/api/sessions/' + encodeURIComponent(sourceId);
  const { session } = await get<{ session: SessionInfo }>(path, signal);
  if (session.workspacePath === null) throw new ApiFailure(403, 'path_outside_workspace');
  const messages: HandoffMessage[] = [];
  let before: number | undefined;
  let remaining = maximumCharacters;
  let truncated = false;
  for (let page = 0; page < 20; page++) {
    const history = await get<TranscriptPage>(path + '/history' + qs({ before, limit: 200 }), signal);
    for (const entry of [...history.entries].reverse()) {
      const item = entry.data?.item;
      let role: HandoffMessage['role'];
      let text: string;
      if (entry.kind === 'userMessage') {
        role = 'user';
        text = (item?.content ?? []).filter((part: { type: string }) => part.type === 'text')
          .map((part: { text: string }) => part.text).join('\n')
          .replace(/\n\n\[Attached files in the workspace: [^\n]*\]$/, '');
      } else if (entry.kind === 'agentMessage' && typeof item?.text === 'string') {
        role = 'assistant';
        text = item.text;
      } else continue;
      if (!text.trim()) continue;
      if (remaining === 0 || messages.length === maximumMessages) {
        truncated = true;
        break;
      }
      if (text.length > remaining) truncated = true;
      text = text.slice(-remaining);
      if (text.trim()) messages.push({ role, text });
      remaining -= text.length;
      if (truncated) break;
    }
    if (truncated || !history.hasMore) break;
    before = history.entries[0]?.id;
    if (!before) break;
    if (page === 19) truncated = true;
  }
  return { session, messages: messages.reverse(), truncated };
}

export function CodexHandoffDialog({ sourceId, onClose, onCreated, onGatewayError }: {
  sourceId: string; onClose: () => void; onCreated: (session: AgySnapshot) => void; onGatewayError: (error: unknown) => void;
}) {
  const { t } = useI18n();
  const [history, setHistory] = useState<Awaited<ReturnType<typeof readHistory>> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void readHistory(sourceId, controller.signal).then(value => {
      if (!controller.signal.aborted) setHistory(value);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [sourceId]);

  async function create() {
    if (!history?.messages.length || creating) return;
    setError(null);
    setCreating(true);
    const { session, messages, truncated } = history;
    try {
      const title = (session.title || t('sessions.untitled')).slice(0, 200);
      onCreated(await agyRequest<AgySnapshot>('/sessions', { cwd: session.cwd, title,
        handoff: { sourceId, title, messages, truncated } }));
    } catch (cause) {
      setCreating(false);
      setError(cause);
      onGatewayError(cause);
    }
  }

  return <Modal title={t('agy.handoff.action')} onClose={creating ? () => undefined : onClose} closeOnBackdropClick={!creating}>
    {!history && !error ? <Spinner label={t('common.loading')} /> : null}
    <ErrorAlert error={error} />
    {history ? <>
      <p><strong>{history.session.title || t('sessions.untitled')}</strong></p>
      <p className="mono agy-path">{history.session.workspacePath || t('files.root')}</p>
      <p>{t(history.messages.length ? 'agy.handoff.confirmBody' : 'agy.handoff.empty')}</p>
      {history.truncated ? <p className="hint">{t('agy.handoff.truncated')}</p> : null}
    </> : null}
    <div className="row">
      <button type="button" className="btn" disabled={creating} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" className="btn primary" disabled={creating || !history?.messages.length}
        onClick={() => void create()}>{t('agy.handoff.create')}</button>
    </div>
  </Modal>;
}

export function CodexHandoffHistory({ id, info }: { id: string; info: CodexHandoffInfo }) {
  const { t } = useI18n();
  const [messages, setMessages] = useState<HandoffMessage[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || messages) return;
    const controller = new AbortController();
    setError(null);
    void agyRequest<{ messages: HandoffMessage[] }>(agySessionPath(id, 'handoff'), undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setMessages(result.messages); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [id, messages, open]);
  return <details className="agy-handoff-box" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{info.sourceKind === 'agy' ? t('agy.handoff.divider', { count: info.count }) : t('agy.handoff.history', { count: info.count })}</summary>
    {info.truncated ? <p className="hint">{t('agy.handoff.truncated')}</p> : null}
    <a href={info.sourceKind === 'agy' ? agySessionUrl(info.sourceId) : '/s/' + encodeURIComponent(info.sourceId)}
      target="_blank" rel="noreferrer">{t(info.sourceKind === 'agy' ? 'agy.branchSource' : 'agy.handoff.source')}</a>
    <ErrorAlert error={error} />
    {open && !messages && !error ? <Spinner label={t('common.loading')} /> : null}
    {messages?.map((item, index) => <article className="agy-plain" key={index}>
      <h4>{t(item.role === 'user' ? 'turn.you' : 'turn.codex')}</h4>
      <p className="agy-plain">{item.text}</p>
    </article>)}
  </details>;
}
