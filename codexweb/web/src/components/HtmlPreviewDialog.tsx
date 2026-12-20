import { useEffect, useRef, useState } from 'react';
import { fileUrl, get, qs } from '../api';
import { copyToClipboard } from '../clipboard';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { Modal, Spinner } from './ui';

export interface HtmlPreviewSource { path: string; name: string; sessionId?: string; fragment?: string }
export const isHtmlFile = (name:string) => /\.html?$/i.test(name);

/** Render generated documents in an opaque-origin, network-isolated frame. */
export function HtmlPreviewDialog({ source,onClose,onEdit,onAttach,onReference }: { source:HtmlPreviewSource;onClose:()=>void;onEdit?:()=>void;onAttach?:()=>void;onReference?:()=>void }) {
  const {t}=useI18n();const iframe=useRef<HTMLIFrameElement>(null);
  const [revision,setRevision]=useState(0);const [status,setStatus]=useState<'loading'|'ready'|'download'|'failed'>('loading');
  const [sourceText,setSourceText]=useState<string|null>(null);const [copied,setCopied]=useState(false);const copyTimer=useRef<number|null>(null);
  const url=fileUrl(source.path,'html-preview',source.sessionId)+(source.fragment??'');
  useEffect(()=>()=>{if(copyTimer.current!==null)window.clearTimeout(copyTimer.current);},[]);
  useEffect(()=>{
    const controller=new AbortController();setStatus('loading');setSourceText(null);setCopied(false);
    fetch(url,{method:'HEAD',credentials:'same-origin',cache:'no-store',signal:controller.signal})
      .then(r=>{if(!controller.signal.aborted)setStatus(r.ok&&r.headers.get('content-type')?.includes('text/html')? 'ready' : r.status===413 || r.status===400 ? 'download' : 'failed');})
      .catch(()=>{if(!controller.signal.aborted)setStatus('failed');});
    return()=>controller.abort();
  },[url,revision]);
  useEffect(()=>{
    if(status!=='ready')return;
    let active=true;
    get<{text:string}>('/api/files/text'+qs({path:source.path})).then(r=>{if(active)setSourceText(r.text);}).catch(()=>{});
    return()=>{active=false;};
  },[status,source.path,revision]);
  const copySource=()=>{if(sourceText===null||!sourceText.length)return;void copyToClipboard(sourceText).then(ok=>{if(!ok)return;setCopied(true);if(copyTimer.current!==null)window.clearTimeout(copyTimer.current);copyTimer.current=window.setTimeout(()=>{setCopied(false);copyTimer.current=null;},1800);});};
  const theme=()=>{const css=getComputedStyle(document.documentElement);iframe.current?.contentWindow?.postMessage({type:'cc-visual-theme',dark:css.colorScheme.includes('dark'),font:Math.max(12,Math.min(32,parseFloat(css.getPropertyValue('--reading-size'))||16))},'*');};
  useEffect(()=>{const observer=new MutationObserver(theme);observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-reading-size']});const media=matchMedia('(prefers-color-scheme: dark)');media.addEventListener('change',theme);return()=>{observer.disconnect();media.removeEventListener('change',theme);};},[]);
  return <Modal title={source.name} className="html-preview-dialog" onClose={onClose} closeOnBackdropClick={false}>
    <div className="html-preview-toolbar">
      <button type="button" className="btn small" onClick={()=>setRevision(n=>n+1)}><Icon name="refresh" size={15}/>{t('common.refresh')}</button>
      {sourceText!==null?<button type="button" className="btn small" disabled={!sourceText.length} title={t('preview.copySource')} onClick={copySource}><Icon name={copied?'check':'copy'} size={15}/>{t(copied?'common.copied':'common.copy')}</button>:null}
      {onEdit?<button type="button" className="btn small" onClick={onEdit}><Icon name="edit" size={15}/>{t('files.edit')}</button>:null}
      {onReference?<button type="button" className="btn small" onClick={onReference}>{t('files.reference')}</button>:null}
      {onAttach?<button type="button" className="btn small" onClick={onAttach}>{t('files.attach')}</button>:null}
      <span className="spacer"/>
      {status==='ready'?<a className="btn small" target="_blank" rel="noopener noreferrer" href={url}>{t('files.openHtmlTab')}</a>:null}
      {status==='ready'||status==='download'?<a className="btn small" href={fileUrl(source.path,'download',source.sessionId)} download><Icon name="download" size={15}/>{t('common.download')}</a>:null}
    </div>
    {status==='loading'?<div className="html-preview-status"><Spinner label={t('common.loading')}/></div>:status!=='ready'?<div className="html-preview-status" role="alert">{t(status==='download'?'files.htmlUnavailable':'files.missingHelp')}</div>:
      <iframe key={`${url}:${revision}`} ref={iframe} className="html-preview-frame" title={source.name} src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={theme}/>}
  </Modal>;
}
