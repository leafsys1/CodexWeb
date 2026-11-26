import { useCallback, useEffect, useState } from 'react';
import type { AgyIntegrationStatus } from '../../../shared/api.js';
import { ApiFailure, get } from '../api';
import { ErrorAlert, Spinner } from '../components/ui';
import { DshReturn } from '../components/DshReturn';
import { useI18n } from '../i18n';
import { navigate } from '../router';

export function AgyPage() {
  const { t } = useI18n();
  const [status, setStatus] = useState<AgyIntegrationStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await get<AgyIntegrationStatus>('/api/integrations/agy/status'));
      setError(null);
    } catch (value) {
      setError(value);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  const needsAdmin = error instanceof ApiFailure && error.code === 'admin_required';
  const frameUrl = status?.state === 'ready' && !error ? status.frameUrl : null;
  return (
    <main className="dsh-page">
      {!frameUrl ? <DshReturn /> : null}
      <div className={frameUrl ? 'dsh-content' : 'dsh-content center-page'}>
        {frameUrl ? (
          <iframe className="dsh-frame" src={frameUrl} title={t('nav.agy')} allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" />
        ) : (
          <div className="card dsh-state" role="status">
            {!status && !error ? <Spinner label={t('agy.connecting')} /> : <>
              <h1>{t('nav.agy')}</h1>
              {needsAdmin ? (
                <>
                  <p>{t('agy.unlockHelp')}</p>
                  <button type="button" className="btn primary" onClick={() => navigate('/admin')}>{t('agy.unlockAdmin')}</button>
                </>
              ) : <ErrorAlert error={error} />}
              {!error && status ? (
                <><h2>{t(`agy.${status.state}`)}</h2><p className="muted">{t(`agy.${status.state}.help`)}</p></>
              ) : null}
              <button type="button" className="btn" onClick={() => void refresh()}>{t('common.retry')}</button>
            </>}
          </div>
        )}
      </div>
    </main>
  );
}
