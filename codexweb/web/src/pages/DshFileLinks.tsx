import { useEffect, useState, type RefObject } from 'react';
import { FilePreviewDialog } from '../components/FilePreviewDialog';
import { filePreviewSource, type FilePreviewSource } from '../filePreview';
import { messageFileLink } from '../workspaceFileLink';
import { relativeWorkspacePath } from './agy/api';

// DSH renders Markdown files as buttons with a decoded path in the title.
// Keep native navigation (including line numbers and DSH-only workspaces)
// unless the link needs the console's exported copy or cannot be resolved.
export function DshFileLinks({frame, root, cwd, activeId}: {
  frame: RefObject<HTMLIFrameElement | null>;
  root: string | null;
  cwd?: string;
  activeId: string | null;
}) {
  const [file, setFile] = useState<FilePreviewSource | null>(null);
  useEffect(() => setFile(null), [activeId]);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let doc: Document | null = null;
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target as Element | null;
      const link = target?.closest?.<HTMLElement>('a[href],button[class*="_fileLink_"][title]');
      if (!link?.closest('[class*="_markdown_"],.markdown,[data-markdown]')) return;
      const native = link.tagName === 'BUTTON';
      const base = root && cwd ? relativeWorkspacePath(root, cwd) : null;
      if (native && base === null && !link.title.includes('/codex-home/skills/')) return;
      const raw = native ? link.title.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F')
        : link.getAttribute('href') ?? '';
      const href = messageFileLink(raw, {root, base, conversation:true});
      if (!href) return;
      const source = filePreviewSource(href, window.location.origin, root);
      if (!source) return;
      if (native && !source.unavailable && !source.path.startsWith([base, 'output/'].filter(Boolean).join('/'))) return;
      event.preventDefault();
      event.stopPropagation();
      setFile(source);
    };
    const bind = () => {
      doc?.removeEventListener('click',click,true);
      doc = element.contentDocument;
      doc?.addEventListener('click',click,true);
    };
    bind();
    element.addEventListener('load', bind);
    return () => {
      element.removeEventListener('load', bind);
      doc?.removeEventListener('click',click,true);
    };
  }, [frame, root, cwd]);
  return file ? <FilePreviewDialog source={file} onClose={() => setFile(null)} /> : null;
}
