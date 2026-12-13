import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useI18n } from '../../i18n';

export const PROJECT_GROUP_COLORS = [
  { id: null, label: 'Default', hex: '#94a3b8' },
  { id: 'blue', label: 'Blue', hex: '#3b82f6' },
  { id: 'green', label: 'Green', hex: '#22c55e' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4' },
] as const;

export function ProjectGroupDialog({ projectName, parentGroupName, defaultColor, initial, onClose, onSave }: {
  projectName: string;
  parentGroupName?: string;
  defaultColor?: string | null;
  initial?: { name: string; color?: string | null };
  onClose: () => void;
  onSave: (value: { name: string; color: string | null }) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState<string | null>(initial?.color ?? defaultColor ?? 'blue');

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave({ name: trimmed, color });
    onClose();
  }

  const title = initial
    ? t('agy.group.rename')
    : parentGroupName
      ? t('agy.group.createInGroup', { name: parentGroupName })
      : t('agy.group.createInProject', { name: projectName });

  return <Modal title={title} onClose={onClose}>
    <form onSubmit={submit}>
      <p className="muted" style={{ marginTop: 0 }}>{t('agy.group.hint')}</p>
      <div className="field">
        <label htmlFor="project-group-name">{t('agy.group.name')}</label>
        <input id="project-group-name" value={name} maxLength={120} required autoFocus
          placeholder={t('agy.group.namePlaceholder')}
          onChange={event => setName(event.target.value)} />
      </div>
      <div className="field">
        <label>{t('agy.group.color')}</label>
        <div className="agy-group-color-picker" role="radiogroup" aria-label={t('agy.group.color')}>
          {PROJECT_GROUP_COLORS.map(item => (
            <button key={item.id ?? 'default'} type="button" role="radio"
              aria-checked={color === item.id} aria-label={item.label}
              className={`agy-color-dot-btn${color === item.id ? ' active' : ''}`}
              onClick={() => setColor(item.id)}>
              <span className="agy-color-dot" style={{ background: item.hex }} />
            </button>
          ))}
        </div>
      </div>
      <div className="row project-dialog-actions">
        <button className="btn" type="button" onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" type="submit" disabled={!name.trim()}>{t('common.save')}</button>
      </div>
    </form>
  </Modal>;
}
