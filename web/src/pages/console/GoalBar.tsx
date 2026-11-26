import type { ThreadGoal } from '../../../../shared/api.js';
import { fmtDuration } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { GoalStatus } from './SessionTools';

export function GoalBar({ goal, editable, busy, onToggle, onEdit, onClear }: {
  goal: ThreadGoal;
  editable: boolean;
  busy: boolean;
  onToggle: (resume: boolean) => void;
  onEdit: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  const active = goal.status === 'active';
  const paused = goal.status === 'paused';
  const toggle = t(paused ? 'goal.resume' : 'goal.pause');

  return (
    <section className="goal-bar" aria-label={t('goal.label')} aria-busy={busy}>
      <Icon name="target" size={16} />
      <div className="goal-bar-info">
        <span className="goal-bar-state" role="status">
          {active || paused ? <strong>{t(active ? 'goal.activeGoal' : 'goal.pausedGoal')}</strong> : <GoalStatus status={goal.status} />}
        </span>
        <span className="goal-bar-objective" title={goal.objective}>{goal.objective}</span>
        {goal.timeUsedSeconds > 0 ? <span className="goal-bar-time">· {fmtDuration(t, goal.timeUsedSeconds * 1000)}</span> : null}
      </div>
      {editable ? (
        <div className="goal-bar-actions">
          <button type="button" className="btn ghost small icon" aria-label={t('goal.clear')} title={t('goal.clear')} disabled={busy} onClick={onClear}>
            <Icon name="trash" size={16} />
          </button>
          {active || paused ? (
            <button type="button" className="btn ghost small icon" aria-label={toggle}
              title={t(paused ? 'goal.resume' : 'goal.pauseHint')} disabled={busy} onClick={() => onToggle(paused)}>
              <Icon name={paused ? 'play' : 'pause'} size={16} />
            </button>
          ) : null}
          <button type="button" className="btn ghost small icon" aria-label={t('goal.edit')} title={t('goal.edit')} disabled={busy} onClick={onEdit}>
            <Icon name="edit" size={16} />
          </button>
        </div>
      ) : null}
    </section>
  );
}
