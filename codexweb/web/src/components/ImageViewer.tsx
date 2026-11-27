import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { Modal } from './ui';

export interface ImageSource { url: string; name: string; download?: string }
interface Size { width: number; height: number }
const PREVIEW_LIMIT = 720;

/** Readable first segment of a long image, without shrinking it to thumbnail height. */
export function ReadableImage({ source, onSize, lazy = true }: { source: ImageSource; onSize?: (size: Size) => void; lazy?: boolean }) {
  const { t } = useI18n();
  const image = useRef<HTMLImageElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [cropped, setCropped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [viewer, setViewer] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = image.current;
    if (!el) return;
    const measure = () => setCropped(el.getBoundingClientRect().height > PREVIEW_LIMIT + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [source.url, failed]);
  return <div className="readable-image" style={size ? {'--image-width': `${size.width}px`} as CSSProperties : undefined}>
    <button type="button" className={'readable-image-open'+(cropped && !expanded ? ' cropped' : '')} onClick={()=>setViewer(true)} title={t('image.view')} aria-label={`${t('image.view')}: ${source.name}`}>
      {failed ? <span className="image-load-error">{t('image.failed')}</span> : <img ref={image} src={source.url} alt={source.name} loading={lazy?'lazy':'eager'} draggable={false} onError={()=>setFailed(true)} onLoad={e=>{
        const el=e.currentTarget; const dimensions={width:el.naturalWidth,height:el.naturalHeight};setSize(dimensions);onSize?.(dimensions);setCropped(el.getBoundingClientRect().height>PREVIEW_LIMIT+1);
      }}/>}
    </button>
    {cropped ? <div className="readable-image-actions">
      <button type="button" className="btn ghost small" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{t(expanded?'image.collapse':'image.expand')}<Icon name={expanded?'chevronUp':'chevronDown'} size={15}/></button>
      <button type="button" className="btn small" onClick={()=>setViewer(true)}>{t('image.view')}</button>
    </div> : null}
    {viewer ? <ImageViewer source={source} initialSize={size} onClose={()=>setViewer(false)}/> : null}
  </div>;
}

export function ImageViewer({ source, initialSize, onClose }: { source: ImageSource; initialSize?: Size | null; onClose: () => void }) {
  const { t } = useI18n();
  const [size, setSize] = useState<Size | null>(initialSize ?? null);
  const [failed, setFailed] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<Size>({width: Math.max(1,window.innerWidth-64),height:Math.max(1,window.innerHeight-170)});
  const [mode, setMode] = useState<'auto'|'width'|'whole'|'manual'>('auto');
  const [manual, setManual] = useState(1);
  const drag = useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
  const [dragging,setDragging] = useState(false);
  useEffect(()=>{
    const el=viewport.current;if(!el)return;
    const measure=()=>setAvailable({width:Math.max(1,el.clientWidth-24),height:Math.max(1,el.clientHeight-24)});
    const observer=new ResizeObserver(measure);observer.observe(el);measure();el.focus({preventScroll:true});return()=>observer.disconnect();
  },[]);
  const fitX=size?available.width/size.width:1;
  const fitY=size?available.height/size.height:1;
  const auto=size&&size.height>size.width*1.35?Math.min(fitX,Math.max(1,760/size.width)):Math.min(1,fitX,fitY);
  const scale=mode==='manual'?manual:mode==='whole'?Math.min(fitX,fitY):mode==='width'?fitX:auto;
  const zoom=(factor:number)=>{setManual(Math.max(.02,Math.min(12,scale*factor)));setMode('manual');};
  const reset=(next:'width'|'whole'|'manual')=>{if(next==='manual')setManual(1);setMode(next);if(viewport.current)viewport.current.scrollTo(0,0);};
  const width=size?Math.max(1,size.width*scale):undefined;
  const height=size?Math.max(1,size.height*scale):undefined;
  return <Modal title={source.name || t('image.view')} onClose={onClose} className="image-viewer-dialog" closeOnBackdropClick={false}>
    <div className="image-viewer-toolbar">
      <button type="button" className="btn small" disabled={!size} aria-pressed={mode==='width'} onClick={()=>reset('width')}>{t('image.fitWidth')}</button>
      <button type="button" className="btn small" disabled={!size} aria-pressed={mode==='whole'} onClick={()=>reset('whole')}>{t('image.fitWhole')}</button>
      <button type="button" className="btn small" disabled={!size} aria-pressed={mode==='manual'&&manual===1} onClick={()=>reset('manual')}>{t('image.actualSize')}</button>
      <div className="image-zoom-controls"><button type="button" className="btn small" disabled={!size} aria-label={t('diagram.zoomOut')} onClick={()=>zoom(1/1.25)}>−</button><span role="status" className="mono">{Math.round(scale*100)}%</span><button type="button" disabled={!size} className="btn small" aria-label={t('diagram.zoomIn')} onClick={()=>zoom(1.25)}>+</button></div>
      <span className="spacer"/>{size ? <span className="muted mono image-dimensions">{size.width} × {size.height}</span>:null}
      <a className="btn small" href={source.download||source.url} download={source.name}><Icon name="download" size={15}/>{t('common.download')}</a>
    </div>
    <div ref={viewport} className={'image-viewer-canvas'+(dragging?' dragging':'')} tabIndex={0} aria-label={t('image.dragHint')}
      onKeyDown={e=>{if(e.key==='+'||e.key==='='){e.preventDefault();zoom(1.25);}else if(e.key==='-'){e.preventDefault();zoom(1/1.25);}else if(e.key==='0'){e.preventDefault();reset('whole');}else if(e.key==='1'){e.preventDefault();reset('manual');}}}
      onPointerDown={e=>{if(e.button!==0||e.pointerType!=='mouse')return;const el=e.currentTarget;if(el.scrollHeight<=el.clientHeight&&el.scrollWidth<=el.clientWidth)return;drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,left:el.scrollLeft,top:el.scrollTop};el.setPointerCapture(e.pointerId);setDragging(true);}}
      onPointerMove={e=>{const value=drag.current;if(!value||e.pointerId!==value.id)return;e.currentTarget.scrollLeft=value.left-(e.clientX-value.x);e.currentTarget.scrollTop=value.top-(e.clientY-value.y);}}
      onPointerUp={()=>{drag.current=null;setDragging(false);}} onPointerCancel={()=>{drag.current=null;setDragging(false);}} onLostPointerCapture={()=>{drag.current=null;setDragging(false);}}>
      {failed?<div className="image-load-error">{t('image.failed')}</div>:<div className="image-viewer-stage" style={width?{width:`max(100%, ${width+24}px)`,minHeight:height?height+24:undefined}:undefined}>
        <img src={source.url} alt={source.name} draggable={false} style={width?{width,height}:undefined} onLoad={e=>setSize({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight})} onError={()=>setFailed(true)}/>
      </div>}
    </div>
  </Modal>;
}
