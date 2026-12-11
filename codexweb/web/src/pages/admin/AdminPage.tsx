import { useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { AuthState } from '../../../../shared/api.js';
import { post } from '../../api';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { navigate } from '../../router';
import { ApiKeysTab } from './ApiKeysTab';
import { LockedOrError } from '../AuthPages';
import { AccountCard, CodexTab } from './CodexTab';
import { AgyConfigTab } from './AgyConfigTab';
import { OverviewTab } from './OverviewTab';
import { RequestsTab } from './RequestsTab';
import { SecurityTab, TransfersTab } from './LogTabs';
import { McpTab } from './McpTab';
import { SettingsTab } from './SettingsTab';

import type { MessageKey } from '../../../../shared/i18n/index.js';
import type { IconName } from '../../icons';
import { getTheme, setTheme, type Theme } from '../../theme';
import { ReadingControls } from '../../components/ReadingSettings';
import { PanelResizer } from '../../components/PanelResizer';
import { usePanelWidth } from '../../components/panelSizing';
import { Modal } from '../../components/ui';

const SECTIONS = {
  account: ['workspace.codexAccount', 'activity'],
  codex: ['workspace.codexSettings', 'sliders'],
  agy: ['agy.config.title', 'sparkle'],
  appearance: ['workspace.appearance', 'sun'],
  keys: ['workspace.devices', 'devices'],
  overview: ['adminTab.overview', 'activity'],
  mcp: ['adminTab.mcp', 'plug'],
  files: ['adminTab.files', 'folder'],
  requests: ['adminTab.requests', 'history'],
  security: ['adminTab.security', 'shield'],
  settings: ['adminTab.settings', 'settings'],
  profile: ['workspace.profile', 'user'],
} as const satisfies Record<string, readonly [MessageKey, IconName]>;
type Section = keyof typeof SECTIONS;
const menu: Section[] = ['account', 'codex', 'agy', 'appearance', 'keys', 'overview', 'mcp', 'files', 'requests', 'security', 'settings'];

/** Keys never open the admin area: it needs the owner password (plus an authenticator code, when one is enrolled). */
function Unlock({ onAuth, supported }: { onAuth: (s: AuthState) => void; supported?: boolean }) {
  const { t } = useI18n();
  const pwRef = useRef<HTMLInputElement>(null);
  const [trustBrowser, setTrustBrowser] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Local modification: no authenticator code, and the password is read from the DOM so a
      // browser password manager filling it cannot leave the form in a stale state.
      const password = pwRef.current?.value ?? '';
      onAuth(await post<AuthState>('/api/auth/admin', { password, ...(supported ? { trustBrowser } : {}) }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="workspace-admin-unlock">
      <form className="auth-card card" onSubmit={submit}>
        <h3>
          <Icon name="shield" /> {t('admin.unlock.title')}
        </h3>
        <p>{t('admin.unlock.body')}</p>
        <div className="field">
          <label htmlFor="admin-password">{t('login.password')}</label>
          <input id="admin-password" ref={pwRef} type="password" autoComplete="current-password" required autoFocus />
        </div>
        {supported ? (
          <div className="field">
            <label className="checkbox"><input type="checkbox" checked={trustBrowser} onChange={(e) => setTrustBrowser(e.target.checked)} />{t('browserTrust.adminOption')}</label>
            <span className="hint">{t('browserTrust.adminHint')}</span>
            <span className="hint">{t('browserTrust.hint')}</span>
          </div>
        ) : null}
        <LockedOrError error={error} />
        <p />
        <button type="submit" className="btn primary" disabled={busy}>
          {t('admin.unlock.submit')}
        </button>
      </form>
    </div>
  );
}


function Appearance() {
  const { t, lang, setLang } = useI18n();
  const [theme, updateTheme] = useState(getTheme);
  return <div className="workspace-appearance">
    <p className="muted">{t('workspace.appearanceScope')}</p>
    <div className="reading-settings-grid">
      <label>{t('theme.label')}<select value={theme} onChange={event => {
        const value = event.target.value as Theme;
        setTheme(value);
        updateTheme(value);
      }}>
        {(['system', 'light', 'paper', 'dark'] as const).map(value => <option key={value} value={value}>{t(`theme.${value}`)}</option>)}
      </select></label>
      <label>{t('lang.label')}<select value={lang} onChange={event => setLang(event.target.value === 'zh-CN' ? 'zh-CN' : 'en')}>
        <option value="en">{t('lang.en')}</option>
        <option value="zh-CN">{t('lang.zh-CN')}</option>
      </select></label>
    </div>
    <ReadingControls />
  </div>;
}

export function SettingsDrawer({ address, auth, onAuth, onClose, onSignOut }: {
  address: string; auth: AuthState; onAuth: (s: AuthState) => void; onClose: () => void; onSignOut: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { width, min, max, setWidth, reset } = usePanelWidth('settings');
  const [path, anchor] = address.split('#', 2);
  const requested = path?.split('?')[0]?.split('/')[2];
  const section = requested && Object.hasOwn(SECTIONS, requested) ? requested as Section : null;
  const [expired, setExpired] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (body.current?.parentElement) body.current.parentElement.scrollTop = 0; }, [section]);
  const onAdminLost = () => setExpired(true);

  function entry(item: Section) {
    const [label, icon] = SECTIONS[item];
    return <button type="button" key={item} className="workspace-settings-entry" onClick={() => navigate('/admin/' + item, true)}>
      <Icon name={icon} size={18} />
      <span>{t(label)}</span>
      <Icon name="chevronRight" size={15} />
    </button>;
  }

  let content: ReactNode;
  if (!section) {
    content = <div className="workspace-settings-menu">{menu.map(entry)}</div>;
  } else if (section === 'appearance') {
    content = <Appearance />;
  } else if (section === 'profile') {
    content = <div className="workspace-settings-menu">
      {auth.key ? <p className="workspace-identity"><Icon name="key" size={16} />{t('nav.signedInWith', { label: auth.key.label })}</p> : null}
      {entry('keys')}
      <button type="button" className="workspace-settings-entry workspace-signout" onClick={() => void onSignOut()}>
        <Icon name="logout" size={18} /><span>{t('nav.signOut')}</span>
      </button>
    </div>;
  } else if (!auth.admin || expired) {
    content = <Unlock supported={auth.trustedBrowserSupported} onAuth={next => {
      setExpired(false);
      onAuth(next);
    }} />;
  } else {
    switch (section) {
      case 'account': content = <AccountCard onAdminLost={onAdminLost} />; break;
      case 'codex': content = <CodexTab onAdminLost={onAdminLost} anchor={anchor} />; break;
      case 'agy': content = <AgyConfigTab onAdminLost={onAdminLost} />; break;
      case 'overview': content = <OverviewTab onAdminLost={onAdminLost} />; break;
      case 'requests': content = <RequestsTab onAdminLost={onAdminLost} />; break;
      case 'keys': content = <ApiKeysTab onAdminLost={onAdminLost} auth={auth} onAuth={onAuth} />; break;
      case 'mcp': content = <McpTab onAdminLost={onAdminLost} />; break;
      case 'files': content = <TransfersTab onAdminLost={onAdminLost} />; break;
      case 'security': content = <SecurityTab onAdminLost={onAdminLost} />; break;
      case 'settings': content = <SettingsTab onAdminLost={onAdminLost} onAuth={onAuth} />; break;
    }
  }
  return <Modal title={t(section ? SECTIONS[section][0] : 'workspace.settings')} onClose={onClose} className="workspace-settings"
    style={{ '--workspace-settings-width': `${width}px` } as CSSProperties}
    headerNavigation={section ? <button type="button" className="btn ghost small" onClick={() => navigate('/admin', true)}>
      <Icon name="chevronLeft" size={15} />{t('workspace.backToSettings')}
    </button> : null}
    resizeHandle={<PanelResizer edge="left" controls="workspace-settings-content" label={t('layout.resizeSettings')}
      width={width} min={min} max={max} onChange={setWidth} onReset={reset} />}>
    <div ref={body} id="workspace-settings-content" className="workspace-settings-content">{content}</div>
  </Modal>;
}
