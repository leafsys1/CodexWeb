import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SubagentDetail, SubagentInfo, SubagentStatus, SubagentsResponse, TranscriptEntry, TurnEndData } from '../../shared/api.js';
import type { Thread, ThreadItem, Turn } from '../../shared/codex.js';
import { ApiError } from '../lib/errors.js';
import type { SessionRow, SessionStore } from '../services/sessions.js';
import type { Workspace } from '../services/workspace.js';
import type { CodexBridge } from './bridge.js';
import { headTail, type TurnManager } from './turns.js';

const THREAD_PAGE = 100;
const THREAD_PAGES = 2;
const DETAIL_TURNS = 8;
const DETAIL_ITEMS = 400;
const STATUS_CACHE_MS = 60_000;
const UNKNOWN_STATUS_CACHE_MS = 3_000;
const MAX_STATUS_CACHE = 2_000;
const MAX_ANCESTOR_DEPTH = 32;
const STATUS_CONCURRENCY = 6;

type Spawn = { parent_thread_id: string; depth?: number; agent_nickname?: string | null; agent_path?: string | null; agent_role?: string | null };
type NativePage<T> = { data: T[]; nextCursor: string | null };
type Activity = { threadId: string; kind: string; at: number };
type Viewer = { workspace: Workspace; canRead: (row: SessionRow) => boolean };
type AuthorizedThread = { thread: Thread; spawn: Spawn; depth: number; workspacePath: string };

function spawnOf(thread: Thread): Spawn | null {
  const source = thread.source as { subAgent?: { thread_spawn?: Spawn } } | null;
  const spawn = source?.subAgent?.thread_spawn;
  if (!spawn || typeof spawn.parent_thread_id !== 'string' || !spawn.parent_thread_id) return null;
  // Older records may lack parentThreadId, but independently reported ancestry must agree.
  if (thread.parentThreadId != null && thread.parentThreadId !== spawn.parent_thread_id) return null;
  return spawn;
}

function millis(seconds: number | undefined | null): number | null {
  return typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1_000 : null;
}

function infoOf(allowed: AuthorizedThread, status: SubagentStatus): SubagentInfo {
  const { thread, spawn, depth, workspacePath } = allowed;
  return {
    id: thread.id,
    parentId: spawn.parent_thread_id,
    name: thread.name || spawn.agent_path?.split('/').filter(Boolean).at(-1) || thread.agentNickname || spawn.agent_nickname || thread.agentRole || spawn.agent_role || thread.id,
    status,
    createdAt: millis(thread.createdAt) ?? 0,
    updatedAt: millis(thread.updatedAt) ?? 0,
    model: thread.model ?? null,
    effort: thread.reasoningEffort ?? null,
    depth,
    cwd: thread.cwd,
    workspacePath,
  };
}

function entryId(turnId: string, itemId: string, index: number): number {
  // Independent of the recent-view page and repeat polling.
  return createHash('sha256').update(JSON.stringify([turnId, itemId, index])).digest().readUIntBE(0, 6);
}

/** Display native items without creating a console thread or enabling actions on it. */
function readonlyItem(item: ThreadItem): ThreadItem {
  if (item.type === 'agentMessage') {
    const message = item as ThreadItem & { delivery?: unknown; text?: string; questions?: unknown };
    // Existing transcript rendering shows async questions as forms. Here they are read-only.
    return { ...message, delivery: null } as ThreadItem;
  }
  if (item.type === 'commandExecution' && typeof item.aggregatedOutput === 'string') {
    return { ...item, aggregatedOutput: headTail(item.aggregatedOutput, 64 * 1024) };
  }
  if (item.type === 'fileChange' && Array.isArray(item.changes)) {
    return { ...item, changes: item.changes.map((change: any) => ({ ...change, diff: typeof change.diff === 'string' ? headTail(change.diff, 64 * 1024) : change.diff })) };
  }
  if (item.type === 'imageGeneration' && typeof item.result === 'string' && item.result.length > 1024) {
    return { ...item, result: '[stored separately]' };
  }
  return item;
}

/** Native spawned children of a Web session, including its unloaded historical children. */
export class SubagentBrowser {
  private readonly latest = new Map<string, { updatedAt: number; at: number; status: SubagentStatus }>();

  constructor(
    private readonly bridge: CodexBridge,
    private readonly sessions: SessionStore,
    private readonly turns: TurnManager,
  ) {}

  private async nativePage(root: string, archived: boolean, cursor: string | null, includedThreadIds?: string[]): Promise<NativePage<Thread>> {
    return this.bridge.request<NativePage<Thread>>('thread/list', {
      ancestorThreadId: root,
      sourceKinds: ['subAgentThreadSpawn'],
      // Console scope and each spawned ancestor authorize the child. Older native records lack account tags.
      currentAccountOnly: false,
      useStateDbOnly: true,
      limit: includedThreadIds ? includedThreadIds.length : THREAD_PAGE,
      archived,
      cursor,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      ...(includedThreadIds ? { includedThreadIds } : {}),
    });
  }

