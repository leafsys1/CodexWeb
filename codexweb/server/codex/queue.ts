import type { PromptQueueState, QueuedPrompt } from '../../shared/api.js';
import type { UserInput } from '../../shared/codex.js';
import { keyCaps, type ApiKeyStore } from '../auth/apiKeys.js';
import { randomId } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import type { EventContext } from '../services/audit.js';
import type { SessionRow, SessionStore } from '../services/sessions.js';
import type { BridgeLogger } from './bridge.js';
import type { SessionOps } from './sessionOps.js';
import type { Attachment, TurnManager } from './turns.js';

const MAX_QUEUED = 20;
const MEMORY_RETRY_MS = 2000;

interface QueueItem extends QueuedPrompt {
  attachments: Attachment[];
  extraInput: UserInput[];
  keyId: string | null;
  /** Where it was queued: the console lets a key with nothing capped work like the owner. */
  channel: 'console' | 'api';
  ctx: EventContext;
}

/**
 * Prompts sent while Codex is busy, run one after another once the current turn completes
 * (like typing ahead in the Codex TUI). A turn that fails or is stopped pauses the queue.
 */
export class PromptQueue {
  private readonly items = new Map<string, QueueItem[]>();
  private readonly paused = new Set<string>();
  private readonly blocked = new Map<string, NonNullable<PromptQueueState['blocked']>>();
  /** Sessions whose next prompt waits until its key has fewer prompts running than its limit. */
  private readonly waiting = new Set<string>();
  private readonly memoryWaiting = new Set<string>();
  private memoryTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly d: { turns: TurnManager; ops: SessionOps; sessions: SessionStore; keys: ApiKeyStore; logger: BridgeLogger },
  ) {
    d.turns.on('event', (sessionId, ev) => {
      if (ev.type !== 'turn_completed') return;
      // Any finished turn may free a slot for a key that is at its limit.
      for (const waiting of this.waiting) if (waiting !== sessionId) setImmediate(() => void this.next(waiting));
      if (!this.items.get(sessionId)?.length) return;
      if (ev.end.status !== 'completed') {
        this.pause(sessionId);
        return;
      }
      // Let the finished turn close completely first.
      setImmediate(() => void this.next(sessionId));
    });
  }

  list(sessionId: string): PromptQueueState {
    const queue = (this.items.get(sessionId) ?? []).map(({ id, text, attachmentCount, createdAt }) => ({ id, text, attachmentCount, createdAt }));
    const blocked = this.blocked.get(sessionId);
    return {
      queue,
      paused: this.paused.has(sessionId),
      ...(blocked ? { blocked } : {}),
      ...(this.waiting.has(sessionId) ? { waitingForCapacity: true } : {}),
      ...(this.memoryWaiting.has(sessionId) ? { waitingForMemory: true } : {}),
    };
  }

  assertCanAdd(sessionId: string): void {
    if ((this.items.get(sessionId)?.length ?? 0) >= MAX_QUEUED) {
      throw new ApiError(429, 'prompt_queue_full', String(MAX_QUEUED));
    }
  }

  add(
    sessionId: string,
    item: { text: string; attachments: Attachment[]; extraInput: UserInput[]; keyId: string | null; channel: 'console' | 'api'; ctx: EventContext },
  ): QueuedPrompt {
    this.assertCanAdd(sessionId);
    const list = this.items.get(sessionId) ?? [];
    const queued: QueueItem = {
      id: randomId('que'),
      text: item.text,
      attachmentCount: item.attachments.length + item.extraInput.length,
      createdAt: Date.now(),
      attachments: item.attachments,
      extraInput: item.extraInput,
      keyId: item.keyId,
      channel: item.channel,
      ctx: item.ctx,
    };
    list.push(queued);
    this.items.set(sessionId, list);
    this.publish(sessionId);
    if (!this.d.turns.isRunning(sessionId) && !this.paused.has(sessionId)) setImmediate(() => void this.next(sessionId));
    return { id: queued.id, text: queued.text, attachmentCount: queued.attachmentCount, createdAt: queued.createdAt };
  }

  remove(sessionId: string, id: string): void {
    const list = this.items.get(sessionId) ?? [];
    const i = list.findIndex((q) => q.id === id);
    if (i === -1) throw new ApiError(404, 'not_found');
    list.splice(i, 1);
    if (list.length === 0) this.clear(sessionId);
    else {
      if (i === 0) {
        this.waiting.delete(sessionId);
        this.memoryWaiting.delete(sessionId);
      }
      this.publish(sessionId);
      if (i === 0) setImmediate(() => void this.next(sessionId));
    }
  }

  /** Stop automatic queue advancement without discarding pending prompts. */
  pause(sessionId: string): void {
    if (!this.items.get(sessionId)?.length) return;
    this.paused.add(sessionId);
    this.waiting.delete(sessionId);
    this.memoryWaiting.delete(sessionId);
    this.publish(sessionId);
  }

  /** Continue a paused queue. */
  resume(sessionId: string): void {
    this.paused.delete(sessionId);
    this.blocked.delete(sessionId);
    this.publish(sessionId);
    void this.next(sessionId);
  }

  clear(sessionId: string): void {
    this.items.delete(sessionId);
    this.paused.delete(sessionId);
    this.blocked.delete(sessionId);
    this.waiting.delete(sessionId);
    this.memoryWaiting.delete(sessionId);
    this.publish(sessionId);
  }

  close(): void {
    this.closed = true;
    if (this.memoryTimer) clearTimeout(this.memoryTimer);
    this.memoryTimer = null;
    this.items.clear();
    this.paused.clear();
    this.blocked.clear();
    this.waiting.clear();
    this.memoryWaiting.clear();
  }

  keyCapacityChanged(keyId: string): void {
    for (const sessionId of this.waiting) {
      if (this.items.get(sessionId)?.[0]?.keyId === keyId) setImmediate(() => void this.next(sessionId));
    }
  }

  /** Drop everything a revoked key had queued. */
  clearKey(keyId: string): void {
    for (const [sessionId, list] of this.items) {
      const kept = list.filter((q) => q.keyId !== keyId);
      if (kept.length === list.length) continue;
      if (!kept.length) {
        this.clear(sessionId);
        continue;
      }
      this.items.set(sessionId, kept);
      if (kept[0] !== list[0]) {
        this.waiting.delete(sessionId);
        this.memoryWaiting.delete(sessionId);
      }
      this.publish(sessionId);
      if (kept[0] !== list[0]) setImmediate(() => void this.next(sessionId));
    }
  }

  private publish(sessionId: string): void {
    this.d.turns.emitTo(sessionId, { type: 'queue_updated', ...this.list(sessionId) });
  }

  private waitForMemory(sessionId: string): void {
    if (this.closed) return;
    const wasWaiting = this.memoryWaiting.has(sessionId);
    this.waiting.delete(sessionId);
    this.memoryWaiting.add(sessionId);
    if (!wasWaiting) this.publish(sessionId);
    if (this.memoryTimer) return;
    this.memoryTimer = setTimeout(() => {
      this.memoryTimer = null;
      for (const id of this.memoryWaiting) void this.next(id);
    }, MEMORY_RETRY_MS).unref();
  }

  private async next(sessionId: string): Promise<void> {
    if (this.closed) return;
    const session = this.d.sessions.get(sessionId);
    if (!session) return this.clear(sessionId);
    try {
      await this.d.ops.withSessionSettings(session, (row) => this.dispatch(row));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'session_not_found') return this.clear(sessionId);
      throw err;
    }
  }

  private async dispatch(session: SessionRow): Promise<void> {
    const sessionId = session.id;
    if (!this.items.get(sessionId)?.length || this.d.turns.isRunning(sessionId) || this.paused.has(sessionId)) return;
    // Warm before claiming a prompt or checking key capacity. Other sessions can
    // start while Codex is loading its model list.
    await this.d.ops.warm();
    if (this.closed) return;
    if (this.d.turns.isRunning(sessionId) || this.paused.has(sessionId)) return;
    const list = this.items.get(sessionId);
    const item = list?.[0];
    if (!item) {
      this.waiting.delete(sessionId);
      this.memoryWaiting.delete(sessionId);
      return;
    }
    let caps = null;
    let apiKey = null;
    if (item.keyId) {
      // A key queues under its rights and limits at the time the prompt actually runs.
      const k = this.d.keys.get(item.keyId);
      if (!k || this.d.keys.status(k) !== 'active') return this.clearKey(item.keyId);
      if (this.d.turns.runningForKey(k.id) >= k.limits.concurrent) {
        if (!this.waiting.has(sessionId)) {
          this.memoryWaiting.delete(sessionId);
          this.waiting.add(sessionId);
          this.publish(sessionId);
        }
        return;
      }
      caps = keyCaps(k, item.channel === 'console');
      apiKey = { id: k.id, approvals: k.approvals, quotaRemaining: this.d.keys.remaining(k) };
    }
    if (!this.d.turns.memoryHasCapacity()) return this.waitForMemory(sessionId);
    this.waiting.delete(sessionId);
    this.memoryWaiting.delete(sessionId);
    list!.shift();
    if (list!.length === 0) this.items.delete(sessionId);
    this.publish(sessionId);
    try {
      await this.d.turns.startTurn({
        session,
        ctx: item.ctx,
        text: item.text,
        attachments: item.attachments,
        extraInput: item.extraInput,
        settings: this.d.ops.effective(session, caps),
        apiKey,
      });
    } catch (err) {
      if (this.closed) return;
      if (err instanceof ApiError && err.code === 'memory_pressure') {
        this.items.set(sessionId, [item, ...(this.items.get(sessionId) ?? [])]);
        this.waitForMemory(sessionId);
        return;
      }
      if (err instanceof ApiError && err.code === 'too_many_turns') {
        this.items.set(sessionId, [item, ...(this.items.get(sessionId) ?? [])]);
        this.waiting.add(sessionId);
        this.publish(sessionId);
        return;
      }
      this.d.logger.warn({ err: (err as Error).message, session: sessionId }, 'Queued prompt could not start');
      if (err instanceof ApiError && (err.code === 'thread_in_use' || err.code === 'codex_unavailable' || err.code === 'codex_not_signed_in')) {
        // These failures reject the turn before any work is accepted. Keep the
        // prompt available to resume after the blocking condition has cleared.
        const key = item.keyId ? this.d.keys.get(item.keyId) : null;
        if (item.keyId && (!key || this.d.keys.status(key) !== 'active')) return;
        const remaining = this.items.get(sessionId) ?? [];
        this.items.set(sessionId, [item, ...remaining]);
        this.blocked.set(sessionId, err.code);
      }
      if (this.items.get(sessionId)?.length) {
        this.paused.add(sessionId);
        this.publish(sessionId);
      }
    }
  }
}
