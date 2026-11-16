import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { PendingQuestion, QuestionAnswer, UserInputQuestion } from '../../../../shared/api.js';
import type { AsyncUserInputQuestion } from '../../../../shared/codex.js';
import { post } from '../../api';
import { CopyButton, ErrorAlert, Modal } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { asyncAnswerText } from './asyncQuestions';

const OTHER = '\u0000other';

const AsyncDialogContext = createContext<((id: string, questions: AsyncUserInputQuestion[]) => void) | null>(null);

/** Keep the dialog and its draft outside streaming/history items, which remount at turn completion. */
export function AsyncQuestionsProvider({ sessionId, onAnswer, children }: {
  sessionId: string; onAnswer?: (text: string) => Promise<void>; children: ReactNode;
}) {
  const [selected, setSelected] = useState<{id: string; questions: AsyncUserInputQuestion[]} | null>(null);
  const [visible, setVisible] = useState(false);
  const active = useRef<string | null>(null);
  const show = useCallback((id: string, questions: AsyncUserInputQuestion[]) => {
    // A later nonblocking question must not replace a form the user is filling in.
    if (active.current && active.current !== id) return;
    active.current = id;
    setSelected({id, questions});
    setVisible(true);
  }, []);
  return <AsyncDialogContext.Provider value={show}>
    {children}
    {selected ? <AsyncQuestionForm key={selected.id} sessionId={sessionId} itemId={selected.id} questions={selected.questions}
      visible={visible} onClose={() => { active.current = null; setVisible(false); }} onAnswer={onAnswer} /> : null}
  </AsyncDialogContext.Provider>;
}

function useAsyncAnswered(sessionId: string, itemId: string) {
  const key = `codexweb.async-question.answered:${sessionId}:${itemId}`;
  const read = () => { try { return localStorage.getItem(key) === 'true'; } catch { return false; } };
  const [answered, setAnswered] = useState(read);
  useEffect(() => {
    const refresh = () => { if (read()) setAnswered(true); };
    window.addEventListener('storage', refresh);
    window.addEventListener('codexweb:question-answered', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('codexweb:question-answered', refresh);
    };
  }, [key]);
  const acknowledge = () => {
    // Only acknowledgement is kept in browser storage, never answer content.
    try { localStorage.setItem(key, 'true'); } catch { /* optional persistence */ }
    setAnswered(true);
    window.dispatchEvent(new Event('codexweb:question-answered'));
  };
  return { answered, acknowledge };
}

