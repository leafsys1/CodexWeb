import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { workspaceFileLink, type MarkdownWorkspace } from './workspaceFileLink.js';

marked.setOptions({ gfm: true, breaks: false });

let currentWorkspace: MarkdownWorkspace | null = null;

// Rewrite local file aliases before the sanitizer checks the URI scheme. Only
// the scoped file API URL goes through the normal href/src sanitization.
DOMPurify.addHook('uponSanitizeAttribute', (node, attr) => {
  const image = node.tagName === 'IMG' && attr.attrName === 'src';
  if (!currentWorkspace || !(image || (node.tagName === 'A' && attr.attrName === 'href'))) return;
  const url = workspaceFileLink(attr.attrValue, currentWorkspace, image);
  if (url !== null) attr.attrValue = url;
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? '';
    if (src.startsWith('/api/files/view?')) {
      node.setAttribute('loading', 'lazy');
    } else if (!src.startsWith('data:image/')) {
      // Remote images are blocked by the CSP; keep the alt text instead of a broken icon.
      node.replaceWith(document.createTextNode(node.getAttribute('alt') || src));
    }
  }
});

/**
 * Markdown from Codex → sanitized HTML, with local files served in the signed-in workspace.
 */
export function renderMarkdown(text: string, workspace: MarkdownWorkspace): string {
  currentWorkspace = workspace;
  try {
    const html = marked.parse(text, { async: false });
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
      FORBID_ATTR: ['style'],
    });
  } finally {
    currentWorkspace = null;
  }
}
