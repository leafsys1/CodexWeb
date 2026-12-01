import { useCallback, useEffect, useState } from 'react';
import type { AgyIntegrationStatus } from '../../../shared/api.js';
import { ApiFailure, get } from '../api';
import { ErrorAlert, Spinner } from '../components/ui';
import { useI18n } from '../i18n';
import { useNavigate } from '../router';
import { agyRequest, AgyGoogleAuthRequired, type AgyStatus } from './agy/api';
import { AgyLogin } from './agy/AgyLogin';
import { AgyWorkspace } from './agy/AgyWorkspace';
import './agy/agy.css';

export function AgyPage({ active, admin }: { active: boolean; admin: boolean }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [gateway, setGateway] = useState<AgyIntegrationStatus | null>(null);
  const [status, setStatus] = useState<AgyStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [account, setAccount] = useState(false);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setError(null);
    try {
      const next = await get<AgyIntegrationStatus>('/api/integrations/agy/status');
      if (signal?.aborted) return;
      setGateway(next);
      const native = next.state === 'ready' ? await agyRequest<AgyStatus>('/status', undefined, signal) : null;
      if (!signal?.aborted) setStatus(native);
    } catch (cause) {
      if (!signal?.aborted) setError(cause);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [active, admin, refresh]);

  const refreshStatus = useCallback(() => { void refresh(); }, [refresh]);
  const finishSignIn = useCallback(() => {
    setAccount(false);
    if (account) navigate('/agy', true);
    refreshStatus();
  }, [account, navigate, refreshStatus]);
  const leaveAccount = useCallback(() => { setAccount(false); refreshStatus(); }, [refreshStatus]);
  const handleGatewayError = useCallback((cause: unknown) => {
    if (cause instanceof AgyGoogleAuthRequired) {
      setStatus(null);
      refreshStatus();
    } else if (cause instanceof ApiFailure && ['admin_required', 'agy_access_denied', 'agy_not_configured', 'agy_not_running'].includes(cause.code)) {
      setStatus(null);
      setError(cause);
    }
  }, [refreshStatus]);

  if (!error && status?.authenticated && !account) return <AgyWorkspace version={status.version}
    imagesAllowed={Boolean(status.images)} onAccount={() => setAccount(true)} onGatewayError={handleGatewayError} />;
  if (!error && status) return <AgyLogin initial={status.login} onDone={finishSignIn}
    onBack={account ? leaveAccount : undefined} onError={handleGatewayError} />;
  const needsAdmin = error instanceof ApiFailure && error.code === 'admin_required';
  return <main className="center-page">
    <div className="card auth-card" role="status">
      {!error && (!gateway || gateway.state === 'ready') ? <Spinner label={t('agy.connecting')} /> : <>
        <h1>{t('nav.agy')}</h1>
        {needsAdmin ? <>
          <p>{t('agy.unlockHelp')}</p>
          <button type="button" className="btn primary" onClick={() => navigate('/admin/overview')}>{t('agy.unlockAdmin')}</button>
        </> : <ErrorAlert error={error} />}
        {!error && gateway && gateway.state !== 'ready' ? <>
          <h2>{t(`agy.${gateway.state}`)}</h2><p className="muted">{t(`agy.${gateway.state}.help`)}</p>
        </> : null}
        <button type="button" className="btn" onClick={refreshStatus}>{t('common.retry')}</button>
      </>}
    </div>
  </main>;
}
