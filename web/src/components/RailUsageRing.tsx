import type { CSSProperties } from 'react';

export function RailUsageRing({ remaining, severity }: { remaining: number | null; severity: '' | 'warn' | 'bad' }) {
  const percent = remaining === null || !Number.isFinite(remaining) ? null : Math.round(Math.max(0, Math.min(100, remaining)));
  return <span className="workspace-rail-usage-ring" aria-hidden="true" data-severity={severity}
    style={{ '--usage-remaining': `${percent ?? 0}%` } as CSSProperties}>
    <strong className="workspace-rail-usage-percent">{percent === null ? '—' : `${percent}%`}</strong>
  </span>;
}
