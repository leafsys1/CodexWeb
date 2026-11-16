import { useCallback, useEffect, useState } from 'react';
import type { DshIntegrationStatus } from '../../../shared/api.js';
import { get } from '../api';
import { ErrorAlert, Spinner } from '../components/ui';
import { useI18n } from '../i18n';
import { navigate } from '../router';

export function DshPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<DshIntegrationStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = useCallback(async () => {
    try { setStatus(await get<DshIntegrationStatus>('/api/integrations/dsh/status')); setError(null); }
    catch (value) { setError(value); }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    // Once mounted, the native UI owns reconnects. Do not discard its editor or drafts.
    if (status?.state === 'ready') return;
    const interval = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(interval);
  }, [refresh, status?.state]);

  const frameUrl = status?.state === 'ready' && !error ? status.frameUrl : null;
  return (
    <main className={frameUrl ? 'dsh-page' : 'center-page dsh-page'}>
      <a className="dsh-return" href="/" aria-label={t('dsh.backToCodexWeb')} title={t('dsh.backToCodexWeb')} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate('/');
      }}><span className="dsh-return-arrow" aria-hidden="true">←</span><span className="dsh-return-label">{t('dsh.backToCodexWeb')}</span><span className="dsh-return-short" aria-hidden="true">{t('common.back')}</span></a>
      {frameUrl ? <iframe className="dsh-frame" src={frameUrl} title={t('nav.dsh')} allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" /> : <div className="card dsh-state" role="status">
        {!status && !error ? <Spinner label={t('dsh.connecting')} /> : <>
          <h1>{t('nav.dsh')}</h1>
          <ErrorAlert error={error} />
          {!error && status ? <><h2>{t(`dsh.${status.state}`)}</h2><p className="muted">{t(`dsh.${status.state}.help`)}</p></> : null}
          <button type="button" className="btn" onClick={() => void refresh()}>{t('common.retry')}</button>
        </>}
      </div>}
    </main>
  );
}
