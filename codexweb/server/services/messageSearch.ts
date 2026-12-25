import type { DatabaseSync } from 'node:sqlite';
import type { MessageSearchResult } from '../../shared/api.js';

export const BACKFILL_SETTING_KEY = 'search_index_v1_cursor';

export type SearchableMessageKind = 'userMessage' | 'agentMessage';

export interface SearchMessagesOpts {
  q: string;
  archived: boolean;
  before?: number;
  limit?: number;
  apiKeyId?: string;
  cwd?: string;
}

export interface SearchSessionsOpts {
  q: string;
  archived: boolean;
  limit?: number;
  apiKeyId?: string;
  cwd?: string;
}

export interface ExtractedMessageRow {
  entryId: number;
  sessionId: string;
  kind: SearchableMessageKind;
  createdAt: number;
  body: string;
}

export function isSearchableMessageKind(kind: string): kind is SearchableMessageKind {
  return kind === 'userMessage' || kind === 'agentMessage';
}

/** Extract visible plain-text body from a transcript entry's parsed `data` payload. */
export function extractMessageBody(kind: string, data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const item = (data as { item?: unknown }).item;
  if (!item || typeof item !== 'object') return '';
  if (kind === 'agentMessage') {
    const text = (item as { text?: unknown }).text;
    return typeof text === 'string' ? text : '';
  }
  if (kind === 'userMessage') {
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) return '';
    const parts: string[] = [];
    for (const part of content) {
      if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
        const text = (part as { text?: unknown }).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

export function extractMessageBodyFromJson(kind: string, rawJson: string): string {
  if (!isSearchableMessageKind(kind)) return '';
  try {
    return extractMessageBody(kind, JSON.parse(rawJson));
  } catch {
    return '';
  }
}

/**
 * Build a literal FTS5 trigram phrase query when the input has >= 3 Unicode codepoints.
 * Returns null for 1-2 character queries because trigram tokens require at least 3 codepoints.
 */
export function ftsTrigramQuery(q: string): string | null {
  let codepoints = 0;
  for (const _ of q) {
    codepoints++;
    if (codepoints >= 3) break;
  }
  if (codepoints < 3) return null;
  return `"${q.replace(/"/g, '""')}"`;
}

function makeSnippet(body: string, q: string): string {
  const hit = body.toLowerCase().indexOf(q.toLowerCase());
  const pos = hit >= 0 ? hit : 0;
  const start = Math.max(0, pos - 60);
  const len = q.length + 160;
  const prefix = start > 0 ? '…' : '';
  const suffix = body.length > start + len ? '…' : '';
  return prefix + body.slice(start, start + len) + suffix;
}

/** Search visible message text via transcript_messages (+ FTS5 trigram for >= 3 codepoints). */
export function querySearchMessages(raw: DatabaseSync, opts: SearchMessagesOpts): MessageSearchResult {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 50));
  const before = opts.before ?? Number.MAX_SAFE_INTEGER;
  const fts = ftsTrigramQuery(opts.q);

  const whereParts = [
    'm.entry_id < ?',
    's.side_chat_parent_id IS NULL',
    `s.archived_at IS ${opts.archived ? 'NOT NULL' : 'NULL'}`,
  ];
  const params: Array<string | number> = [];

  if (fts !== null) {
    params.push(fts);
  }
  params.push(before);
  if (opts.apiKeyId) {
    whereParts.push('s.api_key_id = ?');
    params.push(opts.apiKeyId);
  }
  if (opts.cwd) {
    whereParts.push("(s.cwd = ? OR instr(s.cwd, ? || '/') = 1)");
    params.push(opts.cwd, opts.cwd);
  }
  params.push(opts.q, limit + 1);

  const sql =
    fts !== null
      ? `SELECT m.entry_id AS id, m.session_id, s.title, m.kind, m.created_at, m.body
         FROM transcript_messages_fts f
         JOIN transcript_messages m ON m.entry_id = f.rowid
         JOIN sessions s ON s.id = m.session_id
         WHERE transcript_messages_fts MATCH ?
           AND ${whereParts.join(' AND ')}
           AND instr(lower(m.body), lower(?)) > 0
         ORDER BY m.entry_id DESC
         LIMIT ?`
      : `SELECT m.entry_id AS id, m.session_id, s.title, m.kind, m.created_at, m.body
         FROM transcript_messages m
         JOIN sessions s ON s.id = m.session_id
         WHERE ${whereParts.join(' AND ')}
           AND instr(lower(m.body), lower(?)) > 0
         ORDER BY m.entry_id DESC
         LIMIT ?`;

  const rows = raw.prepare(sql).all(...params) as Array<{
    id: number;
    session_id: string;
    title: string;
    kind: string;
    created_at: number;
    body: string;
  }>;

  return {
    matches: rows.slice(0, limit).map((r) => ({
      entryId: r.id,
      sessionId: r.session_id,
      sessionTitle: r.title,
      role: r.kind === 'userMessage' ? 'user' : 'assistant',
      snippet: makeSnippet(r.body, opts.q),
      createdAt: r.created_at,
    })),
    nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
  };
}

