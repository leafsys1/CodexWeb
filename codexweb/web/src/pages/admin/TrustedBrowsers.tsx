import { useState } from 'react';
import type { AuthState, TrustedBrowserInfo } from '../../../../shared/api.js';
import { del, get, post } from '../../api';
import { ConfirmDialog, ErrorAlert, Spinner } from '../../components/ui';
import { fmtRelative } from '../../format';
import { useI18n } from '../../i18n';
import { useAdminData } from './common';

/** Isolated from the legacy keys screen: never mounted against an older backend. */
export function TrustedBrowsers({ auth, onAuth, onAdminLost }: { auth: AuthState; onAuth: (s: AuthState) => void; onAdminLost: () => void }) {
  const { t, lang } = useI18n();
  const { data, error, reload } = useAdminData<{ browsers: TrustedBrowserInfo[] }>('/api/admin/trusted-browsers', onAdminLost, 20_000);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<TrustedBrowserInfo | null>(null);
  const grant = async (admin: boolean) => {
    setBusy(true);
    setActionError(null);
    try {
      onAuth(await post<AuthState>('/api/auth/trusted-browser', { admin }));
      void reload();
    } catch (err) { setActionError(err); }
    finally { setBusy(false); }
  };
  return (
    <section>
      <h2 className="section-title">{t('browserTrust.title')}</h2>
      <p className="hint">{t('browserTrust.hint')}</p>
      <p className="hint">{t('browserTrust.mfaRequired')}</p>
      {auth.trustedBrowser ? <p role="status">{t(auth.trustedBrowser.admin ? 'browserTrust.activeAdmin' : 'browserTrust.activeConsole')}</p> : null}
      <div className="row">
        {!auth.trustedBrowser ? <button className="btn" type="button" disabled={busy} onClick={() => void grant(false)}>{t('browserTrust.grantConsole')}</button> : null}
        {!auth.trustedBrowser?.admin ? <button className="btn" type="button" disabled={busy} onClick={() => void grant(true)}>{t('browserTrust.grantAdmin')}</button> : null}
      </div>
      <ErrorAlert error={error ?? actionError} />
      {!data ? (error ? null : <Spinner />) : data.browsers.length === 0 ? <p>{t('browserTrust.empty')}</p> : (
        <div className="table-wrap"><table className="data">
          <thead><tr><th>{t('browserTrust.key')}</th><th>{t('browserTrust.permissions')}</th><th>{t('browserTrust.lastUsed')}</th><th>{t('browserTrust.browser')}</th><th>{t('keys.actions')}</th></tr></thead>
          <tbody>{data.browsers.map((b) => <tr key={b.id}>
            <td>{b.apiKeyLabel ?? b.apiKeyId} {b.current ? <span className="badge info">{t('browserTrust.current')}</span> : null}</td>
            <td>{t(b.admin ? 'browserTrust.admin' : 'browserTrust.console')} · {t(`keys.console.${b.access}`)} {!b.valid ? <span className="badge warn">{t('browserTrust.invalid')}</span> : null}</td>
            <td>{fmtRelative(lang, t, b.lastUsedAt)}<div className="mono muted">{b.ip ?? '—'}</div></td>
            <td className="clip" title={b.userAgent ?? undefined}><div>{b.userAgent ?? '—'}</div><div className="mono muted small-text">{b.id}</div></td>
            <td><button className="btn small danger" type="button" onClick={() => setRevoke(b)}>{t('browserTrust.revoke')}</button></td>
          </tr>)}</tbody>
        </table></div>
      )}
      {revoke ? <ConfirmDialog title={t('browserTrust.revokeTitle')} message={t('browserTrust.revokeBody')} confirmLabel={t('browserTrust.revoke')} danger onClose={() => setRevoke(null)} onConfirm={async () => {
        await del(`/api/admin/trusted-browsers/${encodeURIComponent(revoke.id)}`);
        // The current browser may have revoked itself; reconcile both login and admin state.
        onAuth(await get<AuthState>('/api/auth/state'));
        void reload();
      }} /> : null}
    </section>
  );
}
