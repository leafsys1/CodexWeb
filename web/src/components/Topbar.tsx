import { useEffect, useRef, useState } from 'react';
import type { AuthState } from '../../../shared/api.js';
import { limitSeverity, useCodexStatus } from '../codexStatus';
import { getTheme, setTheme, type Theme } from '../theme';
import { ReadingSettings } from './ReadingSettings';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { navigate, usePath } from '../router';
import { LangSwitch } from './ui';
import { Popover } from './Popover';

function CodexPill() {
  const { t } = useI18n();
  const { status } = useCodexStatus();
  if (!status) return null;
  const tone = status.state !== 'ready' ? 'bad' : status.signedIn ? 'good' : 'warn';
  const label = status.state !== 'ready' ? t(`codex.state.${status.state}`) : status.signedIn ? t('codex.state.ready') : t('overview.accountNone');
  const primary = status.rateLimits?.primary;
  return (
    <span className="status-pill codex-status-pill" title={status.version ? `codex ${status.version}` : undefined}>
      <span className={`dot ${tone}`} aria-hidden="true" />
      <span className="codex-status-label">{label}</span>
      {primary ? (
        <span className={`mini-meter hide-mobile ${limitSeverity(primary.usedPercent)}`} title={t('codex.limits')}>
          <span className="m-track">
            <span className="m-fill" style={{ width: `${Math.min(100, primary.usedPercent)}%` }} />
          </span>
          {Math.round(primary.usedPercent)}%
        </span>
      ) : null}
    </span>
  );
}

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON = { system: 'monitor', light: 'sun', dark: 'moon' } as const;
const destinations = [
  { href: '/', label: 'nav.console', icon: 'message' },
  { href: '/admin', label: 'nav.admin', icon: 'sliders' },
  { href: '/dsh', label: 'nav.dsh', icon: 'terminal' },
  { href: '/agy', label: 'nav.agy', icon: 'bolt' },
] as const;

function ThemeSwitch() {
  const { t } = useI18n();
  const [theme, set] = useState<Theme>(getTheme);
  const label = `${t('theme.label')}: ${t(`theme.${theme}`)}`;
  return (
    <button
      type="button"
      className="btn ghost icon small"
      aria-label={label}
      title={label}
      onClick={() => {
        const next = NEXT_THEME[theme];
        setTheme(next);
        set(next);
      }}
    >
      <Icon name={THEME_ICON[theme]} size={16} />
    </button>
  );
}

export function Topbar({ auth, onSignOut }: { auth: AuthState; onSignOut?: () => void }) {
  const { t } = useI18n();
  const path = usePath();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const container = nav.current;
    const current = container?.querySelector<HTMLElement>('[aria-current="page"]');
    if (container && current) container.scrollLeft = Math.max(0, current.offsetLeft - container.offsetLeft + current.offsetWidth - container.clientWidth);
  }, [path]);
  const loggedIn = auth.loggedIn && Boolean(onSignOut);
  const current = destinations.find(item => item.href === path || item.href === '/admin' && path.startsWith('/admin')) ?? destinations[0];
  const go = (to: string, close?: () => void) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    close?.();
    navigate(to);
  };
  return (
    <header className={`topbar${loggedIn ? ' signed-in' : ''}`}>
      <a className="brand" href="/" aria-label={t('app.name')} onClick={loggedIn ? go('/') : undefined}>
        <img className="brand-logo brand-logo-light" src="/codex-logo.webp" width={24} height={24} alt="" aria-hidden="true" />
        <img className="brand-logo brand-logo-dark" src="/codex-logo-dark.webp" width={24} height={24} alt="" aria-hidden="true" />
        <span className="name">{t('app.name')}</span>
      </a>
      {loggedIn ? <>
        <nav ref={nav} className="topnav" aria-label={t('nav.menu')}>
          {destinations.map(item => <a key={item.href} href={item.href} onClick={go(item.href)}
            aria-current={item === current ? 'page' : undefined}>{t(item.label)}</a>)}
        </nav>
        <Popover className="phone-navigation" label={t('nav.menu')}
          trigger={<><span>{t(current.label)}</span><Icon name="chevronDown" size={14} /></>}>
          {close => <nav className="phone-navigation-links" aria-label={t('nav.menu')}>
            {destinations.map(item => <a key={item.href} href={item.href} onClick={go(item.href, close)}
              aria-current={item === current ? 'page' : undefined}>
              <Icon name={item.icon} size={16} />{t(item.label)}
            </a>)}
          </nav>}
        </Popover>
      </> : null}
      <span className="spacer" />
      {loggedIn ? <CodexPill /> : null}
      <ReadingSettings />
      <ThemeSwitch />
      <LangSwitch />
      {loggedIn && auth.key ? (
        <span className="status-pill hide-mobile" title={t('nav.signedInWith', { label: auth.key.label })}>
          <Icon name="key" size={14} />
          {auth.key.label}
        </span>
      ) : null}
      {loggedIn ? (
        <button type="button" className="btn ghost small topbar-signout" onClick={onSignOut} aria-label={t('nav.signOut')} title={t('nav.signOut')}>
          <Icon name="logout" size={16} />
          <span className="hide-mobile">{t('nav.signOut')}</span>
        </button>
      ) : null}
    </header>
  );
}
