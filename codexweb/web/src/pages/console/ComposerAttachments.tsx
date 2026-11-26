import { useRef, type ClipboardEvent } from 'react';
import { uploadFiles } from '../../api';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export interface Attachment {
  path: string;
  name: string;
  size: number;
}

export type UploadProgress = { name: string; progress: number };

export async function uploadAttachments(
  session: string, dir: string, files: File[],
  onProgress: (progress: UploadProgress) => void,
  onSaved: (files: Attachment[]) => void,
  signal?: AbortSignal,
) {
  // Commit each successful file even if a later file in the selection fails.
  for (const file of files) {
    onProgress({ name: file.name, progress: 0 });
    const result = await uploadFiles(dir, [file], {
      session, signal, onProgress: progress => onProgress({ name: file.name, progress }),
    });
    if (signal?.aborted) return;
    onSaved(result.files);
  }
}

export function pasteAttachments(event: ClipboardEvent<HTMLTextAreaElement>, upload: (files: File[]) => void) {
  const files = Array.from(event.clipboardData.files);
  if (!files.length) return;
  event.preventDefault();
  const named = files.map((file, i) => file.name && file.name !== 'image.png' ? file :
    new File([file], `pasted-${Date.now()}-${i}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: file.type }));
  upload(named);
}

export function AttachButton({ available, disabled, onFiles }: { available: boolean; disabled: boolean; onFiles: (files: File[]) => void }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} type="file" multiple hidden disabled={!available || disabled} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      onFiles(files);
    }} />
    <button type="button" className="btn ghost icon small" onClick={() => input.current?.click()} disabled={!available || disabled}
      title={available ? t('composer.attach') : t('files.unavailable')} aria-label={t('composer.attach')}>
      <Icon name="clip" size={16} />
    </button>
  </>;
}

export function AttachmentChip({ file, onRemove, disabled }: { file: Attachment; onRemove: () => void; disabled?: boolean }) {
  const { t } = useI18n();
  return <span className="chip">
    <Icon name={/\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name) ? 'image' : 'file'} size={14} />
    <span title={file.path}>{file.name}</span>
    <button type="button" disabled={disabled} onClick={onRemove} aria-label={t('composer.removeAttachment', { name: file.name })}>
      <Icon name="x" size={14} />
    </button>
  </span>;
}

export function AttachmentProgress({ upload }: { upload: UploadProgress }) {
  const { t } = useI18n();
  const label = t('composer.uploading', { name: upload.name });
  const percent = Math.round(upload.progress * 100);
  return <div className="progress" role="progressbar" aria-label={label} title={label} aria-valuenow={percent}>
    <div style={{ width: `${percent}%` }} />
  </div>;
}
