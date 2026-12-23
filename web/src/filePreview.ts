import { UNAVAILABLE_FILE } from './workspaceFileLink';
import { ApiFailure, fileUrl } from './api';
export interface FilePreviewSource {
  unavailable?: boolean;
  path: string;
  name: string;
  sessionId?: string;
  workspaceRoot?: string | null;
  fragment?: string;
  mime?: string | null;
  size?: number | null;
}
export type PreviewKind =
  | 'html'
  | 'markdown'
  | 'csv'
  | 'json'
  | 'text'
  | 'pdf'
  | 'image'
  | 'video'
  | 'audio'
  | 'office'
  | 'presentation'
  | 'unknown';
export function previewKind(name: string, mime?: string | null): PreviewKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (/\.html?$/i.test(name)) return 'html';
  if (/\.(md|markdown|mdx)$/i.test(name)) return 'markdown';
  if (/\.(csv|tsv)$/i.test(name)) return 'csv';
  if (/\.(json|jsonl|geojson)$/i.test(name)) return 'json';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.pptx?$/i.test(name)) return 'presentation';
  if (/\.(docx|xlsx)$/i.test(name)) return 'office';
  if (mime?.startsWith('image/') || /^(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/.test(ext)) return 'image';
  if (mime?.startsWith('video/') || /^(mp4|m4v|webm|mov|ogv|mkv)$/.test(ext)) return 'video';
  if (mime?.startsWith('audio/') || /^(mp3|wav|ogg|oga|opus|m4a|aac|flac)$/.test(ext)) return 'audio';
  if (
    mime?.startsWith('text/') ||
    mime === 'application/json' ||
    !name.includes('.') ||
    name.startsWith('.') ||
    /^(txt|log|yaml|yml|toml|ini|xml|cfg|conf|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rs|go|java|c|h|cpp|hpp|cu|cuh|sh|bash|zsh|rb|php|sql|r|lua|swift|kt|kts|scala|s|asm|cmake|make|diff|patch|ipynb|tex|rst|properties|env|gradle|vue|svelte)$/.test(
      ext,
    )
  )
    return 'text';
  return 'unknown';
}
export function filePreviewSource(href: string, origin: string, root?: string | null): FilePreviewSource | null {
  if (href.startsWith(UNAVAILABLE_FILE)) {
    let path = href.slice(UNAVAILABLE_FILE.length);
    try { path = decodeURIComponent(path); } catch { /* Display malformed paths as written. */ }
    return { unavailable: true, path, name: path.split('/').pop() || path };
  }
  try {
    const url = new URL(href, origin);
    if (
      url.origin !== origin ||
      !['/api/files/view', '/api/files/download', '/api/files/html-preview'].includes(url.pathname)
    )
      return null;
    const path = url.searchParams.get('path');
    if (!path) return null;
    return {
      path,
      name: path.split('/').pop() || path,
      sessionId: url.searchParams.get('session') ?? undefined,
      workspaceRoot: root,
      fragment: url.hash,
    };
  } catch {
    return null;
  }
}
export function parseDelimited(
  text: string,
  delimiter = ',',
  maxRows = 1000,
  maxColumns = 100,
): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false,
    truncated = false;
  const push = () => {
    if (row.length < maxColumns) row.push(cell);
    else truncated = true;
    cell = '';
  };
  const end = () => {
    push();
    if (rows.length < maxRows) rows.push(row);
    else truncated = true;
    row = [];
  };
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) push();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      end();
      if (rows.length >= maxRows && i < t.length - 1) {
        truncated = true;
        break;
      }
    } else cell += c;
  }
  if (cell || row.length || (!rows.length && t.length)) end();
  return { rows, truncated };
}
export async function boundedFileBytes(
  source: FilePreviewSource,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const res = await fetch(fileUrl(source.path, 'download', source.sessionId), {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (!res.ok)
    throw new ApiFailure(
      res.status,
      res.status === 404 ? 'file_not_found' : res.status === 401 ? 'login_required' : 'bad_request',
    );
  const size = Number(res.headers.get('content-length'));
  if (size > limit) {
    await res.body?.cancel();
    throw new ApiFailure(413, 'file_too_large');
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.length > limit) throw new ApiFailure(413, 'file_too_large');
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.length;
      if (total > limit) {
        await reader.cancel();
        throw new ApiFailure(413, 'file_too_large');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
