import { useI18n } from '../i18n';
import { LangSwitch } from './ui';

export function AuthHeader() {
  const { t } = useI18n();
  return <header className="topbar">
    <a className="brand" href="/" aria-label={t('app.name')}>
      <img className="brand-logo brand-logo-light" src="/codex-logo.webp" width={24} height={24} alt="" />
      <img className="brand-logo brand-logo-dark" src="/codex-logo-dark.webp" width={24} height={24} alt="" />
      <span className="name">{t('app.name')}</span>
    </a>
    <span className="spacer" />
    <LangSwitch />
  </header>;
}