/** Find matching session IDs by title OR indexed message body, ordered by updated_at DESC. */
export function querySearchSessionIds(raw: DatabaseSync, opts: SearchSessionsOpts): string[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 500));
  const clauses = [
    opts.archived ? 's.archived_at IS NOT NULL' : 's.archived_at IS NULL',
    's.side_chat_parent_id IS NULL',
  ];
  const params: Array<string | number> = [];

  if (opts.apiKeyId) {
    clauses.push('s.api_key_id = ?');
    params.push(opts.apiKeyId);
  }
  if (opts.cwd) {
    clauses.push("(s.cwd = ? OR instr(s.cwd, ? || '/') = 1)");
    params.push(opts.cwd, opts.cwd);
  }

  const like = `%${opts.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const fts = ftsTrigramQuery(opts.q);

  let sql: string;
  if (fts !== null) {
    sql = `
      WITH body_sessions AS (
        SELECT DISTINCT m.session_id
        FROM transcript_messages_fts f
        JOIN transcript_messages m ON m.entry_id = f.rowid
        WHERE transcript_messages_fts MATCH ?
          AND instr(lower(m.body), lower(?)) > 0
      )
      SELECT s.id
      FROM sessions s
      WHERE ${clauses.join(' AND ')}
        AND (s.title LIKE ? ESCAPE '\\' OR s.id IN (SELECT session_id FROM body_sessions))
      ORDER BY s.updated_at DESC
      LIMIT ?
    `;
    const rows = raw.prepare(sql).all(fts, opts.q, ...params, like, limit) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  } else {
    sql = `
      SELECT s.id
      FROM sessions s
      WHERE ${clauses.join(' AND ')}
        AND (
          s.title LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM transcript_messages m
            WHERE m.session_id = s.id AND instr(lower(m.body), lower(?)) > 0
          )
        )
      ORDER BY s.updated_at DESC
      LIMIT ?
    `;
    const rows = raw.prepare(sql).all(...params, like, opts.q, limit) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }
}

/**
 * Scan one descending ID chunk of legacy `transcript` rows and extract searchable message bodies.
 * Uses indexed primary-key range scan `id <= highId AND id > lowId` so each chunk stays bounded.
 */
export function scanTranscriptChunk(
  raw: DatabaseSync,
  highId: number,
  chunkSize: number,
): { rows: ExtractedMessageRow[]; nextCursor: number } {
  const lowId = Math.max(0, highId - chunkSize);
  const rawRows = raw
    .prepare(
      `SELECT id, session_id, kind, data, created_at
       FROM transcript
       WHERE id <= ? AND id > ? AND kind IN ('userMessage', 'agentMessage')
       ORDER BY id DESC`,
    )
    .all(highId, lowId) as Array<{
    id: number;
    session_id: string;
    kind: SearchableMessageKind;
    data: string;
    created_at: number;
  }>;

  const rows: ExtractedMessageRow[] = [];
  for (const r of rawRows) {
    rows.push({
      entryId: r.id,
      sessionId: r.session_id,
      kind: r.kind,
      createdAt: r.created_at,
      body: extractMessageBodyFromJson(r.kind, r.data),
    });
  }
  return { rows, nextCursor: lowId };
}