/** Nonblocking questions arrive as agentMessage metadata, without a pending server RPC. */
export function AsyncQuestions({ sessionId, itemId, questions, autoOpen, onAnswer }: {
  sessionId: string; itemId: string; questions: AsyncUserInputQuestion[]; autoOpen: boolean;
  onAnswer?: (text: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const show = useContext(AsyncDialogContext);
  const { answered } = useAsyncAnswered(sessionId, itemId);
  const seenKey = `codexweb.async-question.shown:${sessionId}:${itemId}`;
  const shown = useRef(false);
  useEffect(() => {
    if (!autoOpen || answered || !onAnswer || !show || shown.current) return;
    shown.current = true;
    try {
      if (sessionStorage.getItem(seenKey)) return;
      sessionStorage.setItem(seenKey, 'true');
    } catch { /* The inline entry remains available without browser storage. */ }
    show(itemId, questions);
  }, [autoOpen, answered, onAnswer, seenKey, show, itemId, questions]);
  return (
    <div className="approval question" role="group" aria-label={t('question.title')}>
      <h3><Icon name="help" size={16} />{t('question.title')}</h3>
      {questions.map((q, i) => <p key={i} style={{ whiteSpace: 'pre-wrap' }}>{q.title}</p>)}
      {answered ? <span role="status">{t('question.asyncSent')}</span> : (
        <button type="button" className="btn primary" disabled={!onAnswer || !show} onClick={() => show?.(itemId, questions)}>{t('question.asyncOpen')}</button>
      )}
    </div>
  );
}

function AsyncQuestionForm({ sessionId, itemId, questions, visible, onClose, onAnswer }: {
  sessionId: string; itemId: string; questions: AsyncUserInputQuestion[]; visible: boolean; onClose: () => void;
  onAnswer?: (text: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const prefix = useId();
  const { answered, acknowledge } = useAsyncAnswered(sessionId, itemId);
  const [values, setValues] = useState<Record<string, string>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const answers = questions.map((_, i) => values[i] === OTHER ? (others[i] ?? '').trim() : (values[i] ?? '').trim());
  const ready = questions.length > 0 && answers.every(Boolean);
  const close = () => { if (!sending.current) onClose(); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || !onAnswer || sending.current || answered) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onAnswer(asyncAnswerText(questions, answers));
      acknowledge();
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return visible && !answered ? (
        <Modal title={t('question.title')} onClose={close} closeOnBackdropClick={false}>
          <form onSubmit={(e) => void submit(e)}>
            {questions.map((q, i) => (
              <InputField key={i} q={{id: `${prefix}-${i}`, header: '', question: q.title, isSecret: false, isOther: true,
                options: q.options?.map(label => ({label, description: ''})) ?? null}}
                value={values[i] ?? ''} other={others[i] ?? ''}
                onValue={v => setValues(p => ({...p, [i]: v}))} onOther={v => setOthers(p => ({...p, [i]: v}))} />
            ))}
            <div className="row">
              <button type="submit" className="btn primary" disabled={!ready || busy || !onAnswer}>{t('question.submit')}</button>
              <button type="button" className="btn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
            </div>
            <ErrorAlert error={error} />
          </form>
        </Modal>
  ) : null;
}

function useAnswer(questionId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const send = async (answer: QuestionAnswer) => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/questions/${questionId}`, answer);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return { busy, error, send };
}

function InputField({ q, value, other, onValue, onOther }: { q: UserInputQuestion; value: string; other: string; onValue: (v: string) => void; onOther: (v: string) => void }) {
  const { t } = useI18n();
  const id = `q-${q.id}`;
  if (!q.options || q.options.length === 0) {
    return (
      <div className="field">
        <label htmlFor={id}>{q.question}</label>
        <input id={id} type={q.isSecret ? 'password' : 'text'} autoComplete="off" value={value} onChange={(e) => onValue(e.target.value)} />
        {q.isSecret ? <span className="hint">{t('question.secretHint')}</span> : null}
      </div>
    );
  }
  return (
    <fieldset className="field">
      <legend>{q.question}</legend>
      {q.options.map((o) => (
        <label key={o.label} className="checkbox option">
          <input type="radio" name={id} checked={value === o.label} onChange={() => onValue(o.label)} />
          <span>
            {o.label}
            {o.description ? <small className="muted"> — {o.description}</small> : null}
          </span>
        </label>
      ))}
      {q.isOther ? (
        <label className="checkbox option">
          <input type="radio" name={id} checked={value === OTHER} onChange={() => onValue(OTHER)} />
          <span>{t('question.other')}</span>
        </label>
      ) : null}
      {value === OTHER ? (
        <input aria-label={t('question.other')} type={q.isSecret ? 'password' : 'text'} value={other} onChange={(e) => onOther(e.target.value)} autoFocus />
      ) : null}
    </fieldset>
  );
}

function InputQuestions({ question }: { question: PendingQuestion }) {
  const { t } = useI18n();
  const { busy, error, send } = useAnswer(question.id);
  const [values, setValues] = useState<Record<string, string>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const qs = question.questions ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const answers: Record<string, string[]> = {};
    for (const q of qs) {
      const v = values[q.id] === OTHER ? (others[q.id] ?? '').trim() : (values[q.id] ?? '').trim();
      if (v) answers[q.id] = [v];
    }
    void send({ kind: 'input', answers });
  };
  return (
    <form onSubmit={submit}>
      {qs.map((q) => (
        <div key={q.id}>
          {q.header ? <div className="q-header">{q.header}</div> : null}
          <InputField
            q={q}
            value={values[q.id] ?? ''}
            other={others[q.id] ?? ''}
            onValue={(v) => setValues((p) => ({ ...p, [q.id]: v }))}
            onOther={(v) => setOthers((p) => ({ ...p, [q.id]: v }))}
          />
        </div>
      ))}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy}>
          {t('question.answer')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void send({ kind: 'input', answers: {} })}>
          {t('question.skip')}
        </button>
      </div>
      <ErrorAlert error={error} />
    </form>
  );
}

interface SchemaProp {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  enumNames?: string[];
  default?: unknown;
  format?: string;
}

function schemaFields(schema: unknown): Array<[string, SchemaProp, boolean]> {
  const s = schema as { properties?: Record<string, SchemaProp>; required?: string[] } | null;
  if (!s || typeof s !== 'object' || !s.properties) return [];
  const required = new Set(s.required ?? []);
  return Object.entries(s.properties).map(([k, v]) => [k, v ?? {}, required.has(k)]);
}

function initialContent(fields: Array<[string, SchemaProp, boolean]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of fields) {
    if (p.default !== undefined) out[k] = p.default;
    else if (p.type === 'boolean') out[k] = false;
  }
  return out;
}

function Elicitation({ question }: { question: PendingQuestion }) {
  const { t } = useI18n();
  const { busy, error, send } = useAnswer(question.id);
  const fields = schemaFields(question.schema);
  const [content, setContent] = useState<Record<string, unknown>>(() => initialContent(fields));
  const set = (k: string, v: unknown) => setContent((p) => ({ ...p, [k]: v }));
  const safeUrl = question.url && /^https?:\/\//i.test(question.url) ? question.url : null;
  const buttons = (acceptLabel: string) => (
    <div className="row">
      <button type="submit" className="btn primary" disabled={busy}>
        {acceptLabel}
      </button>
      <button type="button" className="btn" disabled={busy} onClick={() => void send({ kind: 'elicitation', action: 'decline' })}>
        {t('question.decline')}
      </button>
      <button type="button" className="btn ghost" disabled={busy} onClick={() => void send({ kind: 'elicitation', action: 'cancel' })}>
        {t('common.cancel')}
      </button>
    </div>
  );
  if (question.mode === 'url') {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send({ kind: 'elicitation', action: 'accept' });
        }}
      >
        <p className="muted" style={{ margin: '0 0 6px' }}>
          {t('question.urlBody')}
        </p>
        {question.url ? (
          <div className="row" style={{ marginBottom: 10 }}>
            <code className="url-box">{question.url}</code>
            <CopyButton text={question.url} />
            {safeUrl ? (
              <a className="btn small" href={safeUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="link" size={15} />
                {t('question.openLink')}
              </a>
            ) : null}
          </div>
        ) : null}
        {buttons(t('question.urlDone'))}
        <ErrorAlert error={error} />
      </form>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send({ kind: 'elicitation', action: 'accept', content });
      }}
    >
      {fields.map(([k, p, required]) => {
        const id = `el-${question.id}-${k}`;
        const label = p.title || k;
        if (p.type === 'boolean') {
          return (
            <label key={k} className="checkbox" style={{ marginBottom: 10 }}>
              <input type="checkbox" checked={Boolean(content[k])} onChange={(e) => set(k, e.target.checked)} />
              <span>
                {label}
                {p.description ? <small className="muted"> — {p.description}</small> : null}
              </span>
            </label>
          );
        }
        return (
          <div className="field" key={k}>
            <label htmlFor={id}>{label}</label>
            {Array.isArray(p.enum) ? (
              <select id={id} value={String(content[k] ?? '')} required={required} onChange={(e) => set(k, e.target.value)}>
                <option value="">{t('question.choose')}</option>
                {p.enum.map((v, i) => (
                  <option key={String(v)} value={String(v)}>
                    {p.enumNames?.[i] ?? String(v)}
                  </option>
                ))}
              </select>
            ) : p.type === 'number' || p.type === 'integer' ? (
              <input
                id={id}
                type="number"
                step={p.type === 'integer' ? 1 : 'any'}
                required={required}
                value={content[k] === undefined ? '' : String(content[k])}
                onChange={(e) => set(k, e.target.value === '' ? undefined : Number(e.target.value))}
              />
            ) : (
              <input
                id={id}
                type={p.format === 'email' ? 'email' : p.format === 'uri' ? 'url' : p.format === 'date' ? 'date' : 'text'}
                required={required}
                value={String(content[k] ?? '')}
                onChange={(e) => set(k, e.target.value)}
              />
            )}
            {p.description ? <span className="hint">{p.description}</span> : null}
          </div>
        );
      })}
      {buttons(t('question.submit'))}
      <ErrorAlert error={error} />
    </form>
  );
}

/** Codex (or an MCP server through Codex) waiting for an answer. */
export function QuestionCard({ question }: { question: PendingQuestion }) {
  const { t, lang } = useI18n();
  const title = question.kind === 'input' ? t('question.title') : t('question.elicitationTitle', { server: question.server ?? '?' });
  return (
    <div className="approval question" role="group" aria-label={title}>
      <h3>
        <Icon name="help" size={16} />
        {title}
      </h3>
      {question.message ? <p style={{ margin: '0 0 8px', whiteSpace: 'pre-wrap' }}>{question.message}</p> : null}
      {question.kind === 'input' ? <InputQuestions question={question} /> : <Elicitation question={question} />}
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
        {t('question.expires', { time: fmtRelative(lang, t, question.expiresAt) })}
      </div>
    </div>
  );
}

/** Transcript line for a question that was answered, declined or timed out. */
export function QuestionLog({ data }: { data: { kind: string; server: string | null; questions: Array<{ id: string; question: string }> | null; answers: Record<string, string[]> | null; action: string | null; outcome: string } }) {
  const { t } = useI18n();
  const label =
    data.outcome === 'timeout'
      ? t('question.log.timeout')
      : data.kind === 'input'
        ? Object.keys(data.answers ?? {}).length > 0
          ? t('question.log.answered')
          : t('question.log.skipped')
        : data.action === 'accept'
          ? t('question.log.accepted', { server: data.server ?? '?' })
          : data.action === 'cancel'
            ? t('question.log.cancelled', { server: data.server ?? '?' })
            : t('question.log.declined', { server: data.server ?? '?' });
  const answered = (data.questions ?? []).filter((q) => data.answers?.[q.id]?.length);
  return (
    <div className="approval-log">
      <Icon name="help" size={14} />
      <span>{label}</span>
      {answered.map((q) => (
        <span key={q.id} className="muted">
          {q.question}: <strong>{data.answers![q.id]!.join(', ')}</strong>
        </span>
      ))}
    </div>
  );
}
