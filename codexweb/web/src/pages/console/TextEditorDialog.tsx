import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntry } from '../../../../shared/api.js';
import { get, put, qs } from '../../api';
import { ErrorAlert, Modal, Spinner } from '../../components/ui';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { previewKind } from '../../filePreview';

const TEXT_MAX = 1024 * 1024;
export function canEditText(entry:FileEntry):boolean {
  if(entry.type!=='file'||(entry.size??0)>TEXT_MAX)return false;
  return ['html','markdown','csv','json','text'].includes(previewKind(entry.name,entry.mime)) || entry.mime==='image/svg+xml';
}

interface TextDocument { text: string; revision: string; path: string }
export function TextEditorDialog({ entry, onClose, onReference, onSaved, onPreview }: {
  entry: FileEntry; onClose: () => void; onReference?: (entry: FileEntry) => void; onSaved: () => void; onPreview?: () => void;
}) {
  const { t } = useI18n();
  const [document, setDocument] = useState<TextDocument | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [wrap, setWrap] = useState(/\.(md|txt|log)$/i.test(entry.name));
  const [discard, setDiscard] = useState<'close' | 'reload' | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const loading = useRef(0);
  const dirty = document !== null && text !== document.text;
  const load = useCallback(async () => {
    const generation = ++loading.current;
    setError(null); setBusy(true);
    try {
      const value = await get<TextDocument>('/api/files/text'+qs({path:entry.path}));
      if (loading.current !== generation) return;
      setDocument(value); setText(value.text); setNotice(null);
    } catch (err) { if (loading.current === generation) setError(err); }
    finally { if (loading.current === generation) setBusy(false); }
  }, [entry.path]);
  useEffect(() => { void load(); return () => { loading.current++; }; }, [load]);

  const save = async () => {
    if (busy || !document || !dirty) return;
    setBusy(true); setError(null); setNotice(null);
    const savedText = text;
    try {
      const result = await put<{revision:string;path:string}>('/api/files/text',{path:entry.path,text:savedText,revision:document.revision});
      setDocument({text:savedText,revision:result.revision,path:result.path});
      setNotice(t('files.saved')); onSaved();
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  };
  const close = () => { if (busy) return; if (dirty) setDiscard('close'); else onClose(); };
  const reload = () => { if (dirty) setDiscard('reload'); else void load(); };
  const find = () => {
    const input=textarea.current;
    if (!input || !query) return;
    const from = input.selectionEnd;
    const pos = text.indexOf(query,from);
    const index = pos >= 0 ? pos : text.indexOf(query);
    if (index >= 0) { input.focus(); input.setSelectionRange(index,index+query.length); }
    else setNotice(t('files.findNone'));
  };
  const lines = text.split('\n').length;
  const lineNumbers = wrap ? '' : Array.from({length:Math.min(lines,30000)},(_,i)=>String(i+1)).join('\n');
  return <Modal title={entry.name} onClose={close} wide className="file-editor-dialog" closeOnBackdropClick={false}
    footer={<>
      {onPreview ? <button type="button" className="btn" disabled={dirty||busy||!document} onClick={onPreview}><Icon name="eye" size={15}/>{t(/\.html?$/i.test(entry.name)?'files.previewHtml':'files.preview')}</button> : null}
      {onReference ? <button type="button" className="btn" onClick={()=>onReference(entry)}>{t('files.reference')}</button> : null}
      <button type="button" className="btn" onClick={close}>{t('common.close')}</button>
      <button type="button" className="btn primary" disabled={!dirty || busy} onClick={()=>void save()}>
        <Icon name="check" size={15}/>{t('files.save')}
      </button>
    </>}>
    <div className="file-editor-path mono">{entry.path}</div>
    <div className="file-editor-tools">
      <label className="checkbox"><input type="checkbox" checked={wrap} onChange={e=>setWrap(e.target.checked)}/>{t('files.wrap')}</label>
      <input className="file-editor-search" aria-label={t('files.find')} placeholder={t('files.find')} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();find();}}}/>
      <button type="button" className="btn small" disabled={!query} onClick={find}>{t('files.findNext')}</button>
      <button type="button" className="btn ghost small" disabled={busy} onClick={reload}><Icon name="refresh" size={15}/>{t('common.refresh')}</button>
      <span className="spacer"/><span className="muted">{t('files.editorLines',{count:lines})}</span>
    </div>
    {discard ? <div className="alert warn file-editor-discard">
      <span>{t('files.unsaved')}</span>
      <button type="button" className="btn small" onClick={()=>setDiscard(null)}>{t('common.cancel')}</button>
      <button type="button" className="btn small danger" onClick={()=>{const action=discard;setDiscard(null);if(action==='close')onClose();else void load();}}>{t('files.discard')}</button>
    </div> : null}
    <ErrorAlert error={error}/>
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {document ? <div className="file-editor-surface">
      {!wrap ? <pre ref={gutter} className="file-editor-gutter" aria-hidden="true">{lineNumbers}</pre> : null}
      <textarea ref={textarea} className="file-editor-input" aria-label={t('files.edit')} value={text} wrap={wrap?'soft':'off'} spellCheck={false}
        readOnly={busy} onChange={e=>setText(e.target.value)} onScroll={e=>{if(gutter.current)gutter.current.scrollTop=e.currentTarget.scrollTop;}}
        onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();void save();}}}/>
    </div> : busy ? <Spinner/> : null}
    <div className="file-editor-status muted">{dirty?t('files.editorModified'):t('files.savedState')}</div>
  </Modal>;
}
