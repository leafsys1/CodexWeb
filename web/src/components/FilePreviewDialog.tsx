import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ApiFailure, fileUrl, get, qs } from '../api';
import {
  boundedFileBytes,
  filePreviewSource,
  parseDelimited,
  previewKind,
  type FilePreviewSource,
} from '../filePreview';
import { fileLineRange } from '../workspaceFileLink';
import { renderMarkdown } from '../markdown';
import { attachMermaidDiagrams } from '../mermaidDiagram';
import { useI18n } from '../i18n';
import { Icon } from '../icons';
import { CopyButton, ErrorAlert, Modal, Spinner } from './ui';
import { ReadableImage, ImageViewer, type ImageSource } from './ImageViewer';
import { HtmlPreviewDialog } from './HtmlPreviewDialog';

const PdfPreview = lazy(() => import('./PdfPreview'));
const OfficePreview = lazy(() => import('./OfficePreview'));
const PresentationPreview = lazy(() => import('./PresentationPreview'));
type Props = {
  source: FilePreviewSource;
  onClose: () => void;
  onEdit?: () => void;
  onReference?: () => void;
  onAttach?: () => void;
};
function MarkdownDocument({
  text,
  source,
  onFile,
}: {
  text: string;
  source: FilePreviewSource;
  onFile: (source: FilePreviewSource) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<ImageSource | null>(null);
  const html = useMemo(
    () =>
      renderMarkdown(text, {
        root: source.workspaceRoot ?? null,
        base: source.path.split('/').slice(0, -1).join('/'),
        sessionId: source.sessionId ?? '',
      }),
    [text, source.workspaceRoot, source.path, source.sessionId],
  );
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const headings = [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')];
    const used = new Map<string, number>();
    for (const h of headings) {
      const base = (h.textContent ?? '')
          .toLowerCase()
          .trim()
          .replace(/[^\p{L}\p{N}\s_-]/gu, '')
          .replace(/\s+/g, '-'),
        n = used.get(base) ?? 0;
      used.set(base, n + 1);
      h.id = n ? `${base}-${n}` : base;
    }
    if (source.fragment?.startsWith('#'))
      try {
        const id = decodeURIComponent(source.fragment.slice(1));
        const h = headings.find((x) => x.id === id);
        if (h) requestAnimationFrame(() => h.scrollIntoView({ block: 'start' }));
      } catch {}
    const open = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        event.defaultPrevented
      )
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target instanceof HTMLImageElement && !target.closest('.mermaid-figure')) {
        event.preventDefault();
        setImage({ url: target.currentSrc || target.src, name: target.alt || source.name });
        return;
      }
      const anchor = target.closest('a');
      if (!anchor) return;
      const raw = anchor.getAttribute('href') ?? '';
      if (raw.startsWith('#')) {
        try {
          const id = decodeURIComponent(raw.slice(1));
          const heading = headings.find((h) => h.id === id);
          if (heading) {
            event.preventDefault();
            heading.scrollIntoView({ block: 'start' });
          }
        } catch {}
        return;
      }
      const file = filePreviewSource(anchor.href, location.origin, source.workspaceRoot);
      if (file) {
        event.preventDefault();
        onFile(file);
      }
    };
    root.addEventListener('click', open);
    const remove = attachMermaidDiagrams(root, {
      title: t('diagram.title'),
      source: t('diagram.source'),
      zoomIn: t('diagram.zoomIn'),
      zoomOut: t('diagram.zoomOut'),
      download: t('diagram.download'),
      open: t('diagram.open'),
      fit: t('diagram.fit'),
      fitWidth: t('diagram.fitWidth'),
      close: t('common.close'),
      dragHint: t('diagram.dragHint'),
    });
    return () => {
      root.removeEventListener('click', open);
      remove();
    };
  }, [html, source.name, source.workspaceRoot, source.fragment, t, onFile]);
  return (
    <>
      <article className="markdown preview-markdown" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />
      {image ? <ImageViewer source={image} onClose={() => setImage(null)} /> : null}
    </>
  );
}
function DataTable({ text, delimiter }: { text: string; delimiter: string }) {
  const { t } = useI18n();
  const parsed = useMemo(() => parseDelimited(text, delimiter), [text, delimiter]);
  const [head, ...rows] = parsed.rows;
  if (!head) return <p className="muted">{t('files.empty')}</p>;
  return (
    <>
      {parsed.truncated ? <p className="muted">{t('preview.tableLimit')}</p> : null}
      <div className="file-preview-table-wrap">
        <table className="file-preview-table">
          <thead>
            <tr>
              <th>#</th>
              {head.map((cell, i) => (
                <th key={i}>{cell || String(i + 1)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <th scope="row">{i + 1}</th>
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
function RawText({text,fragment}:{text:string;fragment?:string}) {
  const ref = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  const range = fileLineRange(fragment);
  const start = range?.start;
  const first = start && start > 50_000 && start <= lines.length ? start - 201 : 0;
  useEffect(() => {
    if (start) ref.current?.querySelector(`[data-line="${start}"]`)?.scrollIntoView({ block: 'center' });
  }, [start, text]);
  return <div ref={ref} className="preview-code">{lines.slice(first, first + 50_000).map((line, index) => {
    const number = first + index + 1;
    const selected = range && number >= range.start && number <= range.end;
    return <div data-line={number} className={'preview-code-line' + (selected ? ' selected' : '')} key={number}>
      <span aria-hidden="true" className="preview-code-number">{number}</span>
      <span className="preview-code-text">{line || ' '}</span>
    </div>;
  })}</div>;
}

/** One consistent modal for any local link or workspace file; raw HTML remains in its sandbox. */
function UnavailableFile({source,onClose}:Props) {
  const {t}=useI18n();
  return <Modal title={t('files.linkUnavailable')} onClose={onClose}>
    <p role="alert">{t('files.exportHelp')}</p>
    <p className="mono" style={{overflowWrap:'anywhere'}}>{source.path}</p>
  </Modal>;
}
export function FilePreviewDialog(props: Props) {
  const { source } = props;
  if (source.unavailable) return <UnavailableFile {...props} />;
  return previewKind(source.name, source.mime) === 'html' && !fileLineRange(source.fragment) ? (
    <HtmlPreviewDialog {...props} />
  ) : (
    <DocumentPreview key={source.path + (source.fragment ?? '')} {...props} />
  );
}
function DocumentPreview({ source, onClose, onEdit, onReference, onAttach }: Props) {
  const { t } = useI18n();
  const kind = previewKind(source.name, source.mime);
  const textKind = ['markdown', 'csv', 'json', 'text', 'html'].includes(kind);
  const binary = kind === 'pdf' || kind === 'office' || kind === 'presentation';
  const [text, setText] = useState<string | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [revision, setRevision] = useState(0);
  const [raw, setRaw] = useState(() => Boolean(fileLineRange(source.fragment)));
  const [nested, setNested] = useState<FilePreviewSource | null>(null);
  const url = fileUrl(source.path, 'view', source.sessionId);
  const download = fileUrl(source.path, 'download', source.sessionId);
  useEffect(() => {
    if (!textKind && !binary) return;
    let active = true;
    const controller = new AbortController();
    setText(null);
    setBytes(null);
    setError(null);
    if (textKind)
      get<{ text: string }>('/api/files/text' + qs({ path: source.path }), controller.signal)
        .then((r) => {
          if (active) setText(r.text);
        })
        .catch((e) => {
          if (active) setError(e);
        });
    else
      boundedFileBytes(source, (kind === 'office' ? 20 : 40) * 1024 * 1024, controller.signal)
        .then((d) => {
          if (active) setBytes(d);
        })
        .catch((e) => {
          if (active) setError(e);
        });
    return () => {
      active = false;
      controller.abort();
    };
  }, [source.path, source.sessionId, kind, textKind, binary, revision]);
  const skillCopy = kind === 'markdown' && /(?:^|\/)output\/skills\//.test(source.path);
  const missingCopy = skillCopy && error instanceof ApiFailure && error.code === 'file_not_found';
  // Archive and media previews don't load text or bytes on open. Check the
  // scoped URL on demand before offering a download for a possibly stale link.
  const check = !textKind && !binary;
  const [checked,setChecked] = useState(false);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    setChecked(false);
    setError(null);
    fetch(url, { method:'HEAD', cache:'no-store', signal:controller.signal })
      .then(res => {
        if (controller.signal.aborted) return;
        if (res.ok) setChecked(true);
        else setError(new ApiFailure(res.status, res.status === 404 ? 'file_not_found' :
          res.status === 401 ? 'login_required' : res.status === 403 ? 'path_outside_workspace' : 'internal'));
      })
      .catch(e => { if (!controller.signal.aborted) setError(e); });
    return () => controller.abort();
  }, [check,url,revision]);
  const missing = error instanceof ApiFailure && (error.status === 404 || error.code === 'path_outside_workspace');
  const ready = check ? checked : textKind ? text !== null : bytes !== null;
  const formatted = useMemo(() => {
    if (kind !== 'json' || text === null || raw) return text;
    try {
      const pretty = JSON.stringify(JSON.parse(text), null, 2);
      return pretty.length <= 2 * 1024 * 1024 ? pretty : text;
    } catch {
      return text;
    }
  }, [text, kind, raw]);
  return (
    <>
      <Modal title={source.name} className="file-preview-dialog" onClose={onClose} closeOnBackdropClick={false}>
        <div className="file-preview-toolbar">
          {skillCopy ? <span className="muted">{t('files.skillCopy')}</span> : null}
          <span className="file-preview-path muted mono" title={source.path}>
            {source.path}
          </span>
          <span className="spacer" />
          {['markdown', 'csv', 'json'].includes(kind) ? (
            <button type="button" className="btn small" aria-pressed={raw} onClick={() => setRaw((x) => !x)}>
              {t(raw ? 'preview.rendered' : 'preview.source')}
            </button>
          ) : null}
          {textKind ? <CopyButton key={revision} text={text} preview /> : null}
          <button type="button" className="btn small" onClick={() => setRevision((n) => n + 1)}>
            <Icon name="refresh" size={14} />
            {t('common.refresh')}
          </button>
          {onEdit ? (
            <button type="button" className="btn small" onClick={onEdit}>
              <Icon name="edit" size={14} />
              {t('files.edit')}
            </button>
          ) : null}
          {onReference ? (
            <button type="button" className="btn small" onClick={onReference}>
              {t('files.reference')}
            </button>
          ) : null}
          {onAttach ? (
            <button type="button" className="btn small" onClick={onAttach}>
              {t('files.attach')}
            </button>
          ) : null}
          {ready || (error instanceof ApiFailure && (error.status === 413 || error.code === 'not_text_file')) ? (
          <a className="btn small" href={download} download>
            <Icon name="download" size={14} />
            {t('common.download')}
          </a>
          ) : null}
        </div>
        <div className="file-preview-content">
          {missing ? (
            <p role="alert" className="alert">{t(missingCopy ? 'files.skillCopyMissing' : 'files.missingHelp')}</p>
          ) : error ? (
            <ErrorAlert error={error} />
          ) : !ready ? (
            <Spinner label={t('common.loading')} />
          ) : text !== null && textKind ? (
            kind === 'markdown' && !raw ? (
              <MarkdownDocument text={text} source={source} onFile={setNested} />
            ) : kind === 'csv' && !raw ? (
              <DataTable text={text} delimiter={source.name.toLowerCase().endsWith('.tsv') ? '\t' : ','} />
            ) : (
              <RawText text={formatted ?? text} fragment={source.fragment} />
            )
          ) : kind === 'pdf' && bytes ? (
            <Suspense fallback={<Spinner />}>
              <PdfPreview key={revision} bytes={bytes} fragment={source.fragment} />
            </Suspense>
          ) : kind === 'presentation' && bytes ? (
            <Suspense fallback={<Spinner />}>
              <PresentationPreview key={revision} bytes={bytes} name={source.name} />
            </Suspense>
          ) : kind === 'office' && bytes ? (
            <Suspense fallback={<Spinner />}>
              <OfficePreview key={revision} bytes={bytes} name={source.name} />
            </Suspense>
          ) : kind === 'image' ? (
            <ReadableImage key={revision} source={{ url, name: source.name, download }} lazy={false} />
          ) : kind === 'video' ? (
            <video key={revision} className="preview-media" src={url} controls playsInline />
          ) : kind === 'audio' ? (
            <audio key={revision} src={url} controls style={{ width: '100%' }} />
          ) : (
            <p className="muted">{t('files.noPreview')}</p>
          )}
        </div>
      </Modal>
      {nested ? <FilePreviewDialog source={nested} onClose={() => setNested(null)} /> : null}
    </>
  );
}
