import { fileUrl } from './api.js';

export interface MarkdownWorkspace {
  root: string | null;
  base: string | null;
  sessionId?: string;
  codexCitations?: boolean;
}

const PREVIEWABLE = /\.(?:pdf|txt|md|log|csv|tsv|json|toml|ya?ml|xml|ini|html?|css|[cm]?js|jsx?|tsx?|py|rs|go|java|c|h|cpp|sh|rb|php|sql|png|jpe?g|gif|webp|avif|bmp|ico|svg|mp[34]|m4[av]|mov|webm|og[agv]|mkv|wav|opus|aac|flac)$/i;
const DRIVE = /^[a-z]:\//i;
const LINE_SUFFIX = /:([1-9]\d{0,6})(?:-([1-9]\d{0,6})|:[1-9]\d{0,6})?$/;
const LINE_FILE = /(?:\.[a-z][a-z0-9_+-]{0,14}|(?:^|\/)(?:AGENTS|README|Makefile|Dockerfile|BUILD|WORKSPACE))$/i;

export function fileLineRange(fragment?: string): { start: number; end: number } | null {
  const match = /^#L([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?$/i.exec(fragment ?? '');
  if (!match) return null;
  const start = Number(match[1]);
  return { start, end: Math.max(start, Number(match[2] ?? start)) };
}

/** Resolve a printed path and source line, without converting ordinary URLs. */
export function workspaceCitation(ref: string, workspace: MarkdownWorkspace): string | null {
  if (!workspace.codexCitations) return null;
  const match = LINE_SUFFIX.exec(ref);
  if (!match || !LINE_FILE.test(ref.slice(0, match.index))) return null;
  return workspaceFileLink(ref, workspace);
}

/** Resolve a Markdown file reference in the signed-in workspace's path namespace. */
export function workspaceFileLink(ref: string, workspace: MarkdownWorkspace, image = false): string | null {
  if (!ref || /^[?#]/.test(ref) || /^\/\/|^\\\\/.test(ref) || /^\/api\/files\/(?:view|download|html-preview)(?:[?#]|$)/.test(ref)) return null;
  const hash = ref.indexOf('#');
  let fragment = hash < 0 ? '' : ref.slice(hash);
  let path = ref.split(/[?#]/, 1)[0]!;
  if (/^(?:file|sandbox):/i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname && !(url.protocol === 'file:' && url.hostname === 'localhost')) return null;
      if (!url.pathname.startsWith('/')) return null;
      path = url.pathname;
    } catch { return null; }
  }
  try {
    // Marked encodes spaces and Unicode but leaves literal percent signs alone.
    path = decodeURIComponent(path.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  } catch { return null; }
  if (/[\u0000-\u001f]/.test(path)) return null;
  const root = workspace.root?.replace(/\\/g, '/');
  const windows = !!root && DRIVE.test(root);
  if (windows) path = path.replace(/\\/g, '/').replace(/^\/(?=[a-z]:\/)/i, '');
  const line = workspace.codexCitations && !image && !fragment ? LINE_SUFFIX.exec(path) : null;
  if (line && LINE_FILE.test(path.slice(0, line.index))) {
    path = path.slice(0, line.index);
    fragment = '#L' + line[1] + (line[2] ? '-L' + line[2] : '');
  }
  if (/^[a-z][a-z0-9.+-]*:/i.test(path) && !(windows && DRIVE.test(path))) return null;

  let segments: string[];
  if (path.startsWith('/') || DRIVE.test(path)) {
    if (!root || path.startsWith('//')) return null;
    const prefix = root.replace(/\/+$/, '') + '/';
    const matches = windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
    if (!matches) return null;
    path = path.slice(prefix.length);
    segments = [];
  } else {
    if (workspace.base === null) return null;
    // Codex also prints project paths relative to the workspace root even
    // when this turn is executing inside a project or one of its subfolders.
    segments = workspace.codexCitations && fileLineRange(fragment) && path.startsWith('projects/') ? [] : workspace.base.split('/').filter(Boolean);
  }
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!segments.length) return null;
      segments.pop();
    } else if (part && part !== '.') segments.push(part);
  }
  const rel = segments.join('/');
  if (!rel || rel.includes('\\')) return null;
  return fileUrl(rel, !image && /\.html?$/i.test(rel) ? 'html-preview' : image || PREVIEWABLE.test(rel) ? 'view' : 'download', workspace.sessionId) + fragment;
}
