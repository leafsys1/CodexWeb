import { useState, type FormEvent } from 'react';
import type { SessionCollection } from '../../../../shared/api.js';
import { patch, put } from '../../api';
import { clientUuid } from '../../clientUuid';
import { ErrorAlert, Modal } from '../../components/ui';
import { useI18n } from '../../i18n';

export function SessionCollectionDialog({
  collections, sessionIds, rename, onClose, onSaved,
}: {
  collections: SessionCollection[];
  sessionIds: string[];
  rename?: SessionCollection;
  onClose: () => void;
  onSaved: (collections: SessionCollection[], folderId: string) => void;
}) {
  const { t } = useI18n();
  const [newId] = useState(clientUuid);
  const [target, setTarget] = useState('');
  const [name, setName] = useState(rename?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (!target && !name.trim())) return;
    setBusy(true);
    setError(null);
    const id = rename?.id ?? (target || newId);
    const body = { name: name.trim() };
    const url = `/api/session-collections/${id}`;
    try {
      const result = rename
        ? await patch<{ collections: SessionCollection[] }>(url, body)
        : await put<{ collections: SessionCollection[] }>(`${url}/members`, {
            sessionIds, ...(!target ? body : {}),
          });
      onSaved(result.collections, id);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return <Modal title={t(rename ? 'collections.rename' : 'collections.move')} onClose={busy ? () => undefined : onClose}>
    <form onSubmit={submit}>
      {!rename ? <p className="muted">{t('collections.moveDescription', { count: sessionIds.length })}</p> : null}
      {!rename && collections.length ? <div className="field">
        <label htmlFor="collection-target">{t('collections.target')}</label>
        <select id="collection-target" value={target} disabled={busy} onChange={event => { setTarget(event.target.value); setError(null); }}>
          <option value="">{t('collections.create')}</option>
          {collections.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select>
      </div> : null}
      {!target ? <div className="field">
        <label htmlFor="collection-name">{t('collections.name')}</label>
        <input id="collection-name" value={name} maxLength={120} required disabled={busy}
          onChange={event => { setName(event.target.value); setError(null); }} />
      </div> : null}
      <ErrorAlert error={error} />
      <div className="row project-dialog-actions">
        <button className="btn" type="button" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button className="btn primary" type="submit" disabled={busy || (!target && !name.trim())}>
          {t(rename ? 'common.save' : 'collections.moveVerb')}
        </button>
      </div>
    </form>
  </Modal>;
}
