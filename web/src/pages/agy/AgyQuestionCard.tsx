import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { agyRequest, agySessionPath, type AgyTool } from './api';
import {
  formatAgyQuestionAnswers,
  parseAgyAskQuestions,
  stripRecommendedPrefix,
  type AgyAskQuestionItem,
  type PendingAgyQuestion,
} from './agyQuestions';

const OTHER_VALUE = '\u0000other';

interface AgyQuestionCardProps {
  sessionId: string;
  pending: PendingAgyQuestion;
  disabled: boolean;
  onSubmit: (answerText: string) => Promise<boolean>;
}

function QuestionFields({
  prefix,
  questions,
  singleValues,
  multiValues,
  others,
  onSingle,
  onToggleMulti,
  onOther,
}: {
  prefix: string;
  questions: AgyAskQuestionItem[];
  singleValues: Record<number, string>;
  multiValues: Record<number, string[]>;
  others: Record<number, string>;
  onSingle: (idx: number, val: string) => void;
  onToggleMulti: (idx: number, val: string) => void;
  onOther: (idx: number, val: string) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {questions.map((q, qi) => {
        const groupName = `${prefix}-q-${qi}`;
        const selectedMulti = multiValues[qi] ?? [];
        const selectedSingle = singleValues[qi] ?? '';
        const otherSelected = q.isMultiSelect ? selectedMulti.includes(OTHER_VALUE) : selectedSingle === OTHER_VALUE;
        return (
          <fieldset className="field agy-q-fieldset" key={qi}>
            <legend className="agy-q-legend">
              <span>{questions.length > 1 ? `${qi + 1}. ${q.question}` : q.question}</span>
              {q.isMultiSelect ? <span className="agy-q-multi-tag">{t('agy.question.multiHint')}</span> : null}
            </legend>
            <div className="agy-q-options">
              {q.options.map((rawOpt, oi) => {
                const { recommended, label } = stripRecommendedPrefix(rawOpt);
                const checked = q.isMultiSelect ? selectedMulti.includes(rawOpt) : selectedSingle === rawOpt;
                return (
                  <label key={`${oi}-${rawOpt}`} className={`agy-q-option${checked ? ' is-selected' : ''}${recommended ? ' is-recommended' : ''}`}>
                    <input
                      type={q.isMultiSelect ? 'checkbox' : 'radio'}
                      name={groupName}
                      checked={checked}
                      onChange={() => (q.isMultiSelect ? onToggleMulti(qi, rawOpt) : onSingle(qi, rawOpt))}
                    />
                    <span className="agy-q-option-index">{oi + 1}</span>
                    <span className="agy-q-option-label">
                      {recommended ? <span className="agy-q-rec-badge">{t('agy.question.recommended')}</span> : null}
                      <span>{label}</span>
                    </span>
                  </label>
                );
              })}
              <label className={`agy-q-option agy-q-option-other${otherSelected ? ' is-selected' : ''}`}>
                <input
                  type={q.isMultiSelect ? 'checkbox' : 'radio'}
                  name={groupName}
                  checked={otherSelected}
                  onChange={() => (q.isMultiSelect ? onToggleMulti(qi, OTHER_VALUE) : onSingle(qi, OTHER_VALUE))}
                />
                <span className="agy-q-option-index">✎</span>
                <span className="agy-q-option-label">{t('question.other')}</span>
              </label>
            </div>
            {otherSelected ? (
              <input
                type="text"
                className="agy-q-other-input"
                autoComplete="off"
                autoFocus
                placeholder={t('agy.question.otherPlaceholder')}
                value={others[qi] ?? ''}
                onChange={(e) => onOther(qi, e.target.value)}
              />
            ) : null}
          </fieldset>
        );
      })}
    </>
  );
}

