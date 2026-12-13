import { useCallback, useEffect, useRef, useState } from 'react';
import { fmtDateTime, fmtRelative } from '../format';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { agyRequest, type AgyAccountUsage, type AgyQuotaBucket } from '../pages/agy/api';
import { Popover } from './Popover';
import { RailUsageRing } from './RailUsageRing';

function quotaSeverity(remainingPercent: number): '' | 'warn' | 'bad' {
  if (remainingPercent <= 10) return 'bad';
  if (remainingPercent <= 25) return 'warn';
  return '';
}

function lowestRemaining(data: AgyAccountUsage | null): number | null {
  const values = data?.usage?.groups.flatMap(group => group.buckets.map(bucket => bucket.remainingPercent))
    .filter(Number.isFinite) ?? [];
  return values.length ? Math.round(Math.max(0, Math.min(100, ...values))) : null;
}

function BucketBar({ bucket }: { bucket: AgyQuotaBucket }) {
  const { t, lang } = useI18n();
  const label = bucket.window === '5h'
    ? t('agy.account.window5h')
    : bucket.window === 'weekly'
      ? t('agy.account.windowWeekly')
      : bucket.name;
  const severity = quotaSeverity(bucket.remainingPercent);
  const resetMs = bucket.resetTime ? Date.parse(bucket.resetTime) : NaN;
  const resetText = Number.isFinite(resetMs) ? fmtDateTime(lang, resetMs) : null;
  return <div className="agy-quota-bucket">
    <div className="agy-quota-bucket-head">
      <span>{label}</span>
      <strong className={severity ? `agy-quota-${severity}` : undefined}>
        {t('agy.account.remaining', { percent: Math.round(bucket.remainingPercent) })}
      </strong>
    </div>
    <div className="agy-quota-track" aria-hidden="true">
      <span className={severity ? `agy-quota-fill-${severity}` : undefined}
        style={{ width: `${Math.max(0, Math.min(100, bucket.remainingPercent))}%` }} />
    </div>
    {resetText ? <small className="muted">{t('agy.account.resetsAt', { time: resetText })}</small> : null}
  </div>;
}

export function AgyRailUsage() {
  const { t, lang } = useI18n();
  const [data, setData] = useState<AgyAccountUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);

  const load = useCallback(async (force = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      setData(await agyRequest<AgyAccountUsage>(force ? '/account?refresh=1' : '/account'));
    } catch {
      setData(null);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(false);
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const minRemaining = lowestRemaining(data);
  const severity = minRemaining === null ? '' : quotaSeverity(minRemaining);
  const label = t('agy.account.usageTitle');

  return <Popover label={label} triggerLabel={minRemaining === null ? label : `${label} · ${t('agy.account.remaining', { percent: minRemaining })}`}
    className="workspace-rail-usage" placement="top" trigger={<RailUsageRing remaining={minRemaining} severity={severity} />}>
    {() => <div className="agy-usage-popover">
      <div className="agy-usage-popover-head">
        <strong>{t('agy.account.title')}</strong>
        <button type="button" className="btn ghost icon small" disabled={loading}
          aria-label={t('common.refresh')} title={t('common.refresh')}
          onClick={() => void load(true)}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      {data?.authenticated ? <div className="agy-usage-identity">
        <Icon name="user" size={14} />
        <span>{data.account.email || t('agy.account.unknownEmail')}</span>
      </div> : null}
      {data?.usage?.groups.length ? data.usage.groups.map(group => <div className="agy-quota-group" key={group.name}>
        <div className="agy-quota-group-title">{group.name}</div>
        {group.buckets.map(bucket => <BucketBar key={bucket.id} bucket={bucket} />)}
      </div>) : <p className="muted" style={{ margin: 0 }}>{t('agy.account.quotaUnavailable')}</p>}
      <div className="agy-usage-popover-foot">
        {data?.updatedAt ? <small className="muted">{t('overview.updatedAt', { time: fmtRelative(lang, t, data.updatedAt) })}</small> : <span />}
      </div>
    </div>}
  </Popover>;
}
