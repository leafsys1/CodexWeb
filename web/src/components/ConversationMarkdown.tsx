import { useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../clipboard';
import { ImageViewer, type ImageSource } from './ImageViewer';
import { FilePreviewDialog } from './FilePreviewDialog';
import { filePreviewSource, type FilePreviewSource } from '../filePreview';
import { useI18n } from '../i18n';
import { renderMarkdown } from '../markdown';
import type { MarkdownWorkspace } from '../workspaceFileLink';
import { attachMermaidDiagrams } from '../mermaidDiagram';
import { splitInlineVisualizations, type VisualizationReference } from '../../../shared/inlineVisualization.js';
import { attachInlineVisualizations } from '../inlineVisualizations';

export function ConversationMarkdown({ text, workspace, visualItemId, visualReady = false }: {
  text: string; workspace: MarkdownWorkspace; visualItemId?: string; visualReady?: boolean;
}) {
  const { t } = useI18n();
  const { root: workspaceRoot, base, sessionId, codexCitations } = workspace;
  const { html, refs, nonce } = useMemo(() => {
    const refs: VisualizationReference[] = [];
    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join('-');
    const markdown = visualItemId ? splitInlineVisualizations(text).map(part => {
      if (!part.reference) return part.text;
      const index = refs.push(part.reference)-1;
      return '\n\n<div data-cc-visual-ref="' + nonce + ':' + index + '"></div>\n\n';
    }).join('') : text;
    return { html: renderMarkdown(markdown, { root: workspaceRoot, base, sessionId, codexCitations, conversation: true }), refs, nonce };
  }, [text, workspaceRoot, base, sessionId, codexCitations, visualItemId]);
  const ref = useRef<HTMLDivElement>(null);
  const [viewImage,setViewImage] = useState<ImageSource|null>(null);
  const [viewFile,setViewFile] = useState<FilePreviewSource|null>(null);
  // A copy button on every code block (added after render: the HTML itself stays sanitized text).
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    for (const pre of root.querySelectorAll('pre')) {
      const codeEl = pre.querySelector('code');
      const rawCode = codeEl?.textContent ?? pre.textContent ?? '';
      if (!pre.querySelector('.code-copy')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'code-copy';
        btn.textContent = t('common.copy');
        btn.addEventListener('click', () => {
          void copyToClipboard(rawCode).then((ok) => {
            if (!ok) return;
            btn.textContent = t('common.copied');
            btn.classList.add('copied');
            setTimeout(() => {
              btn.textContent = t('common.copy');
              btn.classList.remove('copied');
            }, 1400);
          });
        });
        pre.appendChild(btn);
      }
      // Show subtle language badge when fenced language is present
      const langMatch = codeEl?.className.match(/\blanguage-([\w#+.-]+)\b/);
      if (langMatch && !pre.querySelector('.code-lang')) {
        const badge = document.createElement('span');
        badge.className = 'code-lang';
        badge.textContent = langMatch[1]!;
        pre.appendChild(badge);
      }
      // Auto-collapse long code blocks (> 16 lines) so long technical answers stay effortless to read
      const lineCount = rawCode.replace(/\n$/, '').split('\n').length;
      if (lineCount > 16 && !pre.classList.contains('code-collapsible')) {
        pre.classList.add('code-collapsible', 'code-collapsed');
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'code-fold-toggle';
        toggle.textContent = t('reading.codeExpand', { lines: lineCount });
        toggle.addEventListener('click', () => {
          const collapsed = pre.classList.toggle('code-collapsed');
          toggle.textContent = collapsed ? t('reading.codeExpand', { lines: lineCount }) : t('reading.codeCollapse');
        });
        pre.appendChild(toggle);
      }
    }
    const openImage = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target;
      if (!(target instanceof HTMLImageElement) || target.closest('.mermaid-figure')) return;
      event.preventDefault(); event.stopPropagation();
      setViewImage({url:target.currentSrc||target.src,name:target.alt||t('image.view')});
    };
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {img.tabIndex=0;img.setAttribute('role','button');img.setAttribute('aria-label',t('image.view')+': '+img.alt);img.classList.add('markdown-image-open');}
    const openFile=(event:MouseEvent)=>{
      if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.defaultPrevented)return;
      const anchor=event.target instanceof Element?event.target.closest('a'):null;
      if(!anchor)return;const file=filePreviewSource(anchor.getAttribute('href') ?? '',location.origin,workspaceRoot);if(!file)return;
      event.preventDefault();setViewFile(file);
    };
    root.addEventListener('click',openImage);root.addEventListener('keydown',openImage);root.addEventListener('click',openFile);
    const removeMermaid = attachMermaidDiagrams(root, { title: t('diagram.title'), source: t('diagram.source'), zoomIn: t('diagram.zoomIn'), zoomOut: t('diagram.zoomOut'), download: t('diagram.download'), open: t('diagram.open'), fit: t('diagram.fit'), fitWidth: t('diagram.fitWidth'), close: t('common.close'), dragHint: t('diagram.dragHint') });
    const removeVisual = visualItemId && sessionId ? attachInlineVisualizations(root,nonce,refs,sessionId,visualItemId,visualReady,
      {loading:t('visualization.loading'),unavailable:t('visualization.unavailable'),retry:t('common.retry'),title:t('visualization.title'),sizing:t('visualization.sizing'),open:t('common.open')}) : () => {};
    return () => { root.removeEventListener('click',openImage);root.removeEventListener('keydown',openImage);root.removeEventListener('click',openFile);removeMermaid(); removeVisual(); };
  }, [html, t, nonce, refs, workspaceRoot, sessionId, visualItemId, visualReady]);
  return <><div className="markdown" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />{viewImage ? <ImageViewer source={viewImage} onClose={()=>setViewImage(null)}/> : null}{viewFile ? <FilePreviewDialog source={viewFile} onClose={()=>setViewFile(null)}/> : null}</>;
}
