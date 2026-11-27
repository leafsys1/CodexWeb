import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { BackgroundTerminal, CommandResult, EffectiveSettings, ModelInfo, ReviewTarget, SessionInfo, SessionSettings, SessionStatus, SkillInfo, ThreadGoal } from '../../../../shared/api.js';
import { get, patch, post, qs } from '../../api';
import { keyCapped, sandboxAllowed, useSignedInKey } from '../../auth';
import { ErrorAlert, InfoTip, Modal, Spinner } from '../../components/ui';
import { fmtCompact, fmtDuration } from '../../format';
import type { MessageKey } from '../../../../shared/i18n/index.js';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { LimitMeter } from '../admin/charts';
import { DiffView } from './Transcript';

const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'] as const;
const APPROVALS = ['untrusted', 'on-request', 'never'] as const;

/** Segmented control for a nullable choice ("Default" = null). */
function Choice<T extends string | boolean>({ value, options, onChange, label }: { value: T | null; options: Array<{ value: T | null; label: string; title?: string }>; onChange: (v: T | null) => void; label: string }) {
  return (
    <div className="seg-ctl wrap" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={value === o.value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** How Codex may work in this session: permissions, reviewer, network, web search, folders, memory. */
export function SettingsDialog({ session, onClose, onSaved }: { session: SessionInfo; models?: ModelInfo[]; onClose: () => void; onSaved: (s: SessionInfo) => void }) {
  const { t } = useI18n();
  // Only offer what the signed-in key may choose; the server enforces the same caps.
  const key = useSignedInKey();
  const capped = keyCapped(key);
  const network = !key || key.allowNetwork;
  const extraFolders = !key || (key.access === 'full' && key.maxSandbox === 'danger-full-access');
  const [form, setForm] = useState<SessionSettings>(session.settings);
  const [roots, setRoots] = useState((session.settings.writableRoots ?? []).join('\n'));
  const [effective, setEffective] = useState<EffectiveSettings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ effective: EffectiveSettings }>(`/api/sessions/${session.id}`)
      .then((r) => setEffective(r.effective))
      .catch(setError);
  }, [session.id]);
  const set = (patch: Partial<SessionSettings>) => setForm((f) => ({ ...f, ...patch }));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const writableRoots = roots
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await patch<{ session: SessionInfo }>(`/api/sessions/${session.id}/settings`, { ...form, writableRoots: writableRoots.length ? writableRoots : null });
      onSaved(res.session);
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  const def = (label: string) => ({ value: null, label: t('settings.useDefault'), title: label });
  return (
    <Modal title={t('settings.sessionTitle')} onClose={onClose}>
      <form onSubmit={save} className="settings-form">
        <div className="setting-row">
          <span className="label-text">{t('settings.sandbox')}</span>
          <Choice
            label={t('settings.sandbox')}
            value={form.sandbox}
            onChange={(v) => set({ sandbox: v })}
            options={[def(effective ? t(`sandbox.${effective.sandbox}`) : ''), ...SANDBOXES.filter((x) => sandboxAllowed(key, x)).map((x) => ({ value: x, label: t(`sandbox.${x}`) }))]}
          />
          {form.sandbox === 'danger-full-access' ? (
            <span className="hint danger-text">
              <Icon name="alert" size={13} /> {t('settings.fullAccessWarning')}
            </span>
          ) : null}
        </div>
        <div className="setting-row">
          <span className="label-text">{t('settings.approvalPolicy')}</span>
          <Choice
            label={t('settings.approvalPolicy')}
            value={form.approvalPolicy}
            onChange={(v) => set({ approvalPolicy: v })}
            options={[def(''), ...APPROVALS.filter((x) => key?.approvals !== 'deny' || x === 'never').map((x) => ({ value: x, label: t(`approvalPolicy.${x}`) }))]}
          />
        </div>
        <div className="setting-row">
          <span className="label-text">{t('settings.reviewer')}</span>
          <Choice
            label={t('settings.reviewer')}
            value={form.approvalsReviewer}
            onChange={(v) => set({ approvalsReviewer: v })}
            options={[def(''), { value: 'user', label: t('reviewer.user') }, ...(capped ? [] : [{ value: 'auto_review' as const, label: t('reviewer.auto'), title: t('reviewer.autoHint') }])]}
          />
        </div>
        <div className="setting-row">
          <span className="label-text">{t('settings.network')}</span>
          <Choice
            label={t('settings.network')}
            value={form.networkAccess}
            onChange={(v) => set({ networkAccess: v })}
            options={[def(''), ...(network ? [{ value: true, label: t('common.on') }] : []), { value: false, label: t('common.off') }]}
          />
        </div>
        <div className="setting-row">
          <span className="label-text">{t('settings.webSearch')}</span>
          <Choice
            label={t('settings.webSearch')}
            value={form.webSearch}
            onChange={(v) => set({ webSearch: v })}
            options={[def(''), ...(['disabled', 'cached', 'live'] as const).filter((x) => network || x === 'disabled').map((x) => ({ value: x, label: t(`webSearch.${x}`) }))]}
          />
        </div>
        <div className="setting-row">
          <span className="label-text">{t('settings.memory')}</span>
          <Choice
            label={t('settings.memory')}
            value={form.memory}
            onChange={(v) => set({ memory: v })}
            options={[def(''), { value: true, label: t('common.on') }, { value: false, label: t('common.off') }]}
          />
        </div>
        {extraFolders ? (
          <div className="field">
            <label htmlFor="st-roots">
              {t('settings.writableRoots')} <InfoTip text={t('settings.writableRootsHint')} />
            </label>
            <textarea id="st-roots" className="mono" rows={4} value={roots} onChange={(e) => setRoots(e.target.value)} spellCheck={false} placeholder={t('settings.writableRootsPlaceholder')} />
          </div>
        ) : null}
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {t('common.save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Commands handled in the browser (no server round trip). */
export const CLIENT_COMMANDS = ['/copy', '/export', '/feedback', '/usage', '/resume', '/experimental', '/hooks', '/plugins', '/apps', '/memories', '/delete', '/ps', '/cd', '/rename', '/permissions'] as const;
export type ClientCommand = (typeof CLIENT_COMMANDS)[number];

/** Background processes Codex started (`/ps`), with stop buttons (`/stop`). */
export function TerminalsDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { t } = useI18n();
  const [list, setList] = useState<BackgroundTerminal[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    get<{ terminals: BackgroundTerminal[] }>(`/api/sessions/${sessionId}/terminals`)
      .then((r) => setList(r.terminals))
      .catch(setError);
  }, [sessionId]);
  useEffect(load, [load]);
  const stop = async (processId: string | null) => {
    try {
      await post(`/api/sessions/${sessionId}/terminals/stop`, { processId });
      load();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <Modal title={t('terminals.title')} onClose={onClose}>
      <ErrorAlert error={error} />
      {list === null ? (
        error ? null : <Spinner />
      ) : list.length === 0 ? (
        <p className="empty compact">{t('terminals.none')}</p>
      ) : (
        <>
          <ul className="list-rows">
            {list.map((x) => (
              <li key={x.processId}>
                <Icon name="terminal" size={15} />
                <div className="grow">
                  <div className="mono clip-text">{x.command}</div>
                  <div className="muted small-text">
                    {[
                      x.osPid !== null ? t('terminals.pid', { pid: x.osPid }) : null,
                      x.cpuPercent !== null ? t('terminals.cpu', { n: x.cpuPercent.toFixed(1) }) : null,
                      x.rssKb !== null ? t('unit.mb', { n: Math.round(x.rssKb / 1024) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <button type="button" className="btn small danger" onClick={() => void stop(x.processId)}>
                  {t('terminals.stop')}
                </button>
              </li>
            ))}
          </ul>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <button type="button" className="btn danger" onClick={() => void stop(null)}>
              {t('terminals.stopAll')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Send feedback to the Codex team (`/feedback`). */
export function FeedbackDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { t } = useI18n();
  const [classification, setClassification] = useState<'bug' | 'bad_result' | 'good_result' | 'other'>('bug');
  const [reason, setReason] = useState('');
  const [includeLogs, setIncludeLogs] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (sent) {
    return (
      <Modal title={t('feedback.title')} onClose={onClose}>
        <p className="empty compact">
          <Icon name="check" /> {t('feedback.sent')}
        </p>
      </Modal>
    );
  }
  return (
    <Modal title={t('feedback.title')} onClose={onClose} className="writing-dialog">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await post(url, { classification, reason: reason.trim() || null, includeLogs });
            setSent(true);
          } catch (err) {
            setError(err);
            setBusy(false);
          }
        }}
      >
        <div className="setting-row">
          <Choice
            label={t('feedback.kind')}
            value={classification}
            onChange={(v) => v && setClassification(v)}
            options={(['bug', 'bad_result', 'good_result', 'other'] as const).map((x) => ({ value: x, label: t(`feedback.${x}`) }))}
          />
        </div>
        <div className="field">
          <label htmlFor="fb-reason">{t('feedback.details')}</label>
          <textarea id="fb-reason" rows={7} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={4000} />
        </div>
        <label className="checkbox" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={includeLogs} onChange={(e) => setIncludeLogs(e.target.checked)} />
          {t('feedback.includeLogs')} <InfoTip text={t('feedback.includeLogsHint')} />
        </label>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {t('feedback.send')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Move the session to another folder in the workspace (`/cd`). */
export function FolderDialog({ session, onClose, onSaved }: { session: SessionInfo; onClose: () => void; onSaved: (s: SessionInfo) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState(session.workspacePath ?? '');
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal title={t('folder.title')} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            onSaved((await post<{ session: SessionInfo }>(`/api/sessions/${session.id}/folder`, { path: value.trim() })).session);
            onClose();
          } catch (err) {
            setError(err);
          }
        }}
      >
        <div className="field">
          <label htmlFor="cd-path">{t('folder.path')}</label>
          <input id="cd-path" className="mono" value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} autoFocus />
        </div>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary">
            {t('folder.change')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const REVIEW_VALUE_KEYS = { baseBranch: 'review.baseBranchValue', commit: 'review.commitValue', custom: 'review.customValue' } as const;

const GOAL_STATUS_KEYS: Record<string, MessageKey> = {
  active: 'goal.status.active',
  paused: 'goal.status.paused',
  blocked: 'goal.status.blocked',
  usageLimited: 'goal.status.usageLimited',
  budgetLimited: 'goal.status.budgetLimited',
  complete: 'goal.status.complete',
};

export function GoalStatus({ status }: { status: string }) {
  const { t } = useI18n();
  const key = GOAL_STATUS_KEYS[status];
  return <span className={`badge ${status === 'complete' ? 'good' : status === 'active' ? 'info' : 'warn'}`}>{key ? t(key) : status}</span>;
}

export function ReviewDialog({ sessionId, onClose, onStarted }: { sessionId: string; onClose: () => void; onStarted: (r: { requestId: string; turnId: string | null }, label: string) => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<ReviewTarget['type']>('uncommittedChanges');
  const [value, setValue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const target: ReviewTarget =
      kind === 'uncommittedChanges'
        ? { type: kind }
        : kind === 'baseBranch'
          ? { type: kind, branch: value.trim() }
          : kind === 'commit'
            ? { type: kind, sha: value.trim() }
            : { type: kind, instructions: value.trim() };
    try {
      onStarted(await post(`/api/sessions/${sessionId}/review`, { target }), `/review`);
      onClose();
    } catch (err) {
      setError(err);
    }
  };
  const needsValue = kind !== 'uncommittedChanges';
  return (
    <Modal title={t('review.title')} onClose={onClose} className={kind === 'custom' ? 'writing-dialog' : undefined}>
      <form onSubmit={submit}>
        {(['uncommittedChanges', 'baseBranch', 'commit', 'custom'] as const).map((k) => (
          <label key={k} className="checkbox" style={{ marginBottom: 8 }}>
            <input type="radio" name="review-kind" checked={kind === k} onChange={() => setKind(k)} />
            {t(`review.${k}`)}
          </label>
        ))}
        {needsValue ? (
          <div className="field" style={{ marginTop: 8 }}>
            <label htmlFor="review-value">{t(REVIEW_VALUE_KEYS[kind as keyof typeof REVIEW_VALUE_KEYS])}</label>
            {kind === 'custom' ? (
              <textarea id="review-value" rows={8} value={value} onChange={(e) => setValue(e.target.value)} required autoFocus />
            ) : (
              <input id="review-value" className="mono" value={value} onChange={(e) => setValue(e.target.value)} required autoFocus />
            )}
          </div>
        ) : null}
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={needsValue && !value.trim()}>
            {t('review.start')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DiffBlock({ turnDiff, gitDiff, gitError }: { turnDiff: string | null; gitDiff: string | null; gitError: string | null }) {
  const { t } = useI18n();
  return (
    <>
      <h3 className="section-title">{t('diff.turn')}</h3>
      {turnDiff ? <DiffView diff={turnDiff} /> : <p className="muted">{t('diff.none')}</p>}
      <h3 className="section-title" style={{ marginTop: 14 }}>
        {t('diff.git')}
      </h3>
      {gitDiff ? <DiffView diff={gitDiff} /> : gitDiff === '' ? <p className="muted">{t('diff.clean')}</p> : <p className="muted">{t('diff.notGit')}</p>}
      {gitError ? <p className="muted mono" style={{ fontSize: 12 }}>{gitError}</p> : null}
    </>
  );
}

export function DiffDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<{ turnDiff: string | null; gitDiff: string | null; gitError: string | null } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    get<typeof data>(`/api/sessions/${sessionId}/diff`).then(setData).catch(setError);
  }, [sessionId]);
  return (
    <Modal title={t('diff.title')} onClose={onClose} wide>
      <ErrorAlert error={error} />
      {data ? <DiffBlock {...data} /> : error ? null : <Spinner />}
    </Modal>
  );
}

function StatusBody({ status }: { status: SessionStatus }) {
  const { t, lang } = useI18n();
  const e = status.effective;
  return (
    <>
      <dl className="facts">
        <dt>{t('session.model')}</dt>
        <dd>{e.model ?? t('session.defaultModel')}</dd>
        <dt>{t('session.effort')}</dt>
        <dd>{e.effort ?? t('session.defaultModel')}</dd>
        <dt>{t('settings.sandbox')}</dt>
        <dd>{t(`sandbox.${e.sandbox}`)}</dd>
        <dt>{t('settings.approvalPolicy')}</dt>
        <dd>{t(`approvalPolicy.${e.approvalPolicy}`)}</dd>
        <dt>{t('settings.network')}</dt>
        <dd>{e.networkAccess ? t('common.on') : t('common.off')}</dd>
        <dt>{t('picker.summary')}</dt>
        <dd>{e.summary ? t(`summary.${e.summary}`) : t('summary.auto')}</dd>
        <dt>{t('picker.speed')}</dt>
        <dd>{e.serviceTier ? t('picker.fast') : t('picker.standard')}</dd>
        <dt>{t('composer.plan')}</dt>
        <dd>{e.mode === 'plan' ? t('common.on') : t('common.off')}</dd>
        <dt>{t('settings.reviewer')}</dt>
        <dd>{e.approvalsReviewer === 'auto_review' ? t('reviewer.auto') : t('reviewer.user')}</dd>
        <dt>{t('settings.webSearch')}</dt>
        <dd>{e.webSearch ? t(`webSearch.${e.webSearch === 'indexed' ? 'cached' : e.webSearch}`) : t('settings.useDefault')}</dd>
        {e.writableRoots.length ? (
          <>
            <dt>{t('settings.writableRoots')}</dt>
            <dd className="mono">{e.writableRoots.join(', ')}</dd>
          </>
        ) : null}
        <dt>{t('folder.path')}</dt>
        <dd className="mono">{status.session.cwd}</dd>
        <dt>{t('sessionStatus.contextWindow')}</dt>
        <dd>{status.contextWindow ? t('sessionStatus.tokensN', { n: fmtCompact(lang, status.contextWindow) }) : '—'}</dd>
        <dt>{t('sessionStatus.lastTurn')}</dt>
        <dd>
          {status.lastTurnTokens
            ? t('turn.tokens', { input: fmtCompact(lang, status.lastTurnTokens.inputTokens), output: fmtCompact(lang, status.lastTurnTokens.outputTokens) })
            : '—'}
        </dd>
        <dt>{t('sessionStatus.threadTokens')}</dt>
        <dd>
          {status.totalTokens
            ? t('turn.tokens', { input: fmtCompact(lang, status.totalTokens.input), output: fmtCompact(lang, status.totalTokens.output) })
            : '—'}
        </dd>
        <dt>{t('goal.label')}</dt>
        <dd>
          {status.goal ? (
            <>
              {status.goal.objective} <GoalStatus status={status.goal.status} />
            </>
          ) : (
            t('common.none')
          )}
        </dd>
        <dt>{t('sessionStatus.waiting')}</dt>
        <dd>{t('sessionStatus.waitingCounts', { approvals: status.pendingApprovals, questions: status.pendingQuestions })}</dd>
      </dl>
      {status.rateLimits?.primary ? (
        <div style={{ marginTop: 14 }}>
          <LimitMeter label={t('codex.limitPrimary')} window={status.rateLimits.primary} />
          {status.rateLimits.secondary ? <LimitMeter label={t('codex.limitSecondary')} window={status.rateLimits.secondary} /> : null}
        </div>
      ) : null}
    </>
  );
}

export function StatusDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    get<SessionStatus>(`/api/sessions/${sessionId}/status`).then(setStatus).catch(setError);
  }, [sessionId]);
  return (
    <Modal title={t('sessionStatus.title')} onClose={onClose}>
      <ErrorAlert error={error} />
      {status ? <StatusBody status={status} /> : error ? null : <Spinner />}
    </Modal>
  );
}

export function GoalDialog({ sessionId, initialGoal, supportsGoalUpdate, readOnly, onClose, onSaved, onDelete }: {
  sessionId: string;
  initialGoal: ThreadGoal | null | undefined;
  supportsGoalUpdate: boolean | undefined;
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDelete: () => void;
}) {
  const { t, lang } = useI18n();
  // Retain the goal the user opened. A background update must not replace their draft.
  const [goal, setGoal] = useState(initialGoal);
  const [objective, setObjective] = useState(initialGoal?.objective ?? '');
  const [budget, setBudget] = useState(String(initialGoal?.tokenBudget ?? ''));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/sessions/${sessionId}/goal`;
  const editing = goal?.status === 'paused' || goal?.status === 'active';
  const fieldsReadOnly = readOnly || (editing && !supportsGoalUpdate);
  useEffect(() => {
    if (goal !== undefined) return;
    let current = true;
    get<{ goal: ThreadGoal | null }>(url).then(({ goal: found }) => {
      if (!current) return;
      setGoal(found);
      setObjective(found?.objective ?? '');
      setBudget(String(found?.tokenBudget ?? ''));
    }).catch((err) => { if (current) setError(err); });
    return () => { current = false; };
  }, [url, goal]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (fieldsReadOnly || busy || goal === undefined || !objective.trim()) return;
    setError(null);
    setBusy(true);
    const tokenBudget = budget ? Number(budget) : null;
    try {
      if (editing) {
        await patch(url, {
          objective: objective.trim(),
          expectedStatus: goal.status,
          ...(tokenBudget !== goal.tokenBudget ? { tokenBudget } : {}),
        });
      } else {
        await post(url, { objective: objective.trim(), tokenBudget });
      }
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={t(editing && !fieldsReadOnly ? 'goal.edit' : 'goal.title')} onClose={busy ? () => undefined : onClose} closeOnBackdropClick={false} className="goal-editor-dialog"
      footer={goal !== undefined && !readOnly ? <>
        {goal ? <button type="button" className="btn danger" onClick={onDelete} disabled={busy}>{t('goal.delete')}</button> : null}
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('common.cancel')}</button>
        <button type="submit" form="goal-editor-form" className="btn primary" disabled={busy || fieldsReadOnly || !objective.trim()}>{t(editing ? 'common.save' : 'goal.set')}</button>
      </> : undefined}>
      {goal === undefined ? (error ? <ErrorAlert error={error} /> : <Spinner label={t('common.loading')} />) : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>{t('goal.body')}</p>
          {goal ? (
            <p>
              <GoalStatus status={goal.status} />{' '}
              {t('goal.progress', { tokens: fmtCompact(lang, goal.tokensUsed), time: fmtDuration(t, goal.timeUsedSeconds * 1000) })}
            </p>
          ) : null}
          {editing && !readOnly && supportsGoalUpdate === false ? <p className="muted">{t('goal.editAfterUpdate')}</p> : null}
          <form id="goal-editor-form" onSubmit={save} onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault(); if (!fieldsReadOnly && !busy) event.currentTarget.requestSubmit();
            }
          }}>
            <div className="field goal-objective-field">
              <label htmlFor="goal-objective">{t('goal.objective')}</label>
              <textarea id="goal-objective" rows={12} value={objective} onChange={(e) => setObjective(e.target.value)} required maxLength={4000} readOnly={fieldsReadOnly || busy} autoFocus />
              <div className="goal-objective-meta"><span className="muted">{t('goal.editorHint')}</span><span className="muted">{t('goal.characterCount', {count: objective.length, max: 4000})}</span></div>
            </div>
            <div className="field">
              <label htmlFor="goal-budget">{t('goal.budget')}</label>
              <input id="goal-budget" type="number" min={1} value={budget} onChange={(e) => setBudget(e.target.value)} readOnly={fieldsReadOnly} placeholder="200000" />
            </div>
            <ErrorAlert error={error} />
          </form>
        </>
      )}
    </Modal>
  );
}

/** Shows the result of a slash command that doesn't start a turn. */
export function CommandResultDialog({ result, onClose }: { result: CommandResult; onClose: () => void }) {
  const { t } = useI18n();
  const title =
    result.kind === 'help'
      ? t('commands.title')
      : result.kind === 'models'
        ? t('session.model')
        : result.kind === 'skills'
          ? t('skills.title')
          : result.kind === 'mcp'
            ? t('mcp.title')
            : result.kind === 'status'
              ? t('sessionStatus.title')
              : result.kind === 'diff'
                ? t('diff.title')
                : result.kind === 'goal'
                  ? t('goal.title')
                  : result.kind === 'terminals'
                    ? t('terminals.title')
                    : result.kind === 'info'
                      ? t('cmd.pwd')
                      : t('commands.done');
  return (
    <Modal title={title} onClose={onClose} wide={result.kind === 'diff'}>
      {result.kind === 'help' ? (
        <table className="data">
          <tbody>
            {result.commands.map((c) => (
              <tr key={c.name}>
                <td className="mono nowrap">
                  {c.name} {c.args}
                </td>
                <td>{t(commandKey(c.name))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : result.kind === 'models' ? (
        <ul>
          {result.models.map((m) => (
            <li key={m.id}>
              <strong className="mono">{m.id}</strong> {m.id === result.current ? <span className="badge info">{t('common.current')}</span> : null} — {m.description}
            </li>
          ))}
        </ul>
      ) : result.kind === 'skills' ? (
        <ul>
          {result.skills.map((s) => (
            <li key={s.path}>
              <strong>{s.name}</strong> <span className="muted">({s.scope})</span> — {s.description}
            </li>
          ))}
        </ul>
      ) : result.kind === 'mcp' ? (
        result.servers.length === 0 ? (
          <p className="muted">{t('mcp.empty')}</p>
        ) : (
          <ul>
            {result.servers.map((s) => (
              <li key={s.name}>
                <strong className="mono">{s.name}</strong> <span className="badge">{s.runtimeStatus ?? '—'}</span> {s.tools.map((x) => x.name).join(', ')}
              </li>
            ))}
          </ul>
        )
      ) : result.kind === 'status' ? (
        <StatusBody status={result.status} />
      ) : result.kind === 'diff' ? (
        <DiffBlock turnDiff={result.turnDiff} gitDiff={result.gitDiff} gitError={result.gitError} />
      ) : result.kind === 'terminals' ? (
        result.terminals.length === 0 ? (
          <p className="muted">{t('terminals.none')}</p>
        ) : (
          <ul>
            {result.terminals.map((x) => (
              <li key={x.processId} className="mono">
                {x.command}
              </li>
            ))}
          </ul>
        )
      ) : result.kind === 'info' ? (
        <p className="mono">{result.text}</p>
      ) : result.kind === 'goal' ? (
        <p>
          {result.goal ? (
            <>
              {result.goal.objective} <GoalStatus status={result.goal.status} />
            </>
          ) : (
            t('goal.none')
          )}
        </p>
      ) : (
        <p>{t('commands.done')}</p>
      )}
    </Modal>
  );
}

/** Translation key for a slash command's description. */
export function commandKey(name: string) {
  const map = {
    '/help': 'cmd.help',
    '/new': 'cmd.new',
    '/fork': 'cmd.fork',
    '/side': 'sideChat.command',
    '/undo': 'cmd.undo',
    '/model': 'cmd.model',
    '/approvals': 'cmd.approvals',
    '/sandbox': 'cmd.sandbox',
    '/network': 'cmd.network',
    '/review': 'cmd.review',
    '/compact': 'cmd.compact',
    '/diff': 'cmd.diff',
    '/init': 'cmd.init',
    '/skills': 'cmd.skills',
    '/status': 'cmd.status',
    '/mcp': 'cmd.mcp',
    '/goal': 'cmd.goal',
    '/mention': 'cmd.mention',
    '/plan': 'cmd.plan',
    '/permissions': 'cmd.permissions',
    '/rename': 'cmd.rename',
    '/archive': 'cmd.archive',
    '/unarchive': 'cmd.unarchive',
    '/delete': 'cmd.delete',
    '/resume': 'cmd.resume',
    '/clear': 'cmd.clear',
    '/cd': 'cmd.cd',
    '/pwd': 'cmd.pwd',
    '/ps': 'cmd.ps',
    '/stop': 'cmd.stop',
    '/summary': 'cmd.summary',
    '/copy': 'cmd.copy',
    '/export': 'cmd.export',
    '/feedback': 'cmd.feedback',
    '/usage': 'cmd.usage',
    '/experimental': 'cmd.experimental',
    '/hooks': 'cmd.hooks',
    '/plugins': 'cmd.plugins',
    '/apps': 'cmd.apps',
    '/memories': 'cmd.memories',
    '!': 'cmd.shell',
  } as const;
  return map[name as keyof typeof map] ?? 'cmd.help';
}

export const COMPOSER_COMMANDS = [
  '/help', '/new', '/clear', '/resume', '/fork', '/side', '/undo', '/rename', '/archive', '/unarchive', '/delete',
  '/model', '/permissions', '/approvals', '/sandbox', '/network', '/plan',
  '/review', '/compact', '/summary', '/diff', '/status', '/goal', '/init',
  '/mention', '/skills', '/mcp', '/ps', '/stop', '/cd', '/pwd',
  '/copy', '/export', '/feedback', '/usage', '/experimental', '/hooks', '/plugins', '/apps', '/memories', '!',
];

/** Fuzzy file search inside the session folder, for @-mentions. */
export function MentionDialog({ sessionId, onClose, onPick }: { sessionId: string; onClose: () => void; onPick: (f: { path: string; name: string }) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<Array<{ path: string; name: string }>>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!q.trim()) {
      setFiles([]);
      return;
    }
    const timer = setTimeout(() => {
      get<{ files: Array<{ path: string; name: string }> }>(`/api/sessions/${sessionId}/search${qs({ q: q.trim() })}`)
        .then((r) => {
          setFiles(r.files);
          setError(null);
        })
        .catch(setError);
    }, 200);
    return () => clearTimeout(timer);
  }, [q, sessionId]);
  return (
    <Modal title={t('mention.title')} onClose={onClose}>
      <div className="field">
        <label htmlFor="mention-q">{t('mention.search')}</label>
        <input id="mention-q" value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder={t('mention.placeholder')} />
      </div>
      <ErrorAlert error={error} />
      <ul className="thread-list">
        {files.map((f) => (
          <li key={f.path}>
            <div className="info">
              <div>{f.name}</div>
              <div className="muted mono" style={{ fontSize: 12 }}>
                {f.path}
              </div>
            </div>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                onPick(f);
                onClose();
              }}
            >
              {t('mention.add')}
            </button>
          </li>
        ))}
      </ul>
      {q.trim() && files.length === 0 && !error ? <p className="muted">{t('mention.none')}</p> : null}
    </Modal>
  );
}

export function SkillsDialog({ sessionId, projectRoot, onClose, onPick }: {
  sessionId: string;
  projectRoot?: string;
  onClose: () => void;
  onPick: (s: SkillInfo) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [skills, setSkills] = useState<SkillInfo[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    get<{ skills: SkillInfo[] }>(`/api/sessions/${sessionId}/skills`)
      .then((r) => setSkills(r.skills))
      .catch(setError);
  }, [sessionId]);
  const needle = query.trim().toLowerCase();
  const matches = skills?.filter((s) => !needle || [s.name, s.description].some((text) => text.toLowerCase().includes(needle))) ?? [];
  const localPrefix = projectRoot ? `${projectRoot.replace(/[/\\]+$/, '')}/.agents/skills/`.replaceAll('\\', '/') : null;
  const inProject = (skill: SkillInfo) => Boolean(localPrefix && skill.path.replaceAll('\\', '/').startsWith(localPrefix));
  const groups = projectRoot ? [
    { label: t('projects.skills'), skills: matches.filter(inProject) },
    { label: t('skills.other'), skills: matches.filter(skill => !inProject(skill)) },
  ] : [{ label: '', skills: matches }];
  return (
    <Modal title={t('skills.title')} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        {t('skills.body')}
      </p>
      <div className="field">
        <label htmlFor="skills-search">{t('skills.search')}</label>
        <input
          id="skills-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('skills.searchPlaceholder')}
          aria-controls="skills-results"
          autoFocus
        />
      </div>
      <ErrorAlert error={error} />
      {skills === null ? (
        error ? null : <Spinner />
      ) : skills.length === 0 ? (
        <p className="muted">{t('skills.none')}</p>
      ) : matches?.length === 0 ? (
        <p id="skills-results" className="muted" role="status">{t('skills.noMatches')}</p>
      ) : (
        <div id="skills-results">
          {groups.filter(group => group.skills.length).map(group => (
            <div key={group.label}>
              {group.label ? <div className="skill-group-label">{group.label}</div> : null}
            <ul className="thread-list" aria-label={group.label || undefined}>
              {group.skills.map((s) => (
                <li key={s.path}>
                  <div className="info">
                    <div>
                      <strong>{s.name}</strong> <span className="muted">({s.scope})</span>
                    </div>
                    <div className="muted" style={{ fontSize: 12, whiteSpace: 'normal' }}>
                      {s.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn small"
                    disabled={!s.enabled}
                    onClick={() => {
                      onPick(s);
                      onClose();
                    }}
                  >
                    {t('skills.use')}
                  </button>
                </li>
              ))}
            </ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function ImageUrlDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (url: string) => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  const valid = /^https:\/\/\S+$/i.test(url.trim());
  return (
    <Modal title={t('imageUrl.title')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          onAdd(url.trim());
          onClose();
        }}
      >
        <div className="field">
          <label htmlFor="image-url">{t('imageUrl.label')}</label>
          <input id="image-url" className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('imageUrl.placeholder')} autoFocus />
          <span className="hint">{t('imageUrl.hint')}</span>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!valid}>
            {t('mention.add')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
