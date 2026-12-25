import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { MessageSearchResult } from '../../shared/api.js';
import type { BridgeLogger } from '../codex/bridge.js';
import type { Db } from '../db/db.js';
import { ApiError } from '../lib/errors.js';
import {
  BACKFILL_SETTING_KEY,
  querySearchMessages,
  querySearchSessionIds,
  scanTranscriptChunk,
  type ExtractedMessageRow,
  type SearchMessagesOpts,
  type SearchSessionsOpts,
} from './messageSearch.js';
import type { SessionRow, SessionStore } from './sessions.js';

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface QueuedTask {
  op: 'searchMessages' | 'searchSessionIds';
  opts: SearchMessagesOpts | SearchSessionsOpts;
  signal?: AbortSignal;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

export interface SearchServiceOptions {
  logger?: BridgeLogger;
  timeoutMs?: number;
  backfillChunkSize?: number;
  backfillYieldMs?: number;
  workerUrl?: URL;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_BACKFILL_CHUNK_SIZE = 1_500;
const DEFAULT_BACKFILL_WRITE_BATCH = 50;
const DEFAULT_BACKFILL_YIELD_MS = 20;
const MAX_PENDING_QUEUE = 32;

function resolveDefaultWorkerUrl(): URL | null {
  const candidate = new URL('./searchWorker.js', import.meta.url);
  try {
    if (fs.existsSync(fileURLToPath(candidate))) return candidate;
  } catch {
    // ignore
  }
  return null;
}

function makeAbortError(): Error {
  const err = new Error('Search request aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Off-main-thread search service with:
 * - dedicated read-only SQLite worker thread (never blocks Node event loop or /api/health)
 * - hard per-query timeout with automatic worker recycle
 * - client-abort skipping for queued searches
 * - non-blocking descending background backfill for pre-v10 databases
 */
export class SearchService {
  private readonly logger?: BridgeLogger;
  private readonly timeoutMs: number;
  private readonly backfillChunkSize: number;
  private readonly backfillYieldMs: number;
  private readonly workerUrl: URL | null;

  private worker: Worker | null = null;
  private nextReqId = 1;
  private readonly queue: QueuedTask[] = [];
  private activeTask: {
    id: number;
    task: QueuedTask;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private closed = false;
  private backfillPromise: Promise<void> | null = null;
  private backfillWorker: Worker | null = null;
  private backfillTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly db: Db,
    private readonly sessions: SessionStore,
    opts: SearchServiceOptions = {},
  ) {
    this.logger = opts.logger;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.backfillChunkSize = opts.backfillChunkSize ?? DEFAULT_BACKFILL_CHUNK_SIZE;
    this.backfillYieldMs = opts.backfillYieldMs ?? DEFAULT_BACKFILL_YIELD_MS;
    this.workerUrl =
      this.db.file === ':memory:'
        ? null
        : opts.workerUrl !== undefined
          ? opts.workerUrl
          : resolveDefaultWorkerUrl();
  }

  /** Whether search queries run in an isolated worker thread. */
  get usesWorker(): boolean {
    return this.workerUrl !== null;
  }

  /** Whether historical message indexing has finished. */
  get backfillComplete(): boolean {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', BACKFILL_SETTING_KEY);
    return row?.value === 'done';
  }

  async searchMessages(opts: SearchMessagesOpts, signal?: AbortSignal): Promise<MessageSearchResult> {
    if (signal?.aborted) throw makeAbortError();
    if (!this.workerUrl) {
      return querySearchMessages(this.db.raw, opts);
    }
    return (await this.enqueue('searchMessages', opts, signal)) as MessageSearchResult;
  }

  async listSessions(opts: SearchSessionsOpts, signal?: AbortSignal): Promise<SessionRow[]> {
    if (signal?.aborted) throw makeAbortError();
    const ids = !this.workerUrl
      ? querySearchSessionIds(this.db.raw, opts)
      : ((await this.enqueue('searchSessionIds', opts, signal)) as string[]);
    if (signal?.aborted) throw makeAbortError();
    return this.sessions.getByIds(ids);
  }

  /** Kick off non-blocking descending backfill of historical transcript messages if needed. */
  startBackfill(initialDelayMs = 100): void {
    if (this.closed || this.backfillPromise) return;
    if (this.backfillComplete) return;

    const maxRow = this.db.get<{ m: number | null }>('SELECT MAX(id) AS m FROM transcript');
    if (!maxRow?.m) {
      this.setBackfillCursor('done');
      return;
    }

    this.backfillPromise = new Promise<void>((resolve) => {
      const begin = () => {
        this.backfillTimer = null;
        void this.runBackfillLoop(maxRow.m!).finally(() => {
          this.stopBackfillWorker();
          resolve();
        });
      };
      if (initialDelayMs <= 0) {
        begin();
      } else {
        this.backfillTimer = setTimeout(begin, initialDelayMs);
        this.backfillTimer.unref();
      }
    });
  }

  /** Await completion of any running backfill (primarily for tests). */
  async waitForBackfill(): Promise<void> {
    if (this.backfillPromise) await this.backfillPromise;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.backfillTimer) {
      clearTimeout(this.backfillTimer);
      this.backfillTimer = null;
    }
    this.stopBackfillWorker();
    if (this.backfillPromise) {
      await this.backfillPromise.catch(() => {});
      this.backfillPromise = null;
    }
    if (this.activeTask) {
      clearTimeout(this.activeTask.timer);
      this.activeTask.task.reject(new ApiError(503, 'internal', 'Search service shutting down'));
      this.activeTask = null;
    }
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(new ApiError(503, 'internal', 'Search service shutting down'));
    }
    await this.terminateSearchWorker();
  }

  private enqueue(op: QueuedTask['op'], opts: QueuedTask['opts'], signal?: AbortSignal): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new ApiError(503, 'internal', 'Search service unavailable'));
    }
    if (this.queue.length >= MAX_PENDING_QUEUE) {
      // Drop any already-aborted entries first before rejecting.
      for (let i = this.queue.length - 1; i >= 0; i--) {
        if (this.queue[i]!.signal?.aborted) {
          const [dropped] = this.queue.splice(i, 1);
          dropped!.reject(makeAbortError());
        }
      }
      if (this.queue.length >= MAX_PENDING_QUEUE) {
        return Promise.reject(new ApiError(503, 'internal', 'Search queue busy, please retry'));
      }
    }
    return new Promise((resolve, reject) => {
      const task: QueuedTask = { op, opts, signal, resolve, reject };
      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(task);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
            reject(makeAbortError());
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(task);
      this.pump();
    });
  }

  private ensureSearchWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.workerUrl!, { workerData: { dbFile: this.db.file }, execArgv: [] });
    w.unref();
    w.on('message', (msg: WorkerResponse) => {
      const active = this.activeTask;
      if (!active || active.id !== msg.id) return;
      clearTimeout(active.timer);
      this.activeTask = null;
      if (msg.ok) active.task.resolve(msg.result);
      else active.task.reject(new ApiError(500, 'internal', msg.error ?? 'Search worker error'));
      this.pump();
    });
    w.on('error', (err) => {
      this.logger?.warn({ err: err.message }, 'Search worker error, recycling');
      this.handleWorkerDrop(w, err.message);
    });
    w.on('exit', (code) => {
      if (this.worker === w) {
        this.handleWorkerDrop(w, `Search worker exited with code ${code}`);
      }
    });
    this.worker = w;
    return w;
  }

  private handleWorkerDrop(w: Worker, reason: string): void {
    if (this.worker === w) this.worker = null;
    if (this.activeTask) {
      clearTimeout(this.activeTask.timer);
      const failed = this.activeTask;
      this.activeTask = null;
      failed.task.reject(new ApiError(503, 'internal', reason));
    }
    if (!this.closed) this.pump();
  }

  private async terminateSearchWorker(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (!w) return;
    try {
      await w.terminate();
    } catch {
      // ignore
    }
  }

  private pump(): void {
    if (this.closed || this.activeTask) return;
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.signal?.aborted) {
        next.reject(makeAbortError());
        continue;
      }
      const w = this.ensureSearchWorker();
      const id = this.nextReqId++;
      const timer = setTimeout(() => {
        if (!this.activeTask || this.activeTask.id !== id) return;
        this.logger?.warn({ op: next.op, timeoutMs: this.timeoutMs }, 'Search query timed out; recycling search worker');
        this.activeTask = null;
        next.reject(new ApiError(503, 'internal', 'Search timed out'));
        void this.terminateSearchWorker().finally(() => {
          if (!this.closed) this.pump();
        });
      }, this.timeoutMs);
      timer.unref();
      this.activeTask = { id, task: next, timer };
      w.postMessage({ id, op: next.op, opts: next.opts });
      return;
    }
  }

  private setBackfillCursor(val: string): void {
    this.db.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      BACKFILL_SETTING_KEY,
      val,
    );
  }

  private stopBackfillWorker(): void {
    const w = this.backfillWorker;
    this.backfillWorker = null;
    if (w) {
      void w.terminate().catch(() => {});
    }
  }

  private async scanChunk(highId: number): Promise<{ rows: ExtractedMessageRow[]; nextCursor: number }> {
    if (!this.workerUrl) {
      return scanTranscriptChunk(this.db.raw, highId, this.backfillChunkSize);
    }
    if (!this.backfillWorker) {
      this.backfillWorker = new Worker(this.workerUrl, { workerData: { dbFile: this.db.file }, execArgv: [] });
      this.backfillWorker.unref();
    }
    const w = this.backfillWorker;
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const onMessage = (msg: WorkerResponse) => {
        if (msg.id !== id) return;
        cleanup();
        if (msg.ok) resolve(msg.result as { rows: ExtractedMessageRow[]; nextCursor: number });
        else reject(new Error(msg.error ?? 'Backfill worker error'));
      };
      const onError = (err: Error) => {
        cleanup();
        this.stopBackfillWorker();
        reject(err);
      };
      const onExit = (code: number) => {
        cleanup();
        if (this.backfillWorker === w) this.backfillWorker = null;
        reject(new Error(`Backfill worker exited with code ${code}`));
      };
      const cleanup = () => {
        w.off('message', onMessage);
        w.off('error', onError);
        w.off('exit', onExit);
      };
      w.on('message', onMessage);
      w.on('error', onError);
      w.on('exit', onExit);
      w.postMessage({ id, op: 'scanTranscriptChunk', highId, chunkSize: this.backfillChunkSize });
    });
  }

  private async runBackfillLoop(initialMaxId: number): Promise<void> {
    const startedAt = Date.now();
    let indexedMessages = 0;
    const saved = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', BACKFILL_SETTING_KEY)?.value;
    if (saved === 'done') return;

    let cursor = saved && /^\d+$/.test(saved) ? Number(saved) : initialMaxId;
    if (!saved) {
      this.setBackfillCursor(String(cursor));
    }

    this.logger?.info({ cursor, chunkSize: this.backfillChunkSize }, 'Starting background message search index backfill');

    try {
      while (!this.closed && cursor > 0) {
        const { rows, nextCursor } = await this.scanChunk(cursor);
        if (this.closed) return;

        if (rows.length === 0) {
          this.setBackfillCursor(nextCursor <= 0 ? 'done' : String(nextCursor));
        } else {
          for (let offset = 0; offset < rows.length && !this.closed; offset += DEFAULT_BACKFILL_WRITE_BATCH) {
            const slice = rows.slice(offset, offset + DEFAULT_BACKFILL_WRITE_BATCH);
            const isLastSlice = offset + DEFAULT_BACKFILL_WRITE_BATCH >= rows.length;
            this.db.tx(() => {
              for (const row of slice) {
                this.db.run(
                  `INSERT OR IGNORE INTO transcript_messages (entry_id, session_id, kind, created_at, body)
                   VALUES (?, ?, ?, ?, ?)`,
                  row.entryId,
                  row.sessionId,
                  row.kind,
                  row.createdAt,
                  row.body,
                );
              }
              if (isLastSlice) {
                this.setBackfillCursor(nextCursor <= 0 ? 'done' : String(nextCursor));
              }
            });
            indexedMessages += slice.length;
            if (!isLastSlice && !this.closed && this.backfillYieldMs > 0) {
              await new Promise<void>((resolve) => {
                this.backfillTimer = setTimeout(() => {
                  this.backfillTimer = null;
                  resolve();
                }, this.backfillYieldMs);
                this.backfillTimer.unref();
              });
            }
          }
        }

        cursor = nextCursor;

        if (cursor > 0 && !this.closed && this.backfillYieldMs > 0) {
          await new Promise<void>((resolve) => {
            this.backfillTimer = setTimeout(() => {
              this.backfillTimer = null;
              resolve();
            }, this.backfillYieldMs);
            this.backfillTimer.unref();
          });
        }
      }

      if (!this.closed) {
        this.logger?.info(
          { indexedMessages, elapsedMs: Date.now() - startedAt },
          'Message search index backfill complete',
        );
      }
    } catch (err) {
      if (!this.closed) {
        this.logger?.warn(
          { err: err instanceof Error ? err.message : String(err), cursor },
          'Background message search index backfill interrupted',
        );
      }
    }
  }
}
