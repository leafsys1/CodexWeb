import { useEffect, useRef, useState, type FormEvent } from 'react';
import { post } from '../../api';
import { ErrorAlert, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { renderMarkdown } from '../../markdown';

type Exchange = { question: string; answer: string };

export function Sidechat({ sessionId, open, onClose }: {
  sessionId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    if (open && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [open, exchanges, pending, error]);

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = draft.trim();
    if (!question || sending.current) return;
    sending.current = true;
    setDraft('');
    setPending(question);
    setError(null);
    try {
      const { answer } = await post<{ answer: string }>(`/api/sessions/${sessionId}/sidechat`, {
        question,
        previous: exchanges.slice(-2).map(exchange => ({ ...exchange, answer: exchange.answer.slice(0, 1600) })),
      });
      setExchanges(current => [...current, { question, answer }]);
    } catch (err) {
      setDraft(question);
      setError(err);
    } finally {
      sending.current = false;
      setPending(null);
    }
  };

  return (
    <aside className="sidechat" hidden={!open} aria-label={t('session.sidechat')}>
      <div className="panel-head">
        <Icon name="message" size={16} />
        <strong>{t('session.sidechat')}</strong>
        <button type="button" className="btn ghost small icon" onClick={onClose} aria-label={t('common.close')}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="sidechat-messages" ref={messages} role="log">
        <p className="muted">{t('sidechat.intro')}</p>
        {exchanges.map(({ question, answer }, index) => (
          <div className="sidechat-exchange" key={index}>
            <p className="sidechat-question">{question}</p>
            <div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(answer, null) }} />
          </div>
        ))}
        {pending && (
          <div>
            <p className="sidechat-question">{pending}</p>
            <span className="sidechat-waiting"><Spinner label={t('sidechat.waiting')} /></span>
          </div>
        )}
        <ErrorAlert error={error} />
      </div>
      <form className="sidechat-composer" onSubmit={event => void send(event)}>
        <textarea ref={input} rows={3} value={draft} maxLength={2400} readOnly={pending !== null}
          onChange={event => setDraft(event.target.value)}
          aria-label={t('sidechat.placeholder')} placeholder={t('sidechat.placeholder')} />
        <button type="submit" className="btn primary small" disabled={!draft.trim() || pending !== null}>{t('sidechat.send')}</button>
      </form>
    </aside>
  );
}
