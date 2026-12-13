import type { RateLimitWindow } from '../../../shared/codex.js';
import { limitSeverity, useCodexStatus } from '../codexStatus';
import { fmtRelative } from '../format';
import { useI18n } from '../i18n';
import { LimitMeter } from '../pages/admin/charts';
import { Popover } from './Popover';
import { RailUsageRing } from './RailUsageRing';

function reportedWindow(window: RateLimitWindow | null | undefined): window is RateLimitWindow {
  return window != null && Number.isFinite(window.usedPercent);
}

export function CodexRailUsage() {
  const { t, lang } = useI18n();
  const { status } = useCodexStatus();
  const limits = status?.signedIn && status.account?.type === 'chatgpt' ? status.rateLimits : null;
  const primary = reportedWindow(limits?.primary) ? limits.primary : null;
  const secondary = reportedWindow(limits?.secondary) ? limits.secondary : null;
  const compact = primary ?? secondary;
  const used = compact ? Math.max(0, Math.min(100, compact.usedPercent)) : null;
  const severity = used === null ? '' : limitSeverity(used);
  const remaining = used === null ? null : Math.round(100 - used);
  const label = t('workspace.codexUsage');

  return <Popover label={label} triggerLabel={remaining === null ? label : `${label} · ${t('agy.account.remaining', { percent: remaining })}`}
    className="workspace-rail-usage" placement="top" trigger={<RailUsageRing remaining={remaining} severity={severity} />}>
    {() => <>
      <strong>{t('workspace.codexUsage')}</strong>
      {primary ? <LimitMeter label={t('codex.limitPrimary')} window={primary} showRemaining /> : null}
      {secondary ? <LimitMeter label={t('codex.limitSecondary')} window={secondary} showRemaining /> : null}
      {!compact ? <p className="muted">{t('codex.limitsUnavailable')}</p> : null}
      {compact && status?.rateLimitsAt ? <small className="muted">
        {t('overview.updatedAt', { time: fmtRelative(lang, t, status.rateLimitsAt) })}
      </small> : null}
    </>}
  </Popover>;
}
