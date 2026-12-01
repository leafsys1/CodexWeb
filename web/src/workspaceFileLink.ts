import { fileUrl } from './api.js';

export interface MarkdownWorkspace {
  root: string | null;
  base: string | null;
  sessionId?: string;
}

const PREVIEWABLE = /\.(?:pdf|txt|md|log|csv|tsv|json|toml|ya?ml|xml|ini|html?|css|[cm]?js|jsx?|tsx?|py|rs|go|java|c|h|cpp|sh|rb|php|sql|png|jpe?g|gif|webp|avif|bmp|ico|svg|mp[34]|m4[av]|mov|webm|og[agv]|mkv|wav|opus|aac|flac)$/i;
const DRIVE = /^[a-z]:\//i;

/** Resolve a Markdown file reference in the signed-in workspace's path namespace. */
export function workspaceFileLink(ref: string, workspace: MarkdownWorkspace, image = false): string | null {
  if (!ref || /^[?#]/.test(ref) || /^\/\/|^\\\\/.test(ref) || /^\/api\/files\/(?:view|download|html-preview)(?:[?#]|$)/.test(ref)) return null;
  const hash = ref.indexOf('#');
  const fragment = hash < 0 ? '' : ref.slice(hash);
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
    segments = workspace.base.split('/').filter(Boolean);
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
