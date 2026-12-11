import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { workspaceCitation, workspaceFileLink, type MarkdownWorkspace } from './workspaceFileLink.js';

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

function citationLink(href: string) {
  const link = document.createElement('a');
  link.setAttribute('href', href);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function linkifyCitations(fragment: DocumentFragment, workspace: MarkdownWorkspace) {
  for (const code of fragment.querySelectorAll('code')) {
    if (code.closest('a, pre')) continue;
    const href = workspaceCitation(code.textContent ?? '', workspace);
    if (!href) continue;
    const link = citationLink(href);
    code.before(link);
    link.append(code);
  }

  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('a, code, pre, kbd, samp')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const candidates: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (/:\d/.test(node.textContent ?? '')) candidates.push(node);
  }
  const reference = /(^|[\s([{“‘（【《，。；：])([^\s<>\[\]{}()（）“”‘’【】《》，。；：]+?:[1-9]\d{0,6}(?:-[1-9]\d{0,6}|:[1-9]\d{0,6})?)(?=$|[\s)\]}”’）】》，。；：,.?!])/gu;
  for (const node of candidates) {
    const text = node.textContent ?? '';
    const output = document.createDocumentFragment();
    let cursor = 0;
    for (const match of text.matchAll(reference)) {
      const href = workspaceCitation(match[2]!, workspace);
      if (!href) continue;
      const start = match.index + match[1]!.length;
      output.append(text.slice(cursor, start));
      const link = citationLink(href);
      link.textContent = match[2]!;
      output.append(link);
      cursor = start + match[2]!.length;
    }
    if (!cursor) continue;
    output.append(text.slice(cursor));
    node.parentNode?.replaceChild(output, node);
  }
}

/**
 * Markdown from Codex → sanitized HTML, with local files served in the signed-in workspace.
 */
export function renderMarkdown(text: string, workspace: MarkdownWorkspace): string {
  currentWorkspace = workspace;
  try {
    const html = marked.parse(text, { async: false });
    const clean = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
      FORBID_ATTR: ['style'],
      RETURN_DOM_FRAGMENT: true,
    });
    if (/:\d/.test(text)) linkifyCitations(clean, workspace);
    const container = document.createElement('div');
    container.append(clean);
    return container.innerHTML;
  } finally {
    currentWorkspace = null;
  }
}
