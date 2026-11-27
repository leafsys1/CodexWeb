import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, version, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { Spinner } from './ui';
GlobalWorkerOptions.workerSrc = workerUrl;
export default function PdfPreview({ bytes, fragment }: { bytes: Uint8Array; fragment?: string }) {
  const { t } = useI18n();
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(Math.max(1, Number(/(?:#|&)page=(\d+)/.exec(fragment ?? '')?.[1]) || 1));
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const obs = new ResizeObserver(() => setWidth(Math.max(180, el.clientWidth - 30)));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    const base = `/assets/pdfjs-${version}/`;
    const task = getDocument({
      data: bytes.slice(),
      cMapUrl: base + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: base + 'standard_fonts/',
      disableFontFace: true,
      useSystemFonts: true,
      useWasm: false,
      enableXfa: false,
    });
    task.promise
      .then((d) => {
        if (active) {
          setDoc(d);
          setPage((p) => Math.min(p, d.numPages));
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
      void task.destroy().catch(() => {});
    };
  }, [bytes]);
  useEffect(() => {
    if (!doc || !canvas.current) return;
    let active = true;
    let task: ReturnType<Awaited<ReturnType<typeof doc.getPage>>['render']> | undefined;
    setBusy(true);
    setError(false);
    void doc
      .getPage(page)
      .then((p) => {
        if (!active || !canvas.current) return;
        const natural = p.getViewport({ scale: 1 });
        const scale = Math.min((width / natural.width) * zoom, 4096 / Math.max(natural.width, natural.height));
        const viewport = p.getViewport({ scale });
        const el = canvas.current;
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        task = p.render({ canvas: el, viewport });
        return task.promise;
      })
      .then(() => {
        if (active) setBusy(false);
      })
      .catch(() => {
        if (active) {
          setError(true);
          setBusy(false);
        }
      });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [doc, page, width, zoom]);
  return (
    <div className="pdf-preview">
      <div className="pdf-preview-controls">
        <button type="button" className="btn small" disabled={!doc || page <= 1} onClick={() => setPage((p) => p - 1)}>
          ‹ {t('preview.previous')}
        </button>
        <span>{t('preview.page', { page, total: doc?.numPages ?? 0 })}</span>
        <button
          type="button"
          className="btn small"
          disabled={!doc || page >= doc.numPages}
          onClick={() => setPage((p) => p + 1)}
        >
          {t('preview.next')}
          <Icon name="chevronRight" size={14} />
        </button>
        <span className="spacer" />
        <button type="button" className="btn small" onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}>
          −
        </button>
        <button type="button" className="btn small" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button type="button" className="btn small" onClick={() => setZoom((z) => Math.min(4, z * 1.25))}>
          +
        </button>
      </div>
      <div ref={area} className="pdf-preview-area">
        {error ? <p className="muted">{t('preview.failed')}</p> : !doc ? <Spinner /> : null}
        <canvas
          ref={canvas}
          className="pdf-preview-canvas"
          hidden={!doc || error}
          aria-label={t('preview.page', { page, total: doc?.numPages ?? 0 })}
        />
        {busy && doc ? <span className="muted">{t('common.loading')}</span> : null}
      </div>
    </div>
  );
}
