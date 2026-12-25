import path from 'node:path';
import type { PromptHistoryPage, ContextWindowUsage, ConversationOutlinePage, MediaRef, MessageSearchResult, SessionAttentionLabel, SessionInfo, SessionSettings, TranscriptEntry, TranscriptPage } from '../../shared/api.js';
import type { AskForApproval, SandboxMode } from '../../shared/codex.js';
import type { Db } from '../db/db.js';
import { randomId } from '../lib/crypto.js';
import {
  extractMessageBody,
  isSearchableMessageKind,
  querySearchMessages,
  querySearchSessionIds,
} from './messageSearch.js';

export interface SessionRow {
  id: string;
  thread_id: string | null;
  /** SQL NULL before measurement/backfill; JSON null after invalidation. */
  context_usage: string | null;
  title: string;
  title_auto: number;
  attention_emoji: string | null;
  attention_text: string | null;
  cwd: string;
  model: string | null;
  effort: string | null;
  sandbox: string | null;
  approval_policy: string | null;
  network: number | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  created_by_device: string | null;
  imported: number;
  synced_turns: number;
  forked_from: string | null;
  side_chat_parent_id: string | null;
  side_chat_history_through: string | null;
  api_key_id: string | null;
  api_key_label: string | null;
  /** JSON: the SessionSettings fields without their own column. */
  extra_settings: string | null;
}

type ExtraSettings = Pick<SessionSettings, 'summary' | 'serviceTier' | 'mode' | 'approvalsReviewer' | 'webSearch' | 'writableRoots' | 'memory' | 'extendedContext'>;

function extrasOf(s: Partial<SessionSettings>): string | null {
  const e: Partial<ExtraSettings> = {};
  for (const k of ['summary', 'serviceTier', 'mode', 'approvalsReviewer', 'webSearch', 'writableRoots', 'memory', 'extendedContext'] as const) {
    if (s[k] !== undefined && s[k] !== null) (e as Record<string, unknown>)[k] = s[k];
  }
  return Object.keys(e).length ? JSON.stringify(e) : null;
}

function parseExtras(raw: string | null): Partial<ExtraSettings> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Partial<ExtraSettings>;
  } catch {
    return {};
  }
}

interface TranscriptRow {
  id: number;
  request_id: string | null;
  turn_id: string | null;
  kind: string;
  data: string;
  created_at: number;
}

export interface ItemData {
  item: unknown;
  media: MediaRef[];
  partial?: boolean;
}

export const MAX_TITLE_LENGTH = 200;
const SELECT = 'SELECT s.*, k.label AS api_key_label FROM sessions s LEFT JOIN api_keys k ON k.id = s.api_key_id';

/** Console sessions (one per Codex thread) and their stored transcript. */
export class SessionStore {
  constructor(
    private readonly db: Db,
    private readonly workspaceRoot: string,
  ) {}

