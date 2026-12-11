import { useState } from 'react';
import type { SessionAttentionLabel, SessionInfo } from '../../../../shared/api.js';
import { isAttentionEmoji, MAX_ATTENTION_EMOJI_LENGTH, MAX_ATTENTION_TEXT_LENGTH } from '../../../../shared/attentionLabel.js';
import { ErrorAlert, Modal } from '../../components/ui';
import { useI18n } from '../../i18n';

const presets = ['⭐', '🔥', '📌', '🚩', '👀', '⏳', '🧪', '✅'];

export function AttentionLabelDialog({ session, onClose, onSave }: {
  session: SessionInfo;
  onClose: () => void;
  onSave: (label: SessionAttentionLabel | null) => Promise<void>;
}) {
  const { t } = useI18n();
  const [emoji, setEmoji] = useState(session.attentionLabel?.emoji ?? presets[0]!);
  const [text, setText] = useState(session.attentionLabel?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = isAttentionEmoji(emoji.trim());

  async function save(attentionLabel: SessionAttentionLabel | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(attentionLabel);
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
        <label htmlFor="attention-emoji">{t('attention.emoji')}</label>
        <input id="attention-emoji" value={emoji} onChange={event => setEmoji(event.target.value)} disabled={busy}
          required maxLength={MAX_ATTENTION_EMOJI_LENGTH} aria-invalid={!valid} spellCheck={false} />
        {!valid ? <span className="hint">{t('attention.oneEmoji')}</span> : null}
        <div className="attention-emoji-options" role="group" aria-label={t('attention.presets')}>
          {presets.map(value => <button key={value} type="button" className="btn ghost small"
            aria-pressed={emoji === value} disabled={busy} onClick={() => setEmoji(value)}>{value}</button>)}
        </div>
      </div>
      <div className="field">
        <label htmlFor="attention-text">{t('attention.text')}</label>
        <input id="attention-text" value={text} onChange={event => setText(event.target.value)}
          maxLength={MAX_ATTENTION_TEXT_LENGTH} disabled={busy} />
      </div>
      <ErrorAlert error={error} />
      <div className="row attention-dialog-actions">
        {session.attentionLabel ? <button type="button" className="btn ghost attention-remove" disabled={busy}
          onClick={() => void save(null)}>{t('attention.remove')}</button> : null}
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className="btn primary" disabled={busy || !valid}>{t('common.save')}</button>
      </div>
    </form>
  </Modal>;
}