export function AgyQuestionCard({ sessionId, pending, disabled, onSubmit }: AgyQuestionCardProps) {
  const { t } = useI18n();
  const modalPrefix = useId();
  const [detailedQuestions, setDetailedQuestions] = useState<AgyAskQuestionItem[] | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [singleValues, setSingleValues] = useState<Record<number, string>>({});
  const [multiValues, setMultiValues] = useState<Record<number, string[]>>({});
  const [others, setOthers] = useState<Record<number, string>>({});
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submittingRef = useRef(false);
  const autoOpenedIdRef = useRef<string | null>(null);

  useEffect(() => {
    setDetailedQuestions(null);
    setSingleValues({});
    setMultiValues({});
    setOthers({});
    setError(null);
  }, [sessionId, pending.toolId]);

  useEffect(() => {
    if (!pending.needsDetailFetch) return;
    let active = true;
    setLoadingDetail(true);
    void agyRequest<AgyTool | { tool: AgyTool }>(agySessionPath(sessionId, `tool/${encodeURIComponent(pending.toolId)}`))
      .then((res) => {
        if (!active) return;
        const parsed = parseAgyAskQuestions(('tool' in res ? res.tool : res).input);
        if (parsed.length > 0) setDetailedQuestions(parsed);
      })
      .catch(() => { /* fallback text parser remains available */ })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => { active = false; };
  }, [sessionId, pending.toolId, pending.needsDetailFetch]);

  const questions = useMemo(
    () => (detailedQuestions && detailedQuestions.length > 0 ? detailedQuestions : pending.questions),
    [detailedQuestions, pending.questions],
  );

  // Match Codex AsyncQuestions: auto-open modal once per unseen question in this browser tab
  useEffect(() => {
    if (disabled || !questions.length) return;
    const key = `codexweb.agy-question.shown:${sessionId}:${pending.toolId}`;
    if (autoOpenedIdRef.current === key) return;
    autoOpenedIdRef.current = key;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, 'true');
    } catch { /* inline bar stays available */ }
    setModalOpen(true);
  }, [sessionId, pending.toolId, questions.length, disabled]);

  const resolvedAnswers = useMemo(() => {
    return questions.map((q, qi) => {
      if (q.isMultiSelect) {
        const picked = (multiValues[qi] ?? []).map((val) => {
          if (val === OTHER_VALUE) return (others[qi] ?? '').trim();
          return stripRecommendedPrefix(val).label;
        }).filter(Boolean);
        return picked.join('；');
      }
      const val = singleValues[qi] ?? '';
      if (!val) return '';
      if (val === OTHER_VALUE) return (others[qi] ?? '').trim();
      return stripRecommendedPrefix(val).label;
    });
  }, [questions, singleValues, multiValues, others]);

  const ready = questions.length > 0 && resolvedAnswers.every(Boolean);

  const onSingle = (idx: number, val: string) => setSingleValues((prev) => ({ ...prev, [idx]: val }));
  const onToggleMulti = (idx: number, val: string) => {
    setMultiValues((prev) => {
      const cur = prev[idx] ?? [];
      const next = cur.includes(val) ? cur.filter((item) => item !== val) : [...cur, val];
      return { ...prev, [idx]: next };
    });
  };
  const onOther = (idx: number, val: string) => setOthers((prev) => ({ ...prev, [idx]: val }));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || disabled || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const text = formatAgyQuestionAnswers(questions, resolvedAnswers);
      const ok = await onSubmit(text);
      if (ok) {
        setModalOpen(false);
      }
    } catch (cause) {
      setError(cause);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!questions.length) {
    if (!loadingDetail) return null;
    return (
      <div className="agy-question-bar" role="status">
        <Spinner label={t('common.loading')} />
      </div>
    );
  }

  return (
    <>
      <div className="agy-question-bar" role="region" aria-label={t('agy.question.title')}>
        <button
          type="button"
          className="agy-question-bar-summary"
          disabled={disabled}
          onClick={() => setModalOpen(true)}
          title={questions[0]?.question}
        >
          <Icon name="help" size={15} />
          <strong>{t('agy.question.title')}</strong>
          <span className="agy-question-badge">{t('agy.question.pendingBadge')}</span>
          <span className="agy-question-bar-preview">{questions[0]?.question}</span>
        </button>
        <button
          type="button"
          className="btn primary small"
          disabled={disabled}
          onClick={() => setModalOpen(true)}
        >
          {t('question.asyncOpen')}
        </button>
      </div>

      {modalOpen ? (
        <Modal
          title={t('agy.question.title')}
          className="agy-question-modal"
          onClose={() => { if (!submitting) setModalOpen(false); }}
          closeOnBackdropClick={false}
        >
          <form className="agy-question-form" onSubmit={(e) => void handleSubmit(e)}>
            <QuestionFields
              prefix={modalPrefix}
              questions={questions}
              singleValues={singleValues}
              multiValues={multiValues}
              others={others}
              onSingle={onSingle}
              onToggleMulti={onToggleMulti}
              onOther={onOther}
            />
            <div className="row agy-question-actions">
              <button type="submit" className="btn primary" disabled={!ready || disabled || submitting}>
                {t('question.submit')}
              </button>
              <button type="button" className="btn" disabled={submitting} onClick={() => setModalOpen(false)}>
                {t('common.cancel')}
              </button>
            </div>
            <ErrorAlert error={error} />
          </form>
        </Modal>
      ) : null}
    </>
  );
}
