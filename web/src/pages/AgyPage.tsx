import { useCallback, useEffect, useRef, useState } from 'react';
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
  const verifiedAt = useRef<number | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(async (force = false) => {
    if (!force && inFlight.current) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    inFlight.current = controller;
    setError(null);
    try {
      const next = await get<AgyIntegrationStatus>('/api/integrations/agy/status', signal);
      if (signal.aborted) return;
      setGateway(next);
      const native = next.state === 'ready'
        ? await agyRequest<AgyStatus>(force ? '/status?refresh=1' : '/status', undefined, signal)
        : null;
      if (!signal.aborted) {
        setStatus(native);
        verifiedAt.current = native?.authenticated ? performance.now() : null;
      }
    } catch (cause) {
      if (!signal.aborted) {
        verifiedAt.current = null;
        setError(cause);
      }
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, []);

  useEffect(() => {
    if (!admin) {
      setStatus(null);
      setGateway(null);
      setError(null);
    }
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
      verifiedAt.current = null;
    };
  }, [admin]);

  useEffect(() => {
    if (!admin) return;
    const checkedAt = verifiedAt.current;
    if (checkedAt === null || (active && performance.now() - checkedAt >= 60_000)) {
      void refresh();
    }
  }, [active, admin, refresh]);

  const refreshStatus = useCallback(() => { verifiedAt.current = null; void refresh(true); }, [refresh]);
  const openAccount = useCallback(() => setAccount(true), []);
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
      inFlight.current?.abort();
      inFlight.current = null;
      verifiedAt.current = null;
      setStatus(null);
      setError(cause);
    }
  }, [refreshStatus]);

  if (admin && !error && status?.authenticated && !account) return <AgyWorkspace active={active} featuresReady={Boolean(status.capabilities?.localWorkspace)} version={status.version}
    email={status.account?.email ?? null}
    imagesAllowed={Boolean(status.images)} onAccount={openAccount} onGatewayError={handleGatewayError} />;
  if (admin && !error && status) return <AgyLogin initial={status.login} email={status.account?.email ?? null} onDone={finishSignIn}
    onBack={account ? leaveAccount : undefined} onError={handleGatewayError} />;
  const needsAdmin = !admin || (error instanceof ApiFailure && error.code === 'admin_required');
  return <main className="center-page">
    <div className="card auth-card" role="status">
      {!needsAdmin && !error && (!gateway || gateway.state === 'ready') ? <Spinner label={t('agy.connecting')} /> : <>
        <h1>{t('nav.agy')}</h1>
        {needsAdmin ? <>
          <p>{t('agy.unlockHelp')}</p>
          <button type="button" className="btn primary" onClick={() => navigate('/admin/overview')}>{t('agy.unlockAdmin')}</button>
        </> : <ErrorAlert error={error} />}
        {!error && gateway && gateway.state !== 'ready' ? <>
          <h2>{t(`agy.${gateway.state}`)}</h2><p className="muted">{t(`agy.${gateway.state}.help`)}</p>
        </> : null}
        {admin ? <button type="button" className="btn" onClick={refreshStatus}>{t('common.retry')}</button> : null}
      </>}
    </div>
  </main>;
}
