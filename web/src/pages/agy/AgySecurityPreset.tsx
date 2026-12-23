import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiFailure } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { agyRequest, agySecurityPresets, type AgySecurityPreset } from './api';

export function AgySecurityPresetButton({ onGatewayError, composer = false }: {
  onGatewayError: (cause: unknown) => void;
  composer?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<AgySecurityPreset | null>(null);
  const [selected, setSelected] = useState<AgySecurityPreset | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const onGatewayErrorRef = useRef(onGatewayError);
  onGatewayErrorRef.current = onGatewayError;
  useEffect(() => {
    if (!open && !composer) return;
    const controller = new AbortController();
    setError(null);
    if (open) setSelected(null);
    void agyRequest<{ preset: AgySecurityPreset }>('/security-preset', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setCurrent(result.preset);
      if (open) setSelected(result.preset);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      onGatewayErrorRef.current(cause);
      setError(cause);
    });
    return () => controller.abort();
  }, [composer, open]);

  async function save() {
    if (!selected || selected === current || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await agyRequest<{ preset: AgySecurityPreset }>('/security-preset', { preset: selected });
      setCurrent(result.preset);
      setOpen(false);
    } catch (cause) {
      onGatewayError(cause);
      setError(cause);
    } finally {
      setSaving(false);
    }
  }

  const title = t('agy.securityPreset');
  const label = composer && current ? t(`agy.securityPreset.${current}`) : title;
  return <>
    <button type="button" className={composer ? 'btn agy-security-trigger' : 'btn ghost small'}
      aria-label={title} aria-haspopup="dialog" title={composer ? title + ' · ' + label : title} onClick={() => setOpen(true)}>
      <Icon name="shield" size={14} />
      <span className={composer ? undefined : 'hide-mobile'}>{label}</span>
      {composer ? <Icon name="chevronDown" size={14} /> : null}
    </button>
    {open ? createPortal(<Modal title={title} onClose={() => { if (!saving) setOpen(false); }} closeOnBackdropClick={!saving}>
      <form className="agy-form" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void save(); }}>
        <p className="muted agy-security-description">{t('agy.securityPresetScope')}</p>
        {selected === null && !error ? <Spinner /> : null}
        {selected !== null ? <div className="agy-security-options" role="radiogroup" aria-label={title}>
          {agySecurityPresets.map(value => <label key={value} className="agy-security-option">
            <input type="radio" name="agy-security-preset" checked={selected === value} disabled={saving}
              aria-label={t(`agy.securityPreset.${value}`)} onChange={() => setSelected(value)} />
            <span>
              <strong>{t(`agy.securityPreset.${value}`)}</strong>
              <small className="muted">{t(`agy.securityPreset.${value}.description`)}</small>
            </span>
          </label>)}
        </div> : null}
        {error instanceof ApiFailure && error.status === 409 ? (
          <div className="alert warn" role="alert">{t('agy.securityPresetBusy')}</div>
        ) : <ErrorAlert error={error} />}
        <div className="agy-security-actions">
          <button className="btn" type="button" disabled={saving} onClick={() => setOpen(false)}>{t('common.cancel')}</button>
          <button className="btn primary" type="submit" disabled={!selected || selected === current || saving}>{t('common.save')}</button>
        </div>
      </form>
    </Modal>, document.body) : null}
  </>;
}