  private async enumerate(root: string, archived: boolean): Promise<{ threads: Thread[]; truncated: boolean }> {
    const threads: Thread[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < THREAD_PAGES; page++) {
      const result = await this.nativePage(root, archived, cursor);
      threads.push(...result.data);
      if (!result.nextCursor) return { threads, truncated: false };
      cursor = result.nextCursor;
    }
    return { threads, truncated: true };
  }

  /** Even when native filters are present, require a verified spawned lineage. */
  private depth(root: string, thread: Thread, known: Map<string, Thread>): number | null {
    const visited = new Set<string>();
    let current: Thread | undefined = thread;
    let depth = 0;
    while (current && depth < MAX_ANCESTOR_DEPTH && !visited.has(current.id)) {
      if (current.id === root) return null;
      visited.add(current.id);
      const spawn = spawnOf(current);
      if (!spawn) return null;
      depth++;
      if (spawn.parent_thread_id === root) return depth;
      current = known.get(spawn.parent_thread_id);
    }
    return null;
  }

  private async allowed(thread: Thread, depth: number, viewer: Viewer): Promise<AuthorizedThread | null> {
    const spawn = spawnOf(thread);
    if (!spawn || typeof thread.cwd !== 'string' || !path.isAbsolute(thread.cwd)) return null;
    const consoleSession = this.sessions.getByThread(thread.id);
    if (consoleSession && !viewer.canRead(consoleSession)) return null;
    const rel = viewer.workspace.relOf(thread.cwd);
    if (rel === null) return null;
    // Check existing symlinks and the deepest existing ancestor, just like the file routes.
    const resolved = await viewer.workspace.resolve(rel).catch(() => null);
    if (!resolved) return null;
    return { thread, spawn, depth, workspacePath: resolved.rel };
  }

  private async directLookup(root: string, id: string): Promise<Thread | null> {
    for (const archived of [false, true]) {
      const page = await this.nativePage(root, archived, null, [id]);
      const found = page.data.find(thread => thread.id === id && !!spawnOf(thread));
      if (found) return found;
    }
    return null;
  }

  private async verify(root: string, id: string, viewer: Viewer): Promise<AuthorizedThread> {
    if (id === root) throw new ApiError(404, 'session_not_found');
    const thread = await this.directLookup(root, id);
    if (!thread) throw new ApiError(404, 'session_not_found');
    let current = thread;
    const ancestors = new Set<string>();
    for (let depth = 1; depth <= MAX_ANCESTOR_DEPTH; depth++) {
      if (ancestors.has(current.id)) break;
      ancestors.add(current.id);
      const spawn = spawnOf(current);
      if (!spawn) break;
      const permission = await this.allowed(current, depth, viewer);
      if (!permission) break;
      if (spawn.parent_thread_id === root) {
        const result = await this.allowed(thread, depth, viewer);
        if (result) return result;
        break;
      }
      const parent = await this.directLookup(root, spawn.parent_thread_id);
      if (!parent) break;
      current = parent;
    }
    throw new ApiError(404, 'session_not_found');
  }

  private activities(session: SessionRow): Map<string, Activity> {
    const activities = new Map(this.sessions.subagentActivities(session.id).map(activity => [activity.threadId, activity]));
    const snapshot = this.turns.snapshot(session.id);
    for (const entry of snapshot?.items ?? []) {
      if (entry.item.type !== 'subAgentActivity') continue;
      const { agentThreadId, kind } = entry.item;
      if (typeof agentThreadId !== 'string' || typeof kind !== 'string') continue;
      const at = entry.timing?.completedAt ?? entry.timing?.startedAt ?? entry.timing?.recordedAt ?? snapshot?.startedAt ?? 0;
      const old = activities.get(agentThreadId);
      if (!old || old.at <= at) activities.set(agentThreadId, { threadId: agentThreadId, kind, at });
    }
    return activities;
  }

