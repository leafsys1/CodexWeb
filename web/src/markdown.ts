import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { extractMath, renderLatexToMathML, type MathSegment } from './mathMarkdown.js';
import { messageFileLink, UNAVAILABLE_FILE, workspaceCitation, workspaceFileLink, type MarkdownWorkspace } from './workspaceFileLink.js';

marked.setOptions({ gfm: true, breaks: false });

let currentWorkspace: MarkdownWorkspace | null = null;

// Rewrite local file aliases before the sanitizer checks the URI scheme. Only
// the scoped file API URL goes through the normal href/src sanitization.
DOMPurify.addHook('uponSanitizeAttribute', (node, attr) => {
  const image = node.tagName === 'IMG' && attr.attrName === 'src';
  if (!currentWorkspace || !(image || (node.tagName === 'A' && attr.attrName === 'href'))) return;
  const url = image ? workspaceFileLink(attr.attrValue, currentWorkspace, true)
    : messageFileLink(attr.attrValue, currentWorkspace);
  if (url !== null) attr.attrValue = url;
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    if (node.getAttribute('href')?.startsWith(UNAVAILABLE_FILE)) node.removeAttribute('target');
    else node.setAttribute('target', '_blank');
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
    acceptNode: node => node.parentElement?.closest('a, code, pre, kbd, samp, math')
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

function hydrateMathTokens(fragment: DocumentFragment, tokenPrefix: string, segments: MathSegment[]) {
  if (!segments.length || !tokenPrefix) return;
  const re = new RegExp(`${tokenPrefix}(\\d+)Z`, 'g');
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('code, pre, kbd, samp')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const textNodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node.textContent ?? '').includes(tokenPrefix)) textNodes.push(node as Text);
  }
  const displayWrappers: HTMLElement[] = [];
  for (const node of textNodes) {
    const value = node.textContent ?? '';
    re.lastIndex = 0;
    let cursor = 0;
    let matched = false;
    const replacement = document.createDocumentFragment();
    for (const match of value.matchAll(re)) {
      const idx = Number(match[1]);
      const seg = segments[idx];
      if (!seg) continue;
      matched = true;
      if (match.index > cursor) replacement.append(value.slice(cursor, match.index));
      const rendered = renderLatexToMathML(seg.tex, seg.display);
      const wrapper = document.createElement(seg.display ? 'div' : 'span');
      wrapper.className = seg.display ? 'math-display' : 'math-inline';
      if (rendered) {
        const cleanMath = DOMPurify.sanitize(rendered, {
          USE_PROFILES: { html: true, mathMl: true },
          FORBID_TAGS: ['style', 'annotation', 'annotation-xml', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
          FORBID_ATTR: ['style'],
          RETURN_DOM_FRAGMENT: true,
        });
        wrapper.append(cleanMath);
      } else {
        wrapper.textContent = seg.display ? `$$${seg.tex}$$` : `$${seg.tex}$`;
      }
      if (seg.display) displayWrappers.push(wrapper);
      replacement.append(wrapper);
      cursor = match.index + match[0].length;
    }
    if (!matched) continue;
    if (cursor < value.length) replacement.append(value.slice(cursor));
    node.parentNode?.replaceChild(replacement, node);
  }
  // Unwrap `<p><div class="math-display">...</div></p>` when the paragraph holds only display math.
  for (const wrapper of displayWrappers) {
    const parent = wrapper.parentElement;
    if (parent?.tagName === 'P') {
      const meaningful = Array.from(parent.childNodes).filter(
        n => n.nodeType !== Node.TEXT_NODE || (n.textContent ?? '').trim() !== '',
      );
      if (meaningful.length === 1 && meaningful[0] === wrapper) {
        parent.replaceWith(wrapper);
      }
    }
  }
}

/**
 * Markdown from Codex → sanitized HTML, with local files served in the signed-in workspace.
 */
export function renderMarkdown(text: string, workspace: MarkdownWorkspace): string {
  currentWorkspace = workspace;
  try {
    const nonce = Math.random().toString(36).slice(2, 10).toUpperCase();
    const extracted = extractMath(text, nonce);
    const html = marked.parse(extracted.text, { async: false });
    const clean = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
      FORBID_ATTR: ['style'],
      RETURN_DOM_FRAGMENT: true,
    });
    if (extracted.segments.length) hydrateMathTokens(clean, extracted.tokenPrefix, extracted.segments);
    if (workspace.codexCitations && /:\d/.test(text)) linkifyCitations(clean, workspace);
    const container = document.createElement('div');
    container.append(clean);
    return container.innerHTML;
  } finally {
    currentWorkspace = null;
  }
}
