import { useEffect, useState } from 'react';
import type { FileEntry } from '../../../../shared/api.js';
import { fileUrl, get, qs } from '../../api';
import { ErrorAlert, Spinner } from '../../components/ui';
import { previewKind } from '../../filePreview';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export function canPreviewText(entry: FileEntry): boolean {
  return entry.type === 'file' && ['html', 'markdown', 'csv', 'json', 'text'].includes(previewKind(entry.name, entry.mime));
}

export function InlineFilePreview({ entry, sessionId, onBack, onExpand, onEdit }: {
  entry: FileEntry;
  sessionId?: string;
  onBack: () => void;
  onExpand: () => void;
  onEdit?: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const controller = new AbortController();
    void get<{ text: string }>('/api/files/text' + qs({ path: entry.path, session: sessionId }), controller.signal)
      .then(result => { if (!controller.signal.aborted) setText(result.text); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause); });
    return () => controller.abort();
  }, [entry.path, sessionId]);

  return <section className="file-inline-preview" aria-label={entry.name}>
    <div className="file-inline-header">
      <button type="button" className="btn ghost icon small" aria-label={t('files.backToList')} title={t('files.backToList')} onClick={onBack}>
        <Icon name="chevronLeft" size={16} />
      </button>
      <strong title={entry.path}>{entry.name}</strong>
    </div>
    <div className="file-inline-actions">
      <button type="button" className="btn small" onClick={onExpand}>{t('files.fullPreview')}</button>
      {onEdit ? <button type="button" className="btn small" onClick={onEdit}>{t('files.edit')}</button> : null}
      <a className="btn small" href={fileUrl(entry.path, 'download', sessionId)} download>{t('common.download')}</a>
    </div>
    <div className="file-inline-content">
      {error ? <ErrorAlert error={error} /> : text === null ? <Spinner label={t('common.loading')} /> : (
        <pre className="file-inline-text">{text}</pre>
      )}
    </div>
  </section>;
}
