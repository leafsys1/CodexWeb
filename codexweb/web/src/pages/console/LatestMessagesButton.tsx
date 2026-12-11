import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export function LatestMessagesButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  const label = t('search.latest');
  return <button type="button" className="btn latest-message-jump" aria-label={label} title={label} onClick={onClick}>
    <Icon name="chevronDown" size={20} />
  </button>;
}
