import { useEffect, useRef, useState } from 'react';
import { fileUrl, get, qs } from '../api';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { CopyButton, Modal, Spinner } from './ui';

export interface HtmlPreviewSource { path: string; name: string; sessionId?: string; fragment?: string }
export const isHtmlFile = (name:string) => /\.html?$/i.test(name);

/** Render generated documents in an opaque-origin, network-isolated frame. */
export function HtmlPreviewDialog({ source,onClose,onEdit,onAttach,onReference }: { source:HtmlPreviewSource;onClose:()=>void;onEdit?:()=>void;onAttach?:()=>void;onReference?:()=>void }) {
  const {t}=useI18n();const iframe=useRef<HTMLIFrameElement>(null);
  const [revision,setRevision]=useState(0);const [status,setStatus]=useState<'loading'|'ready'|'failed'>('loading');
  const [sourceText, setSourceText] = useState<string | null>(null);
  const url=fileUrl(source.path,'html-preview',source.sessionId)+(source.fragment??'');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setStatus('loading');
    setSourceText(null);
    async function loadPreview() {
      try {
        const response = await fetch(url, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal });
        if (signal.aborted) return;
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
          setStatus('failed');
          return;
        }
        setStatus('ready');
      } catch {
        if (!signal.aborted) setStatus('failed');
        return;
      }
      // The sandbox document includes injected markup. Copy the file itself.
      const path = qs({ path: source.path, session: source.sessionId });
      const file = await get<{ text: string }>('/api/files/text' + path, signal).catch(() => null);
      if (!signal.aborted) setSourceText(file?.text ?? null);
    }
    void loadPreview();
    return () => controller.abort();
  }, [url, revision, source.path, source.sessionId]);
  const theme=()=>{const css=getComputedStyle(document.documentElement);iframe.current?.contentWindow?.postMessage({type:'cc-visual-theme',dark:css.colorScheme.includes('dark'),font:Math.max(12,Math.min(32,parseFloat(css.getPropertyValue('--reading-size'))||16))},'*');};
  useEffect(()=>{const observer=new MutationObserver(theme);observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-reading-size']});const media=matchMedia('(prefers-color-scheme: dark)');media.addEventListener('change',theme);return()=>{observer.disconnect();media.removeEventListener('change',theme);};},[]);
  return <Modal title={source.name} className="html-preview-dialog" onClose={onClose} closeOnBackdropClick={false}>
    <div className="html-preview-toolbar">
      <CopyButton key={revision} text={sourceText} preview />
      <button type="button" className="btn small" onClick={()=>setRevision(n=>n+1)}><Icon name="refresh" size={15}/>{t('common.refresh')}</button>
      {onEdit?<button type="button" className="btn small" onClick={onEdit}><Icon name="edit" size={15}/>{t('files.edit')}</button>:null}
      {onReference?<button type="button" className="btn small" onClick={onReference}>{t('files.reference')}</button>:null}
      {onAttach?<button type="button" className="btn small" onClick={onAttach}>{t('files.attach')}</button>:null}
      <span className="spacer"/>
      {status==='ready'?<a className="btn small" target="_blank" rel="noopener noreferrer" href={url}>{t('files.openHtmlTab')}</a>:null}
      <a className="btn small" href={fileUrl(source.path,'download',source.sessionId)} download><Icon name="download" size={15}/>{t('common.download')}</a>
    </div>
    {status==='loading'?<div className="html-preview-status"><Spinner label={t('common.loading')}/></div>:status==='failed'?<div className="html-preview-status" role="alert">{t('files.htmlUnavailable')}</div>:
      <iframe key={`${url}:${revision}`} ref={iframe} className="html-preview-frame" title={source.name} src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={theme}/>}
  </Modal>;
}