  create(opts: {
    title: string;
    titleAuto: boolean;
    cwd: string;
    deviceId: string | null;
    apiKeyId?: string | null;
    threadId?: string | null;
    model?: string | null;
    effort?: string | null;
    imported?: boolean;
    forkedFrom?: string | null;
    sideChatParentId?: string;
    sideChatHistoryThrough?: string | null;
    sideChatRequestId?: string;
    settings?: Partial<SessionSettings>;
    now?: number;
  }): SessionRow {
    const id = randomId('ses');
    const now = opts.now ?? Date.now();
    const st = opts.settings ?? {};
    this.db.run(
      `INSERT INTO sessions (id, thread_id, title, title_auto, cwd, model, effort, sandbox, approval_policy, network,
         created_at, updated_at, created_by_device, api_key_id, imported, forked_from, extra_settings,
         side_chat_parent_id, side_chat_history_through, side_chat_request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      opts.threadId ?? null,
      opts.title.slice(0, MAX_TITLE_LENGTH),
      opts.titleAuto,
      opts.cwd,
      opts.model ?? st.model ?? null,
      opts.effort ?? st.effort ?? null,
      st.sandbox ?? null,
      st.approvalPolicy ?? null,
      st.networkAccess === undefined || st.networkAccess === null ? null : st.networkAccess,
      now,
      now,
      opts.deviceId,
      opts.apiKeyId ?? null,
      opts.imported ?? false,
      opts.forkedFrom ?? null,
      extrasOf(st),
      opts.sideChatParentId ?? null,
      opts.sideChatHistoryThrough ?? null,
      opts.sideChatRequestId ?? null,
    );
    return this.get(id)!;
  }

  get(id: string): SessionRow | undefined {
    return this.db.get<SessionRow>(`${SELECT} WHERE s.id = ?`, id);
  }

  getByThread(threadId: string): SessionRow | undefined {
    return this.db.get<SessionRow>(`${SELECT} WHERE s.thread_id = ?`, threadId);
  }

  sideChats(parentId: string, keyId: string): SessionRow[] {
    return this.db.all<SessionRow>(
      `${SELECT} WHERE s.side_chat_parent_id = ? AND s.api_key_id = ? ORDER BY s.created_at DESC, s.rowid DESC`, parentId, keyId);
  }

  sideChat(parentId: string, keyId: string, requestId?: string): SessionRow | undefined {
    return this.db.get<SessionRow>(
      `${SELECT} WHERE s.side_chat_parent_id = ? AND s.api_key_id = ?
       ${requestId ? 'AND s.side_chat_request_id = ?' : ''} ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1`,
      parentId, keyId, ...(requestId ? [requestId] : []));
  }

  getByIds(ids: string[]): SessionRow[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db.all<SessionRow>(`${SELECT} WHERE s.id IN (${placeholders})`, ...ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r): r is SessionRow => r !== undefined);
  }

  list(opts: { archived: boolean; q?: string; limit?: number; apiKeyId?: string; cwd?: string }): SessionRow[] {
    if (opts.q) {
      const ids = querySearchSessionIds(this.db.raw, {
        q: opts.q,
        archived: opts.archived,
        limit: opts.limit,
        apiKeyId: opts.apiKeyId,
        cwd: opts.cwd,
      });
      return this.getByIds(ids);
    }
    const limit = Math.min(opts.limit ?? 200, 500);
    const clauses = [opts.archived ? 's.archived_at IS NOT NULL' : 's.archived_at IS NULL', 's.side_chat_parent_id IS NULL'];
    const params: Array<string | number> = [];
    if (opts.apiKeyId) {
      clauses.push('s.api_key_id = ?');
      params.push(opts.apiKeyId);
    }
    if (opts.cwd) {
      clauses.push("(s.cwd = ? OR instr(s.cwd, ? || '/') = 1)");
      params.push(opts.cwd, opts.cwd);
    }
    return this.db.all<SessionRow>(`${SELECT} WHERE ${clauses.join(' AND ')} ORDER BY s.updated_at DESC LIMIT ?`, ...params, limit);
  }

  allThreadIds(): string[] {
    return this.db.all<{ thread_id: string }>('SELECT thread_id FROM sessions WHERE thread_id IS NOT NULL').map((r) => r.thread_id);
  }

  /** Search visible message text and return bounded snippets, never whole transcripts. */
  searchMessages(opts: { q: string; archived: boolean; before?: number; limit?: number; apiKeyId?: string; cwd?: string }): MessageSearchResult {
    return querySearchMessages(this.db.raw, opts);
  }

  setThread(id: string, threadId: string): void {
    this.db.run('UPDATE sessions SET thread_id = ?, context_usage = NULL WHERE id = ? AND thread_id IS NOT ?', threadId, id, threadId);
  }

  setContextUsage(id: string, threadId: string, usage: ContextWindowUsage | null, backfill = false): boolean {
    const encoded = JSON.stringify(usage);
    const written = this.db.run(
      `UPDATE sessions SET context_usage = ? WHERE id = ? AND thread_id = ? AND context_usage IS NOT ?
       ${backfill ? 'AND context_usage IS NULL' : ''}`, encoded, id, threadId, encoded);
    return written.changes > 0;
  }

  rename(id: string, title: string, auto: boolean): void {
    this.db.run('UPDATE sessions SET title = ?, title_auto = ? WHERE id = ?', title.slice(0, MAX_TITLE_LENGTH), auto, id);
  }

  setAttentionLabel(id: string, label: SessionAttentionLabel | null): void {
    this.db.run('UPDATE sessions SET attention_emoji = ?, attention_text = ? WHERE id = ?',
      label?.emoji ?? null, label?.text || null, id);
  }

  setArchived(id: string, archived: boolean, now = Date.now()): void {
    this.db.run('UPDATE sessions SET archived_at = ? WHERE id = ?', archived ? now : null, id);
  }

  setSettings(id: string, s: SessionSettings): void {
    this.db.run(
      'UPDATE sessions SET model = ?, effort = ?, sandbox = ?, approval_policy = ?, network = ?, extra_settings = ? WHERE id = ?',
      s.model,
      s.effort,
      s.sandbox,
      s.approvalPolicy,
      s.networkAccess === null ? null : s.networkAccess,
      extrasOf(s),
      id,
    );
  }

  /** Move the session to another folder (Codex's `/cd`). */
  setCwd(id: string, cwd: string): void {
    this.db.run('UPDATE sessions SET cwd = ? WHERE id = ?', cwd, id);
  }

  settingsOf(row: SessionRow): SessionSettings {
    const e = parseExtras(row.extra_settings);
    return {
      extendedContext: typeof e.extendedContext === 'boolean' ? e.extendedContext : null,
      model: row.model,
      effort: row.effort,
      summary: e.summary ?? null,
      serviceTier: e.serviceTier ?? null,
      mode: e.mode ?? null,
      sandbox: row.sandbox as SandboxMode | null,
      approvalPolicy: row.approval_policy as AskForApproval | null,
      approvalsReviewer: e.approvalsReviewer ?? null,
      networkAccess: row.network === null ? null : row.network === 1,
      webSearch: e.webSearch ?? null,
      writableRoots: Array.isArray(e.writableRoots) ? e.writableRoots : null,
      memory: typeof e.memory === 'boolean' ? e.memory : null,
    };
  }

  touch(id: string, now = Date.now()): void {
    this.db.run('UPDATE sessions SET updated_at = ? WHERE id = ?', now, id);
  }

  delete(id: string): boolean {
    return this.db.run('DELETE FROM sessions WHERE id = ?', id).changes === 1;
  }

  private syncTranscriptMessage(entryId: number, sessionId: string, kind: string, createdAt: number, data: unknown): void {
    if (isSearchableMessageKind(kind)) {
      const body = extractMessageBody(kind, data);
      this.db.run(
        `INSERT INTO transcript_messages (entry_id, session_id, kind, created_at, body)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(entry_id) DO UPDATE SET kind = excluded.kind, body = excluded.body`,
        entryId,
        sessionId,
        kind,
        createdAt,
        body,
      );
    } else {
      this.db.run('DELETE FROM transcript_messages WHERE entry_id = ?', entryId);
    }
  }

  addTranscript(
    sessionId: string,
    entry: { requestId: string | null; turnId: string | null; itemId: string | null; kind: string; data: unknown },
    now = Date.now(),
  ): number {
    const json = JSON.stringify(entry.data);
    return this.db.tx(() => {
      if (entry.itemId) {
        const existing = this.db.get<{ id: number; created_at: number }>(
          'SELECT id, created_at FROM transcript WHERE session_id = ? AND turn_id IS ? AND item_id = ?',
          sessionId,
          entry.turnId,
          entry.itemId,
        );
        if (existing) {
          this.db.run('UPDATE transcript SET data = ?, kind = ? WHERE id = ?', json, entry.kind, existing.id);
          this.syncTranscriptMessage(existing.id, sessionId, entry.kind, existing.created_at, entry.data);
          return existing.id;
        }
      }
      const id = this.db.run(
        'INSERT INTO transcript (session_id, request_id, turn_id, item_id, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        sessionId,
        entry.requestId,
        entry.turnId,
        entry.itemId,
        entry.kind,
        json,
        now,
      ).lastInsertRowid;
      if (isSearchableMessageKind(entry.kind)) {
        this.syncTranscriptMessage(id, sessionId, entry.kind, now, entry.data);
      }
      return id;
    });
  }

  updateTranscriptData(id: number, data: unknown): void {
    const json = JSON.stringify(data);
    this.db.tx(() => {
      this.db.run('UPDATE transcript SET data = ? WHERE id = ?', json, id);
      const row = this.db.get<{ session_id: string; kind: string; created_at: number }>(
        'SELECT session_id, kind, created_at FROM transcript WHERE id = ?',
        id,
      );
      if (row && isSearchableMessageKind(row.kind)) {
        this.syncTranscriptMessage(id, row.session_id, row.kind, row.created_at, data);
      }
    });
  }

  hasTurn(sessionId: string, turnId: string): boolean {
    return Boolean(this.db.get("SELECT 1 AS x FROM transcript WHERE session_id = ? AND turn_id = ? AND kind = 'turnEnd'", sessionId, turnId));
  }

  /** Last native lifecycle activity of each subagent recorded in this session. */
  subagentActivities(sessionId: string): Array<{ threadId: string; kind: string; at: number }> {
    return this.db.all<{ threadId: string; kind: string; at: number }>(
      `SELECT threadId, kind, at FROM (
        SELECT json_extract(data, '$.item.agentThreadId') AS threadId,
               json_extract(data, '$.item.kind') AS kind, created_at AS at,
               row_number() OVER (PARTITION BY json_extract(data, '$.item.agentThreadId') ORDER BY id DESC) AS n
        FROM transcript WHERE session_id = ? AND kind = 'subAgentActivity'
      ) WHERE n = 1 AND threadId IS NOT NULL AND kind IS NOT NULL`,
      sessionId,
    );
  }

  /** Codex turn ids in this session's transcript, oldest first. */
  turnIds(sessionId: string): string[] {
    return this.db
      .all<{ turn_id: string }>(
        "SELECT turn_id FROM transcript WHERE session_id = ? AND kind = 'turnEnd' AND turn_id IS NOT NULL ORDER BY id",
        sessionId,
      )
      .map((r) => r.turn_id);
  }

  /** Drop the transcript from the given turn onwards (after Codex rewound the thread). */
  deleteFromTurn(sessionId: string, turnId: string): number {
    const first = this.db.get<{ id: number }>('SELECT MIN(id) AS id FROM transcript WHERE session_id = ? AND turn_id = ?', sessionId, turnId);
    if (!first?.id) return 0;
    return this.db.run('DELETE FROM transcript WHERE session_id = ? AND id >= ?', sessionId, first.id).changes;
  }

  // The old "media" rows were inferred from workspace modification times, without a Codex item.
  // Omit them from every transcript reader while keeping the stored rows and files intact.
  /** Transcript entries in order; `beforeId` pages backwards from the newest. */
  promptHistory(sessionId: string, before: number, limit: number) {
    const rows = this.db.all<{ id: number; requestId: string | null; text: string; source: 'prompt' | 'steer' }>(
      `WITH turns AS (
        SELECT MIN(CASE WHEN kind = 'userMessage' THEN id END) AS userId,
          MAX(CASE WHEN kind = 'turnEnd' THEN id END) AS endId
        FROM transcript WHERE session_id = ? AND kind IN ('userMessage', 'turnEnd')
        GROUP BY COALESCE('t:' || turn_id, 'r:' || request_id, 'e:' || id)
      ), inputs AS (
        SELECT COALESCE(t.userId, t.endId) AS id,
          COALESCE(e.request_id, u.request_id) AS requestId,
          COALESCE(json_extract(e.data, '$.prompt'),
            (SELECT group_concat(json_extract(c.value, '$.text'), char(10) ORDER BY c.key)
             FROM json_each(u.data, '$.item.content') c WHERE json_extract(c.value, '$.type') = 'text')) AS text,
          'prompt' AS source
        FROM turns t LEFT JOIN transcript e ON e.id = t.endId LEFT JOIN transcript u ON u.id = t.userId
        LEFT JOIN requests r ON r.id = COALESCE(e.request_id, u.request_id)
        WHERE COALESCE(t.userId, t.endId) < ?
          AND COALESCE(json_extract(e.data, '$.kind'), r.kind, 'prompt') = 'prompt'
        UNION ALL
        SELECT id, request_id, json_extract(data, '$.text'), 'steer'
        FROM transcript WHERE session_id = ? AND kind = 'steer' AND id < ?
      )
      SELECT id, requestId, text, source FROM inputs
      WHERE typeof(text) = 'text' AND trim(text, char(9, 10, 13, 32)) <> ''
      ORDER BY id DESC LIMIT ?`, sessionId, before, sessionId, before, limit + 1,
    );
    const entries = rows.slice(0, limit).map(row => ({
      ...row,
      // Older imports and in-progress native echoes may carry the transport's attachment suffix.
      text: row.source === 'prompt' && row.requestId === null
        ? row.text.replace(/\n\n\[Attached files in the workspace: [^\n]*\]$/, '')
        : row.text,
    }));
    return { entries, nextBefore: rows.length > limit ? rows[limit - 1]!.id : null };
  }

  history(sessionId: string, opts: { beforeId?: number; limit?: number } = {}): { entries: TranscriptEntry[]; hasMore: boolean } {
    const limit = Math.min(opts.limit ?? 400, 2000);
    const rows = this.db.all<TranscriptRow>(
      `SELECT id, request_id, turn_id, kind, data, created_at FROM transcript
       WHERE session_id = ? AND kind <> 'media' AND id < ? ORDER BY id DESC LIMIT ?`,
      sessionId,
      opts.beforeId ?? Number.MAX_SAFE_INTEGER,
      limit + 1,
    );
    const hasMore = rows.length > limit;
    const entries = rows
      .slice(0, limit)
      .reverse()
      .map((r) => ({ id: r.id, requestId: r.request_id, turnId: r.turn_id, kind: r.kind, data: JSON.parse(r.data), createdAt: r.created_at }));
    return { entries, hasMore };
  }

  /** Only project message excerpts; command outputs and complete message bodies never leave SQLite. */
  outline(sessionId: string, after = 0, limit = 200): ConversationOutlinePage {
    limit = Math.max(1, Math.min(limit, 500));
    const rows = this.db.all<ConversationOutlinePage['items'][number]>(
      `WITH blocks AS (
        SELECT COALESCE('t:' || turn_id, 'r:' || request_id, 'e:' || id) AS key,
          MIN(id) AS firstId, MAX(id) AS lastId,
          MIN(CASE WHEN kind = 'userMessage' THEN id END) AS userId,
          MIN(CASE WHEN kind = 'agentMessage' THEN id END) AS agentId,
          MAX(CASE WHEN kind = 'agentMessage' THEN id END) AS responseId,
          MAX(CASE WHEN kind = 'turnEnd' THEN id END) AS endId,
          MIN(created_at) AS createdAt
        FROM transcript WHERE session_id = ? AND kind IN ('userMessage', 'agentMessage', 'turnEnd')
        GROUP BY key HAVING MIN(id) > ? ORDER BY firstId LIMIT ?
      ) SELECT b.key, b.firstId, b.lastId, b.createdAt, (b.endId IS NOT NULL) AS ended,
        COALESCE(b.userId, b.agentId, b.endId) AS entryId,
        substr(COALESCE((SELECT group_concat(substr(json_extract(c.value, '$.text'), 1, 160), ' ')
          FROM json_each(u.data, '$.item.content') c WHERE json_extract(c.value, '$.type') = 'text'),
          json_extract(e.data, '$.prompt'), ''), 1, 160) AS prompt,
        substr(COALESCE(json_extract(a.data, '$.item.text'), ''), 1, 300) AS response,
        json_extract(e.data, '$.kind') AS kind
      FROM blocks b LEFT JOIN transcript u ON u.id = b.userId
        LEFT JOIN transcript a ON a.id = b.responseId LEFT JOIN transcript e ON e.id = b.endId
      ORDER BY b.firstId`, sessionId, after, limit + 1,
    );
    return { items: rows.slice(0, limit).map(row => ({ ...row, ended: Boolean(row.ended) })), nextCursor: rows.length > limit ? rows[limit - 1]!.firstId : null };
  }

  /** Read a small window around a result regardless of how far back it is. */
  historyAround(sessionId: string, entryId: number, limit = 300): TranscriptPage | null {
    if (!this.db.get("SELECT id FROM transcript WHERE session_id = ? AND kind <> 'media' AND id = ?", sessionId, entryId)) return null;
    limit = Math.max(1, Math.min(limit, 2000));
    const older = this.db.all<TranscriptRow>(
      "SELECT * FROM transcript WHERE session_id = ? AND kind <> 'media' AND id < ? ORDER BY id DESC LIMIT ?",
      sessionId, entryId, Math.floor((limit - 1) / 2),
    ).reverse();
    const newer = this.db.all<TranscriptRow>(
      "SELECT * FROM transcript WHERE session_id = ? AND kind <> 'media' AND id >= ? ORDER BY id LIMIT ?",
      sessionId, entryId, limit - older.length,
    );
    return this.contextPage(sessionId, [...older, ...newer]);
  }

  historyAfter(sessionId: string, entryId: number, limit = 300): TranscriptPage {
    const rows = this.db.all<TranscriptRow>(
      "SELECT * FROM transcript WHERE session_id = ? AND kind <> 'media' AND id > ? ORDER BY id LIMIT ?",
      sessionId, entryId, Math.max(1, Math.min(limit, 2000)),
    );
    return this.contextPage(sessionId, rows);
  }

  private contextPage(sessionId: string, rows: TranscriptRow[]): TranscriptPage {
    const latestId = this.db.get<{ id: number | null }>("SELECT MAX(id) AS id FROM transcript WHERE session_id = ? AND kind <> 'media'", sessionId)?.id ?? 0;
    return {
      entries: rows.map((r) => ({ id: r.id, requestId: r.request_id, turnId: r.turn_id, kind: r.kind, data: JSON.parse(r.data), createdAt: r.created_at })),
      hasMore: rows.length > 0 && Boolean(this.db.get("SELECT id FROM transcript WHERE session_id = ? AND kind <> 'media' AND id < ? LIMIT 1", sessionId, rows[0]!.id)),
      hasNewer: rows.length > 0 && rows[rows.length - 1]!.id < latestId,
      latestId,
    };
  }

  /** All transcript entries of one request (for the API's turn result). */
  entriesForRequest(sessionId: string, requestId: string): TranscriptEntry[] {
    return this.db
      .all<TranscriptRow>("SELECT id, request_id, turn_id, kind, data, created_at FROM transcript WHERE session_id = ? AND kind <> 'media' AND request_id = ? ORDER BY id", sessionId, requestId)
      .map((r) => ({ id: r.id, requestId: r.request_id, turnId: r.turn_id, kind: r.kind, data: JSON.parse(r.data), createdAt: r.created_at }));
  }

  workspacePath(cwd: string): string | null {
    const rel = path.relative(this.workspaceRoot, cwd);
    if (rel === '') return '';
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }

  toInfo(row: SessionRow, running: boolean): SessionInfo {
    return {
      id: row.id,
      title: row.title,
      cwd: row.cwd,
      workspacePath: this.workspacePath(row.cwd),
      threadId: row.thread_id,
      model: row.model,
      effort: row.effort,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
      imported: row.imported === 1,
      running,
      settings: this.settingsOf(row),
      forkedFrom: row.forked_from,
      sideChatParentId: row.side_chat_parent_id,
      ...(row.attention_emoji ? { attentionLabel: { emoji: row.attention_emoji, text: row.attention_text ?? '' } } : {}),
      apiKey: row.api_key_id ? { id: row.api_key_id, label: row.api_key_label ?? row.api_key_id } : null,
    };
  }
}
