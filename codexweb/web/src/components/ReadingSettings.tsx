import { useState } from 'react';
import { FONT_SIZES, getFontSize, setFontSize, type FontSize } from '../fontSize';
import { READING_DENSITIES, READING_MODES, READING_SIZES, defaultReadingPreferences, setReadingPreferences, useReadingPreferences, type ReadingPreferences } from '../readingPreferences';
import { useI18n } from '../i18n';

export function ReadingControls() {
  const { t } = useI18n();
  const [preferences, update] = useReadingPreferences();
  const [uiSize, setUiSize] = useState<FontSize>(getFontSize);
  const reset = () => {
    const next = defaultReadingPreferences();
    setReadingPreferences(next);
    setFontSize('100'); setUiSize('100');
  };
  return <div className="workspace-reading-controls">
      <div className="reading-pure-row">
        <div>
          <strong>{t('reading.pureMode')}</strong>
          <div className="muted small-text">{t('reading.pureModeHint')}</div>
        </div>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={preferences.pureReading}
          aria-label={t('reading.pureMode')}
          onClick={() => update({ pureReading: !preferences.pureReading })}
        >
          <span className="knob" />
        </button>
      </div>
      <fieldset className="reading-fieldset">
        <legend>{t('reading.mode')}</legend>
        <div className="reading-mode-grid">
          {READING_MODES.map(mode => <button type="button" key={mode} className="reading-mode-option" aria-pressed={preferences.mode === mode}
            onClick={() => update({ mode })}>
            <strong>{t(`reading.mode.${mode}`)}</strong>
            <span>{t(`reading.mode.${mode}.help`)}</span>
          </button>)}
        </div>
      </fieldset>
      <div className="reading-settings-grid">
        <label>{t('reading.size')}<select value={preferences.size} onChange={e => update({ size: e.target.value as ReadingPreferences['size'] })}>
          {READING_SIZES.map(value => <option key={value} value={value}>{t('reading.sizeOption', { size: value })}</option>)}
        </select></label>
        <label>{t('reading.density')}<select value={preferences.density} onChange={e => update({ density: e.target.value as ReadingPreferences['density'] })}>
          {READING_DENSITIES.map(value => <option key={value} value={value}>{t(`reading.density.${value}`)}</option>)}
        </select></label>
        <label>{t('fontSize.label')}<select value={uiSize} onChange={e => {
          const value = e.target.value as FontSize; setFontSize(value); setUiSize(value);
        }}>
          {FONT_SIZES.map(value => <option key={value} value={value}>{value}%</option>)}
        </select></label>
      </div>
      <div className="reading-preview">
        <div className="reading-preview-label">{t('reading.preview')}</div>
        <div className="msg-agent">
          <div className="markdown"><h3>{t('reading.previewTitle')}</h3><p>{t('reading.previewText')}</p>
          <p>{t('reading.previewText2')}</p></div>
        </div>
      </div>
      <div><button type="button" className="btn small" onClick={reset}>{t('reading.reset')}</button></div>
  </div>;
}
