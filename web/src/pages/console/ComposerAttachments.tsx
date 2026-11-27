import { useRef, useState, type ClipboardEvent } from 'react';
import { ImageViewer } from '../../components/ImageViewer';
import { fileUrl, uploadFiles } from '../../api';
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
  // Some browsers expose clipboard images only through DataTransferItemList.
  if (!files.length) for (const item of Array.from(event.clipboardData.items)) {
    if(item.kind==='file'){const file=item.getAsFile();if(file)files.push(file);}
  }
  if (!files.length) return;
  event.preventDefault();
  const stamp=Date.now();
  const named = files.map((file, i) => file.name && file.name !== 'image.png' ? file :
    new File([file], `pasted-${stamp}-${i}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml','svg').replace(/[^a-z0-9]/gi,'')||'png'}`, { type: file.type }));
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

export function AttachmentChip({ file, onRemove, disabled, sessionId }: { file: Attachment; onRemove: () => void; disabled?: boolean; sessionId?:string }) {
  const { t } = useI18n();const [preview,setPreview]=useState(false);
  const image=/\.(png|jpe?g|gif|webp|bmp|avif|ico|svg)$/i.test(file.name);
  const url=fileUrl(file.path,'view',sessionId);
  return <><span className={'chip attachment-chip'+(image?' image-attachment-chip':'')}>
    {image?<button type="button" className="attachment-thumbnail" aria-label={`${t('image.view')}: ${file.name}`} title={t('image.view')} onClick={()=>setPreview(true)}><img src={url} alt="" loading="lazy"/></button>:<Icon name="file" size={14}/>}
    <span title={file.path}>{file.name}</span>
    <button type="button" disabled={disabled} onClick={onRemove} aria-label={t('composer.removeAttachment', { name: file.name })}>
      <Icon name="x" size={14} />
    </button>
  </span>{preview?<ImageViewer source={{url,name:file.name,download:fileUrl(file.path,'download',sessionId)}} onClose={()=>setPreview(false)}/>:null}</>;
}

export function AttachmentProgress({ upload }: { upload: UploadProgress }) {
  const { t } = useI18n();
  const label = t('composer.uploading', { name: upload.name });
  const percent = Math.round(upload.progress * 100);
  return <div className="progress" role="progressbar" aria-label={label} title={label} aria-valuenow={percent}>
    <div style={{ width: `${percent}%` }} />
  </div>;
}
