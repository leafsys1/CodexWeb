import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { Menu } from './Menu';

export function SidebarNewMenu({ onProject, onSession }: {
  onProject: () => void;
  onSession: () => void;
}) {
  const { t } = useI18n();
  return <div className="agy-new-menu">
    <Menu label={t('agy.newItem')} items={[
      { label: t('agy.createProject'), icon: 'folder', onSelect: onProject },
      { label: t('agy.createSession'), icon: 'message', onSelect: onSession },
    ]}>
      <Icon name="plus" size={14} /><span>{t('agy.newItem')}</span>
    </Menu>
  </div>;
}

const statusIcons = { all: null, running: 'activity', pinned: 'pin', attention: 'inbox' } as const;
type Filter = keyof typeof statusIcons;

export function SidebarFilters<T extends Filter>({ filters, counts, value, onChange, onLocate, collabDenoise }: {
  filters: readonly T[];
  counts: Record<T, number>;
  value: T;
  onChange: (id: T) => void;
  onLocate?: () => void;
  collabDenoise?: { active: boolean; count: number; onToggle: () => void };
}) {
  const { t } = useI18n();
  return <div className="agy-status-filters" role="group" aria-label={t('sessions.title')}>
    {filters.map(id => {
      const label = t(`agy.filter.${id}` as const);
      const count = counts[id];
      const icon = statusIcons[id];
      return <button key={id} type="button" className={`agy-filter-pill${value === id ? ' active' : ''}`}
        title={label} aria-label={label} aria-pressed={value === id}
        aria-description={id !== 'all' && count > 0 ? String(count) : undefined}
        onClick={() => onChange(id)}>
        {!icon ? label : <Icon name={icon} size={15}
          className={id === 'running' && count > 0 ? 'sidebar-running' : undefined} />}
        {id !== 'all' && count > 0 ? <small>{count}</small> : null}
      </button>;
    })}
    {collabDenoise && (collabDenoise.count > 0 || collabDenoise.active) ? (
      <button
        type="button"
        className={`agy-filter-pill${collabDenoise.active ? ' active' : ''}`}
        title={t(collabDenoise.active ? 'hub.denoise.showWorkers' : 'hub.denoise.hideWorkers', { count: collabDenoise.count })}
        aria-label={t(collabDenoise.active ? 'hub.denoise.showWorkers' : 'hub.denoise.hideWorkers', { count: collabDenoise.count })}
        aria-pressed={collabDenoise.active}
        onClick={collabDenoise.onToggle}
      >
        <Icon name="layers" size={14} />
        {collabDenoise.count > 0 ? <small>{collabDenoise.count}</small> : null}
      </button>
    ) : null}
    {onLocate && <button type="button" className="agy-filter-pill sidebar-locate-pill"
      title={t('sidebar.locateCurrent')} aria-label={t('sidebar.locateCurrent')} onClick={onLocate}>
      <Icon name="target" size={15} />
    </button>}
  </div>;
}
