import { useCallback, useEffect, useState } from 'react';
import type { AuthState } from '../../shared/api.js';
import { authEvents, get, post } from './api';
import { SignedInKeyContext } from './auth';
import { CodexStatusProvider } from './codexStatus';
import { ErrorAlert, Spinner } from './components/ui';
import { AuthHeader } from './components/Topbar';
import { WorkspaceShell } from './components/WorkspaceShell';
import { useI18n } from './i18n';
import { SetupWizard, SignInPage } from './pages/AuthPages';
import { navigate } from './router';
import { usePhoneViewport } from './usePhoneViewport';

export function App() {
  usePhoneViewport();
  const { t } = useI18n();
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState<unknown>(null);

  const refresh = useCallback(async () => {
    try {
      setAuth(await get<AuthState>('/api/auth/state'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onLost = () => void refresh();
    authEvents.addEventListener('lost', onLost);
    return () => authEvents.removeEventListener('lost', onLost);
  }, [refresh]);

  const signOut = async () => {
    try {
      setAuth(await post<AuthState>('/api/auth/logout'));
    } catch {
      void refresh();
    }
    navigate('/', true);
  };

  if (!auth) {
    return (
      <div className="app">
        <AuthHeader />
        <main className="center-page">
          {error ? (
            <div className="auth-card card">
              <ErrorAlert error={error} />
              <p />
              <button type="button" className="btn" onClick={() => void refresh()}>
                {t('common.retry')}
              </button>
            </div>
          ) : (
            <Spinner label={t('common.loading')} />
          )}
        </main>
      </div>
    );
  }

  if (!auth.setupComplete || !auth.loggedIn) {
    return (
      <div className="app">
        <AuthHeader />
        <main className="center-page">{!auth.setupComplete ? <SetupWizard onDone={setAuth} /> : <SignInPage onSignedIn={setAuth} trustedBrowserSupported={auth.trustedBrowserSupported} />}</main>
      </div>
    );
  }

  return (
    <CodexStatusProvider>
      <SignedInKeyContext.Provider value={auth.key}>
        <WorkspaceShell key={auth.key?.id} auth={auth} onAuth={setAuth} onSignOut={signOut} />
      </SignedInKeyContext.Provider>
    </CodexStatusProvider>
  );
}