  private async statusOf(thread: Thread, activity?: Activity, latestTurn?: Turn): Promise<SubagentStatus> {
    if (thread.status?.type === 'active') {
      this.latest.delete(thread.id);
      return 'running';
    }
    if (thread.status?.type === 'systemError') return 'failed';
    if (activity && activity.at >= (millis(thread.updatedAt) ?? 0)) {
      if (activity.kind === 'completed') return 'completed';
      if (activity.kind === 'interrupted') return 'interrupted';
    }
    const cached = this.latest.get(thread.id);
    if (latestTurn === undefined && cached?.updatedAt === thread.updatedAt &&
        Date.now() - cached.at < (cached.status === 'unknown' || cached.status === 'idle' ? UNKNOWN_STATUS_CACHE_MS : STATUS_CACHE_MS)) return cached.status;
    let status: SubagentStatus = thread.status?.type === 'idle' ? 'idle' : 'unknown';
    try {
      const turn = latestTurn ?? (await this.bridge.request<NativePage<Turn>>('thread/turns/list', {
        threadId: thread.id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
      })).data[0];
      if (turn && (turn.startedAt == null || turn.startedAt >= thread.createdAt)) {
        if (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted') status = turn.status;
        // Historical inProgress may be stranded after an app-server restart.
        else if (turn.status === 'inProgress') status = thread.status?.type === 'idle' ? 'idle' : 'unknown';
      }
    } catch { /* Metadata remains visible when a native turn is temporarily unavailable. */ }
    if (this.latest.size >= MAX_STATUS_CACHE) this.latest.delete(this.latest.keys().next().value!);
    this.latest.set(thread.id, { at: Date.now(), updatedAt: thread.updatedAt, status });
    return status;
  }

  async list(session: SessionRow, viewer: Viewer, summaryOnly = false): Promise<SubagentsResponse> {
    const root = session.thread_id;
    if (!root) return { agents: [], count: 0, truncated: false };
    const [open, archived] = await Promise.all([this.enumerate(root, false), this.enumerate(root, true)]);
    const known = new Map([...archived.threads, ...open.threads].map(thread => [thread.id, thread]));
    const allowed = new Map<string, AuthorizedThread>();
    for (const thread of known.values()) {
      const depth = this.depth(root, thread, known);
      if (depth === null) continue;
      const checked = await this.allowed(thread, depth, viewer);
      if (checked) allowed.set(thread.id, checked);
    }
    // A nested child cannot bypass an unauthorized or missing intermediate ancestor.
    const visible = [...allowed.values()].filter(child => {
      let next = child.spawn.parent_thread_id;
      for (let depth = 1; depth <= MAX_ANCESTOR_DEPTH; depth++) {
        if (next === root) return true;
        const parent = allowed.get(next);
        if (!parent) return false;
        next = parent.spawn.parent_thread_id;
      }
      return false;
    });
    const truncated = open.truncated || archived.truncated;
    if (summaryOnly) return { agents: [], count: visible.length, truncated };
    const activities = this.activities(session);
    const agents: SubagentInfo[] = [];
    for (let offset = 0; offset < visible.length; offset += STATUS_CONCURRENCY) {
      const batch = visible.slice(offset, offset + STATUS_CONCURRENCY);
      agents.push(...await Promise.all(batch.map(async allowed => infoOf(allowed, await this.statusOf(allowed.thread, activities.get(allowed.thread.id))))));
    }
    agents.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return { agents, count: agents.length, truncated };
  }

  async detail(session: SessionRow, id: string, viewer: Viewer): Promise<SubagentDetail> {
    const root = session.thread_id;
    if (!root) throw new ApiError(404, 'session_not_found');
    const allowed = await this.verify(root, id, viewer);
    const { thread } = allowed;
    const page = await this.bridge.request<NativePage<Turn>>('thread/turns/list', {
      threadId: thread.id, limit: DETAIL_TURNS, sortDirection: 'desc', itemsView: 'full',
    });
    const originalParentTurns = new Set(this.sessions.turnIds(session.id));
    const currentRootTurn = this.turns.snapshot(session.id)?.turnId;
    if (currentRootTurn) originalParentTurns.add(currentRootTurn);
    // Newer app-server versions return only a child's own turns, even after a
    // context fork. For older histories, exclude the immediate parent's recent
    // native turn IDs too (same-second start timestamps alone are ambiguous).
    const beforeSpawn = await this.bridge.request<NativePage<Turn>>('thread/turns/list', {
      threadId: allowed.spawn.parent_thread_id, limit: DETAIL_TURNS, sortDirection: 'desc', itemsView: 'notLoaded',
    }).catch(() => null);
    for (const inherited of beforeSpawn?.data ?? []) originalParentTurns.add(inherited.id);
    const own = page.data.filter(turn => !originalParentTurns.has(turn.id) && (turn.startedAt == null || turn.startedAt >= thread.createdAt));
    const entries: TranscriptEntry[] = [];
    for (const turn of own.slice().reverse()) {
      const createdAt = millis(turn.startedAt) ?? millis(thread.createdAt) ?? 0;
      for (const [index, item] of (turn.items ?? []).entries()) {
        entries.push({ id: entryId(turn.id, item.id, index), requestId: null, turnId: turn.id, kind: item.type, data: { item: readonlyItem(item), media: [], imported: true }, createdAt });
      }
      if (turn.status === 'completed' || turn.status === 'interrupted' || turn.status === 'failed') {
        const end: TurnEndData = { startedAt: millis(turn.startedAt), completedAt: millis(turn.completedAt), status: turn.status,
          error: turn.error?.message ?? null, durationMs: turn.durationMs ?? null, usage: null, model: null };
        entries.push({ id: entryId(turn.id, 'turnEnd', 0), requestId: null, turnId: turn.id, kind: 'turnEnd', data: end, createdAt: end.completedAt ?? createdAt });
      }
    }
    const activity = this.activities(session).get(thread.id);
    return {
      agent: infoOf(allowed, await this.statusOf(thread, activity, own[0])),
      entries: entries.slice(-DETAIL_ITEMS),
      hasMore: Boolean(page.nextCursor) || entries.length > DETAIL_ITEMS,
    };
  }
}
