import type { ThreadGoal } from '../../../../shared/api.js';
import { fmtDuration } from '../../format';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export function GoalBar({ goal, supportsGoalUpdate, readOnly, busy, onEdit, onDelete, onToggle }: {
  goal: ThreadGoal;
  supportsGoalUpdate: boolean | undefined;
  readOnly: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const paused = goal.status === 'paused';
  const label = t(paused ? 'goal.pausedGoal' : 'goal.activeGoal');
  const toggle = t(paused ? 'goal.resume' : 'goal.pause');
  return (
    <div className="goal-bar" role="group" aria-label={label}>
      <Icon name="target" size={16} />
      <div className="goal-bar-info">
        <strong>{label}</strong>
        <span className="goal-bar-objective" title={goal.objective}>{goal.objective}</span>
        {goal.timeUsedSeconds > 0 ? <span className="goal-bar-time">· {fmtDuration(t, goal.timeUsedSeconds * 1000)}</span> : null}
      </div>
      {!readOnly ? (
        <div className="goal-bar-actions">
          <button type="button" className="btn ghost icon" aria-label={t('goal.delete')} title={t('goal.delete')} disabled={busy} onClick={onDelete}>
            <Icon name="trash" size={16} />
          </button>
          <button type="button" className="btn ghost icon" aria-label={toggle} title={toggle} disabled={busy} onClick={onToggle}>
            <Icon name={paused ? 'playCircle' : 'pauseCircle'} size={17} />
          </button>
          <button type="button" className="btn ghost icon" aria-label={t('goal.edit')} title={t(supportsGoalUpdate === false ? 'goal.editAfterUpdate' : 'goal.edit')} disabled={busy || !supportsGoalUpdate} onClick={onEdit}>
            <Icon name="edit" size={16} />
          </button>
        </div>
      ) : null}
      {!readOnly && supportsGoalUpdate === false ? <small className="goal-bar-rollout">{t('goal.editAfterUpdate')}</small> : null}
    </div>
  );
}
