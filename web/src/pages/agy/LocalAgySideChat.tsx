import { AgyQuestionCard } from './AgyQuestionCard';
import { findPendingAgyQuestion } from './agyQuestions';
import { useSignedInKey } from '../../auth';
import { AgyProcessGroup } from './AgySessionView';
import { groupAgyMessages, latestAgyLiveStatus } from './agyProcess';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ConversationMarkdown } from '../../components/ConversationMarkdown';
import { ErrorAlert, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { agyRequest, agySessionPath, type AgySession, type AgySnapshot } from './api';
import { CodexHandoffHistory } from './CodexHandoff';
import { useAgySession } from './useAgySession';
import '../console/sideChat.css';

export function LocalAgySideChat({ parentId, parentRunning, root, folder, onClose, onGatewayError }: {
  parentId: string;
  parentRunning: boolean;
  root: string | null;
  folder: string | null;
  onClose: () => void;
  onGatewayError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [chats, setChats] = useState<AgySession[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const endpoint = agySessionPath(parentId, 'side-chats');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void agyRequest<{ sessions: AgySession[] }>(endpoint, undefined, controller.signal)
      .then(({ sessions }) => {
        if (controller.signal.aborted) return;
        setChats(sessions);
        setSelected(sessions[0]?.sessionId ?? null);
      }).catch(cause => {
        if (!controller.signal.aborted) {
          setError(cause);
          onGatewayError(cause);
        }
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, onGatewayError]);

  async function create() {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const entry = await agyRequest<AgySnapshot>(endpoint, {});
      setChats(prev => [{ ...entry, updatedAt: null }, ...prev]);
      setSelected(entry.sessionId);
    } catch (cause) {
      setError(cause);
      onGatewayError(cause);
    } finally {
      setCreating(false);
    }
  }

  return <aside className="side-chat-panel agy-local-sidechat" aria-label={t('sideChat.title')}>
    <header className="side-chat-header">
      <strong>{t('sideChat.title')}</strong>
      {parentRunning ? <span className="muted">{t('sessions.running')}</span> : null}
      <button type="button" className="btn ghost icon small" disabled={loading || creating}
        aria-label={t('agy.sideChat.new')} onClick={() => void create()}><Icon name="plus" size={16} /></button>
      <button type="button" className="btn ghost icon small" aria-label={t('common.close')} onClick={onClose}><Icon name="x" size={16} /></button>
    </header>
    <ErrorAlert error={error} />
    {chats.length ? <label className="field">
      <span>{t('sideChat.title')}</span>
      <select value={selected ?? ''} onChange={event => setSelected(event.target.value)}>
        {chats.map(chat => <option key={chat.sessionId} value={chat.sessionId}>{chat.web?.title || chat.title}</option>)}
      </select>
    </label> : null}
    {loading || creating ? <Spinner label={t('common.loading')} /> : null}
    {selected ? <SideChatThread key={selected} id={selected} root={root} folder={folder} onGatewayError={onGatewayError} />
      : !loading && !creating ? <p className="muted">{t('agy.sideChat.empty')}</p> : null}
  </aside>;
}

function SideChatThread({ id, root, folder, onGatewayError }: {
  id: string; root: string | null; folder: string | null;
  onGatewayError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const key = 'cc.agy.sideDraft.' + useSignedInKey()?.id + '.' + id;
  const [draft, setDraft] = useState(() => {
    try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
  });
  useEffect(() => {
    try {
      if (draft) sessionStorage.setItem(key, draft);
      else sessionStorage.removeItem(key);
    } catch { /* The draft is still editable without storage. */ }
  }, [key, draft]);
  const [failure, setFailure] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const change = useCallback(() => {}, []);
  const { snapshot, error, connected, action } = useAgySession(id, change, onGatewayError);
  const feed = useRef<HTMLDivElement>(null);
  const model = snapshot?.configOptions.find(option => option.category === 'model' || option.id === 'model');

  useEffect(() => {
    const pane = feed.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [snapshot?.messages.length]);

  async function perform(name: string, body: object) {
    setPending(true);
    setFailure(null);
    try {
      const next = await action(name, body);
      if (next.error) throw new Error(next.error);
      return true;
    } catch (cause) {
      setFailure(cause);
      onGatewayError(cause);
      return false;
    } finally {
      setPending(false);
    }
  }

  const question = findPendingAgyQuestion(snapshot?.messages ?? [], Boolean(snapshot?.busy));
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = draft.trim();
    if (!prompt || pending || !connected || !snapshot?.loaded || snapshot.busy) return;
    if (await perform('prompt', { prompt })) setDraft(current => current.trim() === prompt ? '' : current);
  }

  return <>
    <div ref={feed} className="side-chat-transcript-area">
      {snapshot?.handoff ? <CodexHandoffHistory id={id} info={snapshot.handoff} /> : null}
      {groupAgyMessages(snapshot?.messages ?? []).map((block, i, blocks) => {
        if (block.kind === 'process') return <AgyProcessGroup key={block.items[0]!.id} sessionId={id}
          items={block.items} live={Boolean(snapshot?.busy && i === blocks.length - 1)} />;
        const message = block.item;
        return message.text
        ? <article key={message.id} className={message.role === 'user' ? 'agy-user' : 'agy-plain'}>
          <ConversationMarkdown text={message.text} workspace={{ root, base: folder }} />
        </article> : null;
      })}
      {snapshot?.busy ? <Spinner label={latestAgyLiveStatus(snapshot.messages) || t('sessions.running')} /> : null}
      <ErrorAlert error={failure ?? error} />
    </div>
    {question ? <AgyQuestionCard key={question.toolId} sessionId={id} pending={question}
      disabled={!connected || pending || Boolean(snapshot?.busy)}
      onSubmit={prompt => perform('prompt', {prompt, images: [], enqueue: false, answerToolId: question.toolId})} /> : null}
    <form className="composer side-chat-composer" onSubmit={event => void send(event)}>
      <textarea value={draft} onChange={event => setDraft(event.target.value)}
        placeholder={t('agy.sideChat.placeholder')} aria-label={t('agy.sideChat.placeholder')} />
      <div className="composer-bar">
        {model ? <label className="field"><span>{model.name}</span>
          <select value={model.currentValue} disabled={pending || snapshot?.busy} onChange={event => {
            void perform('config', { configId: model.id, value: event.target.value });
          }}>
            {model.options.flatMap(option => 'options' in option ? option.options : [option])
              .map(option => <option key={option.value} value={option.value}>{option.name}</option>)}
          </select>
        </label> : null}
        {snapshot?.busy ? <button type="button" className="btn" onClick={() => void action('cancel').catch(setFailure)}>{t('sideChat.stop')}</button> : null}
        <button className="btn primary" type="submit" disabled={!connected || pending || snapshot?.busy || !draft.trim()}>{t('composer.send')}</button>
      </div>
    </form>
  </>;
}
