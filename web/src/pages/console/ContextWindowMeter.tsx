import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ContextWindowUsage } from '../../../../shared/api.js';
import { fmtNumber } from '../../format';
import { useI18n } from '../../i18n';
import { useAppActive } from '../../router';
import './contextWindow.css';

// Use the same compact token units in both languages, as in the Codex composer.
const tokenUnits = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });
const compactCount = (tokens: number) => tokenUnits.format(tokens).replace('K', 'k');

export function ContextWindowMeter({ usage }: { usage: ContextWindowUsage | null }) {
  const { t, lang } = useI18n();
  const tooltipId = useId();
  const meter = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const [display, setDisplay] = useState<'closed' | 'preview' | 'pinned'>('closed');
  const active = useAppActive();
  const open = active && display !== 'closed';
  const percent = usage && usage.maxTokens !== null && usage.maxTokens > 0
    ? Math.round(100 * usage.usedTokens / usage.maxTokens)
    : null;
  const label = t('sessionStatus.contextWindow');
  const counts = (format: (tokens: number) => string) => {
    if (!usage) return '';
    return usage.maxTokens === null || usage.maxTokens <= 0
      ? t('contextWindow.used', { used: format(usage.usedTokens) })
      : t('contextWindow.counts', { used: format(usage.usedTokens), max: format(usage.maxTokens) });
  };
  const exactCounts = open ? counts(n => fmtNumber(lang, n)) : '';

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = meter.current!;
    const tip = tooltip.current!;
    const place = () => {
      const { left, width } = anchor.getBoundingClientRect();
      const centered = left + (width - tip.offsetWidth) / 2;
      const bounded = Math.max(8, Math.min(centered, document.documentElement.clientWidth - tip.offsetWidth - 8));
      tip.style.left = `${bounded - left}px`;
    };
    const outside = (event: PointerEvent) => {
      if (!anchor.contains(event.target as Node)) setDisplay('closed');
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setDisplay('closed');
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(tip);
    if (anchor.parentElement) observer.observe(anchor.parentElement);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const preview = () => setDisplay(prev => prev === 'pinned' ? prev : 'preview');

  return (
    <div ref={meter} className="context-window-meter"
      onPointerEnter={event => { if (event.pointerType !== 'touch') preview(); }}
      onPointerLeave={() => setDisplay(prev => prev === 'pinned' ? prev : 'closed')}>
      <button type="button" className="chip-btn context-window-trigger" aria-label={label}
        aria-expanded={open} aria-describedby={open ? tooltipId : undefined}
        onFocus={preview} onBlur={() => setDisplay('closed')}
        onClick={() => setDisplay(prev => prev === 'pinned' ? 'closed' : 'pinned')}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" pathLength="100" className="context-window-track"
            strokeDasharray={percent === null ? '9 5' : undefined} />
          {percent !== null && percent > 0 ? (
            <circle cx="10" cy="10" r="7.5" pathLength="100" stroke="currentColor" strokeLinecap="round"
              strokeDasharray={`${Math.min(100, percent)} 100`} transform="rotate(-90 10 10)" />
          ) : null}
        </svg>
      </button>
      {open ? (
        <div ref={tooltip} role="tooltip" id={tooltipId} className="context-window-tooltip">
          <span>{label}</span>
          {percent !== null ? <span>{t('contextWindow.percent', { percent })}</span> : null}
          {usage ? <strong title={exactCounts}>
            <span aria-hidden="true">{counts(compactCount)}</span>
            <span className="sr-only">{exactCounts}</span>
          </strong> : null}
          {percent === null ? <span>{t(usage ? 'contextWindow.unknownLimit' : 'contextWindow.pending')}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
