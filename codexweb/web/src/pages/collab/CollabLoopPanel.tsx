import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import {
  configureServerCollabLoop,
  controlServerCollabLoop,
  DEFAULT_AUDIT_PROMPT,
  DEFAULT_FIX_PROMPT,
  fetchExistingEngineSessions,
  filterExistingSessions,
  formatSessionOptionLabel,
  updateServerCollabGoal,
  type CollabLeadEngine,
  type CollabLoopConfig,
  type CollabTaskRecord,
  type ExistingEngineSessionPool,
} from './collabHubApi';

const DEFAULT_ROUND_PRESETS = [3, 5, 10, 20, 50];

export function MaxRoundsInput({
  value,
  onChange,
  min = 1,
  max = 200,
  presets = DEFAULT_ROUND_PRESETS,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  presets?: number[];
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft((prev) => {
      const parsed = Number(prev);
      if (prev === '' || (Number.isFinite(parsed) && parsed === value)) return prev === '' ? prev : String(value);
      return String(value);
    });
  }, [value]);

  const commit = (raw: string) => {
    const cleaned = raw.replace(/[^\d]/g, '');
    if (!cleaned) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.trunc(Number(cleaned))));
    setDraft(String(clamped));
    onChange(clamped);
  };

  const step = (delta: number) => {
    const base = draft.trim() ? Number(draft) : value;
    const clamped = Math.min(max, Math.max(min, Math.trunc((Number.isFinite(base) ? base : value) + delta)));
    setDraft(String(clamped));
    onChange(clamped);
  };

  return (
    <div className="hub-rounds-control">
      <div className="hub-rounds-stepper">
        <button type="button" className="btn small hub-rounds-step-btn" onClick={() => step(-1)} aria-label="-1">−</button>
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          className="hub-rounds-input"
          value={draft}
          onChange={(e) => {
            const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
            setDraft(digits);
            if (digits) {
              const n = Number(digits);
              if (n >= min && n <= max) onChange(n);
            }
          }}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') { e.preventDefault(); step(1); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); step(-1); }
          }}
        />
        <button type="button" className="btn small hub-rounds-step-btn" onClick={() => step(1)} aria-label="+1">+</button>
      </div>
      <div className="hub-rounds-presets">
        {presets.map((n) => (
          <button
            key={n}
            type="button"
            className={`hub-rounds-chip ${value === n ? 'is-active' : ''}`}
            onClick={() => {
              setDraft(String(n));
              onChange(n);
            }}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SessionSidePicker({
  roleLabel,
  engine,
  onEngineChange,
  sessionId,
  onSessionChange,
  pool,
  selectLabel,
  emptyLabel,
  filterPlaceholder,
  engineOrder = ['agy', 'codex'],
  onRefresh,
  refreshing,
}: {
  roleLabel: string;
  engine: CollabLeadEngine;
  onEngineChange: (next: CollabLeadEngine) => void;
  sessionId: string;
  onSessionChange: (next: string) => void;
  pool: ExistingEngineSessionPool;
  selectLabel: string;
  emptyLabel: string;
  filterPlaceholder: string;
  engineOrder?: [CollabLeadEngine, CollabLeadEngine];
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const { t } = useI18n();
  const [filterText, setFilterText] = useState('');
  const allForEngine = engine === 'agy' ? pool.agy : pool.codex;
  const loadErr = engine === 'agy' ? pool.agyError : pool.codexError;
  const filtered = useMemo(() => filterExistingSessions(allForEngine, filterText), [allForEngine, filterText]);

  return (
    <div className="hub-loop-side-card">
      <div className="hub-loop-side-head">
        <strong>{roleLabel}</strong>
        <div className="hub-seg">
          {engineOrder.map((eng) => (
            <button
              key={eng}
              type="button"
              className={`hub-seg-btn ${engine === eng ? 'is-active' : ''}`}
              onClick={() => {
                if (engine !== eng) {
                  onEngineChange(eng);
                  onSessionChange('');
                  setFilterText('');
                }
              }}
            >
              {eng === 'agy' ? t('nav.agy') : t('nav.console')}
            </button>
          ))}
        </div>
      </div>

      <div className="hub-loop-filter-row">
        <input
          type="search"
          className="hub-loop-side-filter"
          value={filterText}
          placeholder={filterPlaceholder}
          onChange={(e) => setFilterText(e.target.value)}
        />
        {filterText ? (
          <button
            type="button"
            className="btn ghost icon small"
            title={t('hub.loop.clearFilter')}
            aria-label={t('hub.loop.clearFilter')}
            onClick={() => setFilterText('')}
          >
            <Icon name="x" size={12} />
          </button>
        ) : null}
        <span className="hub-loop-count-tag">
          {filterText.trim() ? `${filtered.length}/${allForEngine.length}` : `${allForEngine.length}`}
        </span>
        {onRefresh ? (
          <button
            type="button"
            className="btn ghost icon small"
            disabled={refreshing}
            title={t('common.refresh')}
            aria-label={t('common.refresh')}
            onClick={onRefresh}
          >
            <Icon name="refresh" size={12} />
          </button>
        ) : null}
      </div>

      <select
        value={sessionId}
        aria-label={selectLabel}
        onChange={(e) => onSessionChange(e.target.value)}
      >
        <option value="">{filtered.length ? selectLabel : emptyLabel}</option>
        {sessionId && !filtered.some((s) => s.id === sessionId) ? (
          <option value={sessionId}>
            {(() => {
              const found = allForEngine.find((s) => s.id === sessionId);
              return found ? formatSessionOptionLabel(found) : sessionId;
            })()}
          </option>
        ) : null}
        {filtered.map((s) => (
          <option key={s.id} value={s.id}>{formatSessionOptionLabel(s)}</option>
        ))}
      </select>

      {filterText.trim() && filtered.length === 0 && allForEngine.length > 0 ? (
        <div className="hub-loop-filter-hint">
          <span>{t('hub.loop.filterZeroHint', { total: allForEngine.length })}</span>
          <button type="button" className="btn ghost small" onClick={() => setFilterText('')}>
            {t('hub.loop.clearFilter')}
          </button>
        </div>
      ) : null}

      {loadErr ? (
        <div className="hub-loop-filter-hint is-err">
          <span>{t('hub.loop.poolLoadError', { engine: engine === 'agy' ? t('nav.agy') : t('nav.console'), err: loadErr })}</span>
          {onRefresh ? (
            <button type="button" className="btn ghost small" onClick={onRefresh}>{t('common.refresh')}</button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function CollabLoopBar({
  task,
  onTaskUpdated,
  onJumpChannel,
  onEditGoal,
  onOpenSettings,
}: {
  task: CollabTaskRecord;
  onTaskUpdated: (next: CollabTaskRecord) => void;
  onJumpChannel: (engine: CollabLeadEngine, sessionId: string) => void;
  onEditGoal: () => void;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const loop = task.loop;
  if (!loop) return null;

  const isActive = loop.state === 'cli_active' || loop.state === 'waiting_dev' || loop.state === 'waiting_audit';
  const engineShort = (eng: CollabLeadEngine) => (eng === 'agy' ? t('nav.agy') : t('nav.console'));

  const runAction = async (body: Parameters<typeof controlServerCollabLoop>[1]) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const updated = await controlServerCollabLoop(task.id, body);
      onTaskUpdated(updated);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`hub-loop-bar hub-loop-st-${loop.state}`} role="region" aria-label={t('hub.mode.loop')}>
      <div className="hub-loop-bar-main">
        <span className={`hub-loop-badge is-${isActive ? 'cli_active' : loop.state}`}>
          <span className="hub-loop-dot" aria-hidden="true" />
          <span>{t(`hub.loop.state.${isActive ? 'cli_active' : loop.state}`)}</span>
        </span>
        <span className="hub-loop-round">{t('hub.loop.cliRoundBadge', { round: loop.round })}</span>
        <div className="hub-loop-pair">
          <button
            type="button"
            className="hub-loop-node is-current"
            onClick={() => onJumpChannel(loop.devEngine, loop.devSessionId)}
          >
            <span className={`hub-eng-dot hub-eng-dot-${loop.devEngine}`} aria-hidden="true" />
            <span>{`${t('hub.loop.devRole')} · ${engineShort(loop.devEngine)}`}</span>
          </button>
          <span className="hub-loop-arrow" aria-hidden="true">⇄</span>
          <button
            type="button"
            className="hub-loop-node"
            onClick={() => onJumpChannel(loop.auditEngine, loop.auditSessionId)}
          >
            <span className={`hub-eng-dot hub-eng-dot-${loop.auditEngine}`} aria-hidden="true" />
            <span>{`${t('hub.loop.auditRole')} · ${engineShort(loop.auditEngine)}`}</span>
          </button>
        </div>
        {loop.lastSummary ? <span className="hub-loop-summary" title={loop.lastSummary}>{loop.lastSummary}</span> : null}
      </div>

      <div className="hub-loop-actions">
        {loop.state !== 'passed' ? (
          <button
            type="button"
            className="btn small"
            disabled={busy}
            title={t('hub.loop.relayNowTitle')}
            onClick={() => void runAction({ action: 'relay_now', direction: 'dev_to_audit' })}
          >
            <Icon name="send" size={12} />
            <span className="hide-mobile">{t('hub.loop.relayNow')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn small"
          disabled={busy}
          title={t('hub.loop.editGoalTitle')}
          onClick={onEditGoal}
        >
          <Icon name="edit" size={12} />
          <span className="hide-mobile">{t('hub.loop.editGoalBtn')}</span>
        </button>
        {isActive ? (
          <button type="button" className="btn small" disabled={busy} onClick={() => void runAction({ action: 'pause' })}>
            <Icon name="pauseCircle" size={13} />
            <span className="hide-mobile">{t('hub.loop.pause')}</span>
          </button>
        ) : loop.state !== 'passed' ? (
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void runAction({ action: 'resume' })}>
            <Icon name="play" size={12} />
            <span className="hide-mobile">{t('hub.loop.resume')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn ghost icon small"
          title={t('hub.loop.settings')}
          aria-label={t('hub.loop.settings')}
          onClick={onOpenSettings}
        >
          <Icon name="sliders" size={14} />
        </button>
      </div>
      {err || loop.lastError ? <div className="hub-loop-err">{err || loop.lastError}</div> : null}
    </div>
  );
}

export function CollabGoalModal({
  task,
  onClose,
  onTaskUpdated,
}: {
  task: CollabTaskRecord;
  onClose: () => void;
  onTaskUpdated: (next: CollabTaskRecord) => void;
}) {
  const { t } = useI18n();
  const [goalDraft, setGoalDraft] = useState<string>(task.goal ?? '');
  const hasDevSession = Boolean(task.loop?.devSessionId || task.leadSessionId);
  const [syncToDev, setSyncToDev] = useState<boolean>(hasDevSession);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updateServerCollabGoal(task.id, {
        goal: goalDraft,
        syncToDev: hasDevSession && syncToDev && Boolean(goalDraft.trim()),
      });
      onTaskUpdated(res.task);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t('hub.loop.editGoalTitle')} onClose={saving ? () => undefined : onClose} wide>
      <div className="hub-loop-modal">
        <label className="hub-field">
          <span>{t('hub.loop.devGoalLabel')}</span>
          <textarea
            className="hub-goal-input"
            rows={8}
            maxLength={12000}
            value={goalDraft}
            placeholder={t('hub.loop.editGoalPlaceholder')}
            onChange={(e) => setGoalDraft(e.target.value)}
            autoFocus
          />
        </label>

        {hasDevSession ? (
          <label className="hub-loop-sync-check">
            <input
              type="checkbox"
              checked={syncToDev}
              onChange={(e) => setSyncToDev(e.target.checked)}
              disabled={!goalDraft.trim()}
            />
            <span>
              <strong>{t('hub.loop.syncGoalToDev')}</strong>
              <small>{t('hub.loop.syncGoalToDevHint')}</small>
            </span>
          </label>
        ) : null}

        {error ? <p className="hub-error">{error}</p> : null}

        <div className="hub-create-foot">
          <span className="spacer" />
          <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="btn primary" disabled={saving} onClick={() => void handleSave()}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function CollabLoopModal({
  task,
  onClose,
  onTaskUpdated,
}: {
  task: CollabTaskRecord;
  onClose: () => void;
  onTaskUpdated: (next: CollabTaskRecord) => void;
}) {
  const { t, lang } = useI18n();
  const existing: CollabLoopConfig | null = task.loop ?? null;

  // Infer sensible defaults from current task participants
  const defaultDevEngine: CollabLeadEngine = existing?.devEngine ?? task.leadEngine;
  const defaultDevId = existing?.devSessionId ?? task.leadSessionId ?? '';
  const otherWorker = task.workers.find((w) => (w.engine === 'codex' || w.engine === 'agy') && !(w.engine === defaultDevEngine && w.id === defaultDevId));
  const defaultAuditEngine: CollabLeadEngine = existing?.auditEngine ?? (otherWorker?.engine === 'agy' ? 'agy' : 'codex');
  const defaultAuditId = existing?.auditSessionId ?? otherWorker?.id ?? '';

  const [devEngine, setDevEngine] = useState<CollabLeadEngine>(defaultDevEngine);
  const [devSessionId, setDevSessionId] = useState<string>(defaultDevId);
  const [auditEngine, setAuditEngine] = useState<CollabLeadEngine>(defaultAuditEngine);
  const [auditSessionId, setAuditSessionId] = useState<string>(defaultAuditId);
  const [devGoal, setDevGoal] = useState<string>(task.goal ?? '');
  const [syncGoalToDev, setSyncGoalToDev] = useState<boolean>(true);
  const [notifyOnBind, setNotifyOnBind] = useState<boolean>(!existing);
  const [auditPrompt, setAuditPrompt] = useState<string>(existing?.auditPrompt ?? DEFAULT_AUDIT_PROMPT);
  const [fixPrompt, setFixPrompt] = useState<string>(existing?.fixPrompt ?? DEFAULT_FIX_PROMPT);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const goalChanged = devGoal.trim() !== (task.goal ?? '').trim();
  const [pool, setPool] = useState<ExistingEngineSessionPool>({ agy: [], codex: [] });
  const [loadingPool, setLoadingPool] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPool = useCallback(() => {
    setLoadingPool(true);
    void fetchExistingEngineSessions()
      .then((res) => setPool(res))
      .finally(() => setLoadingPool(false));
  }, []);

  useEffect(() => {
    loadPool();
  }, [loadPool]);

  const handleSave = async () => {
    if (!devSessionId || !auditSessionId) {
      setError(t('hub.loop.pickBothError'));
      return;
    }
    if (devEngine === auditEngine && devSessionId === auditSessionId) {
      setError(t('hub.loop.sameSessionError'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const sameBinding = existing
        && existing.devEngine === devEngine
        && existing.devSessionId === devSessionId
        && existing.auditEngine === auditEngine
        && existing.auditSessionId === auditSessionId;
      let updated = sameBinding
        ? await controlServerCollabLoop(task.id, {
            action: 'update',
            auditPrompt,
            fixPrompt,
            ...(goalChanged ? { goal: devGoal, syncToDev: syncGoalToDev && Boolean(devGoal.trim()) } : {}),
          })
        : await configureServerCollabLoop(task.id, {
            devEngine,
            devSessionId,
            auditEngine,
            auditSessionId,
            auditPrompt,
            fixPrompt,
            notifyPeers: notifyOnBind,
            attachExisting: true,
          });
      if (!sameBinding && goalChanged) {
        const goalRes = await updateServerCollabGoal(task.id, {
          goal: devGoal,
          syncToDev: syncGoalToDev && Boolean(devGoal.trim()),
        });
        updated = goalRes.task;
      }
      onTaskUpdated(updated);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDisable = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await controlServerCollabLoop(task.id, { action: 'stop' });
      onTaskUpdated(updated);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={t('hub.loop.settings')} onClose={saving ? () => undefined : onClose} wide>
      <div className="hub-loop-modal">
        {loadingPool && pool.agy.length === 0 && pool.codex.length === 0 ? <Spinner label={t('common.loading')} /> : (
          <div className="hub-loop-pair-grid">
            <SessionSidePicker
              roleLabel={t('hub.loop.devRole')}
              engine={devEngine}
              onEngineChange={setDevEngine}
              sessionId={devSessionId}
              onSessionChange={setDevSessionId}
              pool={pool}
              selectLabel={t('hub.loop.selectDevSession')}
              emptyLabel={t('hub.loop.noSessions')}
              filterPlaceholder={t('hub.loop.filterSessions')}
              engineOrder={['agy', 'codex']}
              onRefresh={loadPool}
              refreshing={loadingPool}
            />
            <SessionSidePicker
              roleLabel={t('hub.loop.auditRole')}
              engine={auditEngine}
              onEngineChange={setAuditEngine}
              sessionId={auditSessionId}
              onSessionChange={setAuditSessionId}
              pool={pool}
              selectLabel={t('hub.loop.selectAuditSession')}
              emptyLabel={t('hub.loop.noSessions')}
              filterPlaceholder={t('hub.loop.filterSessions')}
              engineOrder={['codex', 'agy']}
              onRefresh={loadPool}
              refreshing={loadingPool}
            />
          </div>
        )}

        {!existing ? (
          <label className="hub-loop-sync-check">
            <input
              type="checkbox"
              checked={notifyOnBind}
              onChange={(e) => setNotifyOnBind(e.target.checked)}
            />
            <span>
              <strong>{t('hub.loop.notifyBindLabel')}</strong>
              <small>{t('hub.loop.notifyBindHint')}</small>
            </span>
          </label>
        ) : null}

        <div className="hub-cli-cheat">
          <div className="hub-cli-cheat-head">
            <strong>{t('hub.loop.cliCheatTitle')}</strong>
            <span className="muted">{t('hub.loop.cliCheatSub')}</span>
          </div>
          {[
            {
              key: 'audit',
              label: t('hub.loop.cliDevToAuditLabel'),
              cmd: `collab-task send ${task.id} --to audit --message "<阶段交付摘要与证据路径>"`,
            },
            {
              key: 'dev',
              label: t('hub.loop.cliAuditToDevLabel'),
              cmd: `collab-task send ${task.id} --to dev --steer --verdict fix --message "<审计问题与修改要求>"`,
            },
          ].map((row) => (
            <div key={row.key} className="hub-cli-cheat-row">
              <span className="hub-cli-cheat-label">{row.label}</span>
              <code>{row.cmd}</code>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => {
                  void navigator.clipboard?.writeText(row.cmd);
                  setCopiedCmd(row.key);
                  setTimeout(() => setCopiedCmd((cur) => (cur === row.key ? null : cur)), 1500);
                }}
              >
                {copiedCmd === row.key ? t('common.copied') : t('common.copy')}
              </button>
            </div>
          ))}
        </div>

        <label className="hub-field">
          <span>{t('hub.loop.devGoalLabel')}</span>
          <textarea
            className="hub-goal-input"
            rows={4}
            maxLength={12000}
            value={devGoal}
            placeholder={t('hub.loop.editGoalPlaceholder')}
            onChange={(e) => setDevGoal(e.target.value)}
          />
        </label>

        {goalChanged && devGoal.trim() ? (
          <label className="hub-loop-sync-check">
            <input
              type="checkbox"
              checked={syncGoalToDev}
              onChange={(e) => setSyncGoalToDev(e.target.checked)}
            />
            <span>
              <strong>{t('hub.loop.syncGoalToDev')}</strong>
              <small>{t('hub.loop.syncGoalToDevHint')}</small>
            </span>
          </label>
        ) : null}

        <label className="hub-field">
          <span>{t('hub.loop.auditPromptLabel')}</span>
          <textarea rows={4} value={auditPrompt} onChange={(e) => setAuditPrompt(e.target.value)} />
        </label>

        <label className="hub-field">
          <span>{t('hub.loop.fixPromptLabel')}</span>
          <textarea rows={3} value={fixPrompt} onChange={(e) => setFixPrompt(e.target.value)} />
        </label>

        {existing ? (
          <div className="hub-loop-history">
            <h4>{t('hub.loop.historyTitle', { count: existing.history.length })}</h4>
            {existing.history.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>{t('hub.loop.historyEmpty')}</p>
            ) : (
              <ul>
                {[...existing.history].reverse().map((h, idx) => (
                  <li key={`${h.round}-${h.at}-${idx}`}>
                    <span className="hub-loop-h-meta">
                      <strong>{`#${h.round}`}</strong>
                      <span>
                        {h.from === 'user'
                          ? t('hub.loop.historyGoalUpdated')
                          : h.to === 'audit'
                            ? t('hub.loop.historyDevToAudit')
                            : h.to === 'dev'
                              ? t('hub.loop.historyAuditToDev')
                              : h.to === 'done'
                                ? t('hub.loop.historyPassed')
                                : t('hub.loop.historyBlocked')}
                      </span>
                      {h.at ? <span className="muted">{fmtRelative(lang, t, h.at)}</span> : null}
                    </span>
                    {h.snippet ? <p>{h.snippet}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {error ? <p className="hub-error">{error}</p> : null}

        <div className="hub-create-foot">
          {existing ? (
            <button type="button" className="btn danger" disabled={saving} onClick={() => void handleDisable()}>
              {t('hub.loop.disable')}
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="btn primary" disabled={saving} onClick={() => void handleSave()}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
