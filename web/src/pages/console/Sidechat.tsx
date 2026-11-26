import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ModelInfo } from '../../../../shared/api.js';
import { ApiFailure, post, uploadFiles } from '../../api';
import { Popover } from '../../components/Popover';
import { ErrorAlert, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { renderMarkdown } from '../../markdown';

type Attachment = { path: string; name: string; size: number };
type Message = { question: string; files: Attachment[]; model: string };
type Exchange = Message & { answer: string };

export function Sidechat({ sessionId, workspacePath, models, parentModel, parentRunning, open, onClose }: {
  sessionId: string;
  workspacePath: string | null;
  models: ModelInfo[];
  parentModel: string | null;
  parentRunning: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Message | null>(null);
  const [model, setModel] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  const uploadingRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null);

  const displayModel = models.find(entry => entry.id === (model || parentModel))?.displayName || model || parentModel;

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    if (open && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [open, exchanges, pending, error]);

  useEffect(() => {
    const field = input.current;
    if (open && field) {
      field.style.height = 'auto';
      field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
    }
  }, [draft, open]);

  const upload = async (selected: File[]) => {
    if (workspacePath === null || !selected.length || sending.current || uploadingRef.current) return;
    setError(null);
    if (selected.length + files.length > 4 || [...selected, ...files].reduce((sum, file) => sum + file.size, 0) > 4 * 1024 * 1024) {
      setError(new ApiFailure(413, 'file_too_large', t('sidechat.attachmentLimit')));
      return;
    }
    uploadingRef.current = true;
    setUploading(true);
    try {
      const dir = [workspacePath, 'uploads', 'sidechat', sessionId].filter(Boolean).join('/');
      for (const file of selected) {
        const result = await uploadFiles(dir, [file], { session: sessionId });
        setFiles(current => [...current, ...result.files]);
      }
    } catch (error) {
      setError(error);
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = draft.trim();
    if ((!question && !files.length) || sending.current || uploadingRef.current) return;
    const message = { question, files, model };
    sending.current = true;
    setDraft('');
    setPending(message);
    setError(null);
    try {
      const { answer } = await post<{ answer: string }>(`/api/sessions/${sessionId}/sidechat`, {
        question,
        ...(model ? { model } : {}),
        attachments: files.map(file => file.path),
        previous: exchanges.slice(-2).map(exchange => ({ question: exchange.question, answer: exchange.answer.slice(0, 1600) })),
      });
      setExchanges(current => [...current, { ...message, answer }]);
    } catch (err) {
      setDraft(question);
      setError(err);
    } finally {
      sending.current = false;
      setPending(null);
    }
  };

  const renderQuestion = ({ question, files, model }: Message) => (
    <div className="sidechat-question">
      {question && <div>{question}</div>}
      {files.length > 0 && <small className="muted"><Icon name="clip" size={13} /> {files.map(file => file.name).join(' · ')}</small>}
      {model && <small className="muted">{t('sidechat.selectedModel', { model: models.find(entry => entry.id === model)?.displayName ?? model })}</small>}
    </div>
  );

  return (
    <aside className="sidechat" hidden={!open} aria-label={t('session.sidechat')}>
      <div className="panel-head">
        <Icon name="message" size={16} />
        <strong>{t('session.sidechat')}</strong>
        {parentRunning && <span className="sidechat-parent-state" title={t('sidechat.parentRunning')}>
          <Spinner label={t('sidechat.parentRunning')} />
        </span>}
        <button type="button" className="btn ghost small icon" onClick={onClose} aria-label={t('common.close')}>
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="sidechat-messages" ref={messages} role="log">
        {!exchanges.length && !pending && <p className="muted">{t('sidechat.intro')}</p>}
        {exchanges.map((exchange, index) => (
          <div className="sidechat-exchange" key={index}>
            {renderQuestion(exchange)}
            <div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(exchange.answer, null) }} />
          </div>
        ))}
        {pending && (
          <div>
            {renderQuestion(pending)}
            <span className="sidechat-waiting"><Spinner label={t('sidechat.waiting')} /></span>
          </div>
        )}
        <ErrorAlert error={error} />
      </div>
      <form className="sidechat-composer" onSubmit={event => void send(event)}
        onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
        onDrop={event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          void upload([...event.dataTransfer.files]);
        }}>
        <div className="composer-card sidechat-card">
          {files.length > 0 && <div className="sidechat-attachments" aria-label={t('sidechat.files')}>
            <small className="muted">{t('sidechat.files')}</small>
            {files.map(file => <span className="chip" key={file.path}>
              <Icon name="file" size={14} /><span title={file.name}>{file.name}</span>
              <button type="button" disabled={!!pending || uploading}
                onClick={() => setFiles(current => current.filter(entry => entry.path !== file.path))}
                aria-label={t('composer.removeAttachment', { name: file.name })}><Icon name="x" size={14} /></button>
            </span>)}
          </div>}
          <textarea className="sidechat-input" ref={input} rows={2} value={draft} maxLength={2400} readOnly={pending !== null}
            onChange={event => setDraft(event.target.value)}
            onPaste={event => {
              const selected = [...event.clipboardData.files];
              if (!selected.length || workspacePath === null || pending || uploading) return;
              event.preventDefault();
              void upload(selected);
            }}
            aria-label={t('sidechat.placeholder')} placeholder={t('sidechat.placeholder')} enterKeyHint="enter" />
          <div className="composer-bar sidechat-controls">
            <input ref={fileInput} type="file" multiple hidden onChange={event => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void upload(selected);
            }} />
            <button type="button" className="btn ghost small icon" disabled={workspacePath === null || !!pending || uploading}
              onClick={() => fileInput.current?.click()} aria-label={t('composer.attach')} title={t('sidechat.attachmentLimit')}>
              <Icon name="clip" size={16} />
            </button>
            <Popover className="sidechat-model" placement="top" label={t('sidechat.model')} disabled={!!pending}
              trigger={<>
                <span className="picker-model">{displayModel ?? t('sidechat.inheritModel')}</span>
                <Icon name="chevronDown" size={13} />
              </>}>
              {close => (
                <ul className="picker-models" role="listbox" aria-label={t('sidechat.model')}>
                  <li>
                    <button type="button" role="option" aria-selected={model === ''} onClick={() => { setModel(''); close(); }}>
                      <span className="picker-row">
                        <span className="picker-name">{t('sidechat.inheritModel')}</span>
                        {!model && <Icon name="check" size={15} />}
                      </span>
                    </button>
                  </li>
                  {models.map(entry => (
                    <li key={entry.id}>
                      <button type="button" role="option" aria-selected={model === entry.id} onClick={() => { setModel(entry.id); close(); }}>
                        <span className="picker-row">
                          <span className="picker-name">{entry.displayName}</span>
                          {model === entry.id && <Icon name="check" size={15} />}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
            <button type="submit" className="send-btn" aria-label={t('sidechat.send')} title={t('sidechat.send')}
              disabled={(!draft.trim() && !files.length) || !!pending || uploading}>
              <Icon name="arrowUp" size={17} />
            </button>
          </div>
          {uploading && <Spinner label={t('sidechat.uploading')} />}
        </div>
      </form>
    </aside>
  );
}
