import { useI18n } from '../i18n';
import { navigate } from '../router';

export function DshReturn() {
  const { t } = useI18n();
  return <a className="dsh-return" href="/" draggable={false} aria-label={t('dsh.backToCodexWeb')} title={t('dsh.backToCodexWeb')}
    onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); navigate('/');
    }}>
    <span className="dsh-return-arrow" aria-hidden="true">←</span><span className="dsh-return-label">{t('dsh.backToCodexWeb')}</span><span className="dsh-return-short" aria-hidden="true">{t('common.back')}</span>
  </a>;
}
