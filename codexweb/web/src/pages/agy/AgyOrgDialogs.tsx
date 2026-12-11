import { useState, type FormEvent } from 'react';
import type { SessionAttentionLabel } from '../../../../shared/api.js';
import { isAttentionEmoji, MAX_ATTENTION_EMOJI_LENGTH, MAX_ATTENTION_TEXT_LENGTH } from '../../../../shared/attentionLabel.js';
import { ErrorAlert, Modal } from '../../components/ui';
import { useI18n } from '../../i18n';
import { agyRequest, type AgyCollection } from './api';

const PRESET_EMOJIS = ['⭐', '🔥', '📌', '🚩', '👀', '⏳', '🧪', '✅'];

export function AgyAttentionDialog({ current, onClose, onSave }: {
  current?: SessionAttentionLabel | null;
  onClose: () => void;
  onSave: (label: SessionAttentionLabel | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const [emoji, setEmoji] = useState(current?.emoji ?? PRESET_EMOJIS[0]!);
  const [text, setText] = useState(current?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = isAttentionEmoji(emoji.trim());

  async function save(label: SessionAttentionLabel | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(label);
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return <Modal title={t('attention.title')} onClose={busy ? () => undefined : onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      if (valid) void save({ emoji: emoji.trim(), text: text.trim() });
    }}>
      <div className="field">
        <label htmlFor="agy-attention-emoji">{t('attention.emoji')}</label>
        <input id="agy-attention-emoji" value={emoji} onChange={event => setEmoji(event.target.value)} disabled={busy}
          required maxLength={MAX_ATTENTION_EMOJI_LENGTH} aria-invalid={!valid} spellCheck={false} />
        {!valid ? <span className="hint">{t('attention.oneEmoji')}</span> : null}
        <div className="attention-emoji-options" role="group" aria-label={t('attention.presets')}>
          {PRESET_EMOJIS.map(value => <button key={value} type="button" className="btn ghost small"
            aria-pressed={emoji === value} disabled={busy} onClick={() => setEmoji(value)}>{value}</button>)}
        </div>
      </div>
      <div className="field">
        <label htmlFor="agy-attention-text">{t('attention.text')}</label>
        <input id="agy-attention-text" value={text} onChange={event => setText(event.target.value)}
          maxLength={MAX_ATTENTION_TEXT_LENGTH} disabled={busy} />
      </div>
      <ErrorAlert error={error} />
      <div className="row attention-dialog-actions">
        {current ? <button type="button" className="btn ghost attention-remove" disabled={busy}
          onClick={() => void save(null)}>{t('attention.remove')}</button> : null}
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !valid}>{t('common.save')}</button>
      </div>
    </form>
  </Modal>;
}

export function AgyCollectionDialog({ collections, sessionIds, rename, onClose, onSaved }: {
  collections: AgyCollection[];
  sessionIds: string[];
  rename?: AgyCollection;
  onClose: () => void;
  onSaved: (collections: AgyCollection[], folderId?: string) => void;
}) {
  const { t } = useI18n();
  const [target, setTarget] = useState('');
  const [name, setName] = useState(rename?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (!target && !name.trim())) return;
    setBusy(true);
    setError(null);
    try {
      const result = rename
        ? await agyRequest<{ collections: AgyCollection[]; folderId?: string }>('/collections', { action: 'rename', id: rename.id, name: name.trim() })
        : await agyRequest<{ collections: AgyCollection[]; folderId?: string }>('/collections', {
            action: 'move',
            sessionIds,
            ...(target ? { id: target } : { name: name.trim() }),
          });
      onSaved(result.collections, result.folderId);
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return <Modal title={t(rename ? 'collections.rename' : 'collections.move')} onClose={busy ? () => undefined : onClose}>
    <form onSubmit={submit}>
      {!rename ? <p className="muted">{t('collections.moveDescription', { count: sessionIds.length })}</p> : null}
      {!rename && collections.length ? <div className="field">
        <label htmlFor="agy-collection-target">{t('collections.target')}</label>
        <select id="agy-collection-target" value={target} disabled={busy} onChange={event => { setTarget(event.target.value); setError(null); }}>
          <option value="">{t('collections.create')}</option>
          {collections.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select>
      </div> : null}
      {!target ? <div className="field">
        <label htmlFor="agy-collection-name">{t('collections.name')}</label>
        <input id="agy-collection-name" value={name} maxLength={120} required disabled={busy}
          onChange={event => { setName(event.target.value); setError(null); }} />
      </div> : null}
      <ErrorAlert error={error} />
      <div className="row project-dialog-actions">
        <button className="btn" type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" type="submit" disabled={busy || (!target && !name.trim())}>
          {t(rename ? 'common.save' : 'collections.moveVerb')}
        </button>
      </div>
    </form>
  </Modal>;
}

export const AGY_GROUP_COLORS = [
  { id: null, label: 'Default', hex: '#94a3b8' },
  { id: 'blue', label: 'Blue', hex: '#3b82f6' },
  { id: 'green', label: 'Green', hex: '#22c55e' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4' },
] as const;

export function AgyGroupDialog({ projectName, parentGroupName, defaultColor, initial, onClose, onSave }: {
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
        <label htmlFor="agy-group-name">{t('agy.group.name')}</label>
        <input id="agy-group-name" value={name} maxLength={120} required autoFocus
          placeholder={t('agy.group.namePlaceholder')}
          onChange={event => setName(event.target.value)} />
      </div>
      <div className="field">
        <label>{t('agy.group.color')}</label>
        <div className="agy-group-color-picker" role="radiogroup" aria-label={t('agy.group.color')}>
          {AGY_GROUP_COLORS.map(item => (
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
