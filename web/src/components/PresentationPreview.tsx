import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import type { PresentationReply, PresentationRequest } from './presentationWorker';
import OfficePreview from './OfficePreview';
import { Spinner } from './ui';

type DeckInfo = Extract<PresentationReply, { type: 'ready' }>;

export default function PresentationPreview({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const { t } = useI18n();
  const worker = useRef<Worker | null>(null);
  const [deck, setDeck] = useState<DeckInfo | null>(null);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [openFailed, setOpenFailed] = useState(false);
  const [slideFailed, setSlideFailed] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let instance: Worker;
    try {
      instance = new Worker(new URL('./presentationWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      setOpenFailed(true);
      return;
    }
    worker.current = instance;
    const timeout = window.setTimeout(() => {
      instance.terminate();
      setOpenFailed(true);
    }, 20000);
    instance.onerror = () => { clearTimeout(timeout); instance.terminate(); setOpenFailed(true); };
    instance.onmessage = (event: MessageEvent<PresentationReply>) => {
      if (event.data.type === 'ready') {
        clearTimeout(timeout);
        setDeck(event.data);
      }
      if (event.data.type === 'error' && event.data.index === undefined) {
        clearTimeout(timeout);
        instance.terminate();
        setOpenFailed(true);
      }
    };
    const data = bytes.slice();
    const request: PresentationRequest = { type: 'open', bytes: data };
    instance.postMessage(request, [data.buffer]);
    return () => {
      clearTimeout(timeout);
      instance.terminate();
      worker.current = null;
    };
  }, [bytes]);

  useEffect(() => {
    if (!deck || !worker.current) return;
    const instance = worker.current;
    let imageUrl: string | undefined;
    setImage(null);
    setSlideFailed(false);
    stage.current?.scrollTo(0, 0);
    const timeout = window.setTimeout(() => setSlideFailed(true), 20000);
    const onMessage = (event: MessageEvent<PresentationReply>) => {
      const message = event.data;
      if (message.type === 'ready' || message.index !== index) return;
      clearTimeout(timeout);
      if (message.type === 'error') {
        setSlideFailed(true);
        return;
      }
      // Load the SVG as an image. It cannot execute active slide content in the app document.
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      imageUrl = URL.createObjectURL(new Blob([message.svg], { type: 'image/svg+xml' }));
      setImage(imageUrl);
    };
    instance.addEventListener('message', onMessage);
    const request: PresentationRequest = { type: 'render', index };
    instance.postMessage(request);
    return () => {
      clearTimeout(timeout);
      instance.removeEventListener('message', onMessage);
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [deck, index]);

  if (openFailed) {
    if (/\.pptx$/i.test(name)) return <OfficePreview bytes={bytes} name={name} />;
    return <p role="status" className="muted">{t('preview.failed')}</p>;
  }
  if (!deck) return <Spinner label={t('common.loading')} />;

  const previous = () => setIndex(current => Math.max(0, current - 1));
  const next = () => setIndex(current => Math.min(deck.slides - 1, current + 1));
  return <section className="presentation-preview" aria-label={name} onKeyDown={event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || zoom !== 100) return;
    if (event.target instanceof HTMLSelectElement) return;
    if (event.key === 'ArrowLeft') previous();
    else if (event.key === 'ArrowRight') next();
    else return;
    event.preventDefault();
  }}>
    <div className="presentation-controls">
      <div className="presentation-pages">
        <button type="button" className="btn small presentation-prev" aria-label={t('preview.previous')} disabled={index === 0} onClick={previous}>
          <Icon name="chevronRight" size={16} /><span>{t('preview.previous')}</span>
        </button>
        <label className="presentation-page-number">
          <span className="sr-only">{t('preview.selectSlide')}</span>
          <select value={index} onChange={event => setIndex(Number(event.target.value))}>
            {Array.from({ length: deck.slides }, (_, i) => <option key={i} value={i}>{i + 1} / {deck.slides}</option>)}
          </select>
        </label>
        <button type="button" className="btn small" aria-label={t('preview.next')} disabled={index === deck.slides - 1} onClick={next}>
          <span>{t('preview.next')}</span><Icon name="chevronRight" size={16} />
        </button>
      </div>
      <div className="presentation-zoom">
        <button type="button" className="btn small" aria-label={t('preview.zoomOut')} disabled={zoom === 100} onClick={() => setZoom(value => Math.max(100, value - 25))}>−</button>
        <button type="button" className="btn small" title={t('preview.fitSlide')} aria-label={t('preview.fitSlide')} onClick={() => setZoom(100)}>{zoom}%</button>
        <button type="button" className="btn small" aria-label={t('preview.zoomIn')} disabled={zoom === 300} onClick={() => setZoom(value => Math.min(300, value + 25))}>+</button>
      </div>
    </div>
    <div ref={stage} className="presentation-stage" tabIndex={0} aria-label={t('preview.slide', { number: index + 1 })}>
      {slideFailed ? <p role="status" className="muted">{t('preview.failed')}</p> : image ?
        <img src={image} alt={t('preview.slide', { number: index + 1 })} draggable={false}
          style={{ width: `${zoom}%`, aspectRatio: `${deck.width} / ${deck.height}` }} onError={() => setSlideFailed(true)} /> :
        <Spinner label={t('common.loading')} />}
    </div>
  </section>;
}
