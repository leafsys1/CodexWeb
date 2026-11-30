import { useEffect, useState } from 'react';
import { ApiFailure } from '../../api';
import { ErrorAlert } from '../../components/ui';
import { useI18n } from '../../i18n';
import { agyRequest, type LoginState } from './api';

const pending = (state: LoginState['state']) => ['starting', 'awaiting_code', 'verifying'].includes(state);

export function AgyLogin({ initial, onDone, onBack, onError }: {
  initial: LoginState; onDone: () => void; onBack?: () => void; onError: (cause: unknown) => void;
}) {
  const { t } = useI18n();
  const [login, setLogin] = useState(initial);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    if (!pending(login.state)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void agyRequest<LoginState>('/login', undefined, controller.signal).then(next => {
        if (next.state === 'complete') onDone();
        else setLogin(next);
      }).catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiFailure && cause.status === 403) onError(cause);
        setError(cause);
        setLogin({ state: 'failed' });
      });
    }, 900);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [login, onDone, onError]);

  async function command(action: string, body: unknown = {}) {
    setError(null);
    setRequesting(true);
    try {
      setLogin(await agyRequest<LoginState>('/login/' + action, body));
      if (action === 'cancel') onBack?.();
    }
    catch (cause) { onError(cause); setError(cause); }
    finally { setRequesting(false); }
  }

  let authorizationUrl: string | null = null;
  try {
    const url = new URL(login.authorizationUrl ?? '');
    if (url.origin === 'https://accounts.google.com' && url.pathname.startsWith('/o/oauth2/')) authorizationUrl = url.href;
  } catch { /* No valid URL has been issued. */ }

  return <main className="center-page">
    <section className="card auth-card agy-login">
      <h1>{t('agy.googleSignIn')}</h1>
      <p className="muted">{t('agy.googleSignInHelp')}</p>
      <ErrorAlert error={error} />
      {login.state === 'failed' && !error ? <p role="status">{t('agy.googleSignInFailed')}</p> : null}
      {login.message ? <p role="status">{login.message}</p> : null}
      {!pending(login.state) ? <button type="button" className="btn primary" disabled={requesting}
        onClick={() => void command('start')}>{t('agy.googleSignIn')}</button> : null}
      {login.state === 'awaiting_code' ? <>
        {authorizationUrl ? <a className="btn" href={authorizationUrl} target="_blank" rel="noopener noreferrer">{t('agy.openGoogle')}</a> : null}
        <form onSubmit={event => { event.preventDefault(); const value = code.trim(); setCode(''); void command('code', { code: value }); }}>
          <label htmlFor="agy-google-code">{t('agy.authorizationCode')}</label>
          <input id="agy-google-code" value={code} onChange={event => setCode(event.target.value)} autoComplete="off" />
          <button type="submit" className="btn primary" disabled={requesting || !code.trim()}>{t('common.confirm')}</button>
        </form>
      </> : null}
      {pending(login.state) ? <button type="button" className="btn" disabled={requesting}
        onClick={() => { setCode(''); void command('cancel'); }}>{t('common.cancel')}</button> : null}
      {onBack && !pending(login.state) ? <button type="button" className="btn" disabled={requesting}
        onClick={onBack}>{t('common.back')}</button> : null}
    </section>
  </main>;
}
