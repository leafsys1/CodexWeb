import { createHash } from 'node:crypto';
import path from 'node:path';
import type { SubagentDetail, SubagentInfo, SubagentStatus, SubagentsResponse, TranscriptEntry, TurnEndData } from '../../shared/api.js';
import type { Thread, ThreadItem, Turn } from '../../shared/codex.js';
import { ApiError } from '../lib/errors.js';
import type { SessionRow, SessionStore } from '../services/sessions.js';
import type { Workspace } from '../services/workspace.js';
import type { CodexBridge } from './bridge.js';
import { headTail, type TurnManager } from './turns.js';

const LIST_LIMIT = 100;
const LIST_PAGES = 2;
const TURN_LIMIT = 8;
const ENTRY_LIMIT = 240;
const TEXT_LIMIT = 512 * 1024;
const ANCESTOR_LIMIT = 32;
const STATUS_CACHE_LIMIT = 2000;

type Spawn = { parent_thread_id: string; agent_nickname?: string; agent_path?: string; agent_role?: string };
type Activity = { threadId: string; kind: string; at: number };
type Viewer = { workspace: Workspace; canRead: (row: SessionRow) => boolean };
type AuthorizedThread = { thread: Thread; spawn: Spawn; workspacePath: string; depth: number };
type NativePage<T> = { data: T[]; nextCursor: string | null };

function spawnOf(thread: Thread): Spawn | null {
  const source = thread.source as { subAgent?: { thread_spawn?: Spawn } } | null;
  const spawn = source?.subAgent?.thread_spawn;
  if (!spawn || typeof spawn.parent_thread_id !== 'string' || !spawn.parent_thread_id) return null;
  if (thread.parentThreadId != null && thread.parentThreadId !== spawn.parent_thread_id) return null;
  return spawn;
}

function time(seconds: number | null): number | null {
  return typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1000 : null;
}

function info({ thread, spawn, workspacePath, depth }: AuthorizedThread, status: SubagentStatus): SubagentInfo {
  return {
    id: thread.id,
    name: thread.name || (typeof spawn.agent_path === 'string' ? spawn.agent_path.split('/').filter(Boolean).at(-1) : null)
      || thread.agentNickname || spawn.agent_nickname || thread.agentRole || spawn.agent_role || thread.id,
    model: thread.model ?? null, effort: thread.reasoningEffort ?? null,
    status, updatedAt: time(thread.updatedAt) ?? time(thread.createdAt) ?? 0, workspacePath, depth,
  };
}

function compactItem(item: ThreadItem): ThreadItem | null {
  const clip = (value: unknown, max = 16 * 1024) => typeof value === 'string' ? headTail(value, max) : '';
  const common = { id: item.id };
  switch (item.type) {
    case 'agentMessage':
      return { ...common, type: item.type, text: clip(item.text, 64 * 1024), phase: item.phase, delivery: null, questions: null } as ThreadItem;
    case 'userMessage':
      return { ...common, type: item.type, content: (Array.isArray(item.content) ? item.content : [])
        .filter(entry => entry?.type === 'text').slice(0, 12)
        .map(entry => ({ type: 'text', text: clip(entry.text), text_elements: [] })) };
    case 'reasoning':
      return Array.isArray(item.summary) && item.summary.length
        ? { ...common, type: item.type, summary: item.summary.slice(0, 8).map(summary => clip(summary)), content: [] }
        : null;
    case 'commandExecution':
      return { ...common, type: item.type, command: clip(item.command, 4096), status: item.status, cwd: clip(item.cwd, 2048),
        aggregatedOutput: clip(item.aggregatedOutput), exitCode: item.exitCode, durationMs: item.durationMs } as ThreadItem;
    case 'fileChange':
      return { ...common, type: item.type, status: item.status, changes: Array.isArray(item.changes)
        ? item.changes.slice(0, 16).map(change => ({ path: clip(change.path, 2048), kind: change.kind, diff: clip(change.diff, 8192) })) : [] } as ThreadItem;
    case 'plan':
      return { ...common, type: item.type, text: clip(item.text) } as ThreadItem;
    case 'subAgentActivity':
      return { ...common, type: item.type, kind: item.kind, agentPath: clip(item.agentPath, 1024) };
    default:
      return null;
  }
}

export class SubagentBrowser {
  private readonly statusCache = new Map<string, { status: SubagentStatus; updatedAt: number; expires: number }>();

  constructor(private readonly bridge: CodexBridge, private readonly sessions: SessionStore, private readonly turns: TurnManager) {}

  // The authorized Web session and the spawned chain also cover older recordings with no account tag.
  private async enumerate(root: string, archived: boolean) {
    const threads: Thread[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < LIST_PAGES; page++) {
      const result: NativePage<Thread> = await this.bridge.request('thread/list', {
        ancestorThreadId: root, sourceKinds: ['subAgentThreadSpawn'], useStateDbOnly: true,
        archived, cursor, limit: LIST_LIMIT, sortKey: 'updated_at', sortDirection: 'desc',
      });
      threads.push(...result.data);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return { threads, truncated: !!cursor };
  }

  private async visibleThreads(root: string, viewer: Viewer) {
    const lists = await Promise.all([this.enumerate(root, false), this.enumerate(root, true)]);
    const known = new Map<string, Omit<AuthorizedThread, 'depth'>>();
    for (const thread of lists.flatMap(list => list.threads)) {
      if (thread.id === root || known.has(thread.id)) continue;
      const spawn = spawnOf(thread);
      if (!spawn || typeof thread.cwd !== 'string' || !path.isAbsolute(thread.cwd)) continue;
      const consoleSession = this.sessions.getByThread(thread.id);
      if (consoleSession && !viewer.canRead(consoleSession)) continue;
      const rel = viewer.workspace.relOf(thread.cwd);
      if (rel === null) continue;
      const resolved = await viewer.workspace.resolve(rel).catch(() => null);
      if (resolved) known.set(thread.id, { thread, spawn, workspacePath: resolved.rel });
    }

    const allowed = new Map<string, AuthorizedThread>();
    for (const child of known.values()) {
      let ancestor = child.spawn.parent_thread_id;
      const seen = new Set([child.thread.id]);
      for (let depth = 1; depth <= ANCESTOR_LIMIT && !seen.has(ancestor); depth++) {
        if (ancestor === root) {
          allowed.set(child.thread.id, { ...child, depth });
          break;
        }
        seen.add(ancestor);
        const parent = known.get(ancestor);
        if (!parent) break;
        ancestor = parent.spawn.parent_thread_id;
      }
    }
    return { allowed, truncated: lists.some(list => list.truncated) };
  }

  private activity(session: SessionRow): Map<string, Activity> {
    const recorded = new Map(this.sessions.subagentActivities(session.id).map(event => [event.threadId, event]));
    const live = this.turns.snapshot(session.id);
    for (const entry of live?.items ?? []) {
      if (entry.item.type !== 'subAgentActivity') continue;
      const { agentThreadId, kind } = entry.item;
      if (typeof agentThreadId !== 'string' || typeof kind !== 'string') continue;
      const at = entry.timing?.completedAt ?? entry.timing?.recordedAt ?? live?.startedAt ?? 0;
      if ((recorded.get(agentThreadId)?.at ?? 0) <= at) recorded.set(agentThreadId, { threadId: agentThreadId, kind, at });
    }
    return recorded;
  }

  private async nativeTurns(threadId: string, limit: number, itemsView: 'full' | 'notLoaded'): Promise<NativePage<Turn>> {
    return this.bridge.request('thread/turns/list', { threadId, limit, itemsView, sortDirection: 'desc' });
  }

  private async status(thread: Thread, activity?: Activity, latest?: Turn): Promise<SubagentStatus> {
    if (thread.status?.type === 'active') {
      this.statusCache.delete(thread.id);
      return 'running';
    }
    if (thread.status?.type === 'systemError') return 'failed';
    if (activity && activity.at >= (time(thread.updatedAt) ?? 0)) {
      if (activity.kind === 'completed' || activity.kind === 'interrupted') return activity.kind;
    }
    const cached = this.statusCache.get(thread.id);
    const now = Date.now();
    if (!latest && cached?.updatedAt === thread.updatedAt && now < cached.expires) return cached.status;
    let status: SubagentStatus = thread.status?.type === 'idle' ? 'idle' : 'unknown';
    try {
      const turn = latest ?? (await this.nativeTurns(thread.id, 1, 'notLoaded')).data[0];
      if (turn && (turn.startedAt == null || turn.startedAt >= thread.createdAt) &&
          (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted')) status = turn.status;
    } catch { /* Keep the status unknown when native evidence is unavailable. */ }
    if (this.statusCache.size >= STATUS_CACHE_LIMIT) this.statusCache.delete(this.statusCache.keys().next().value!);
    this.statusCache.set(thread.id, { status, updatedAt: thread.updatedAt, expires: now + (status === 'idle' || status === 'unknown' ? 3000 : 60000) });
    return status;
  }

  async list(session: SessionRow, viewer: Viewer, summaryOnly: boolean): Promise<SubagentsResponse> {
    const root = session.thread_id;
    if (!root) return { agents: [], count: 0, truncated: false };
    const { allowed, truncated } = await this.visibleThreads(root, viewer);
    if (summaryOnly) return { agents: [], count: allowed.size, truncated };
    const activity = this.activity(session);
    const agents: SubagentInfo[] = [];
    const visible = [...allowed.values()];
    for (let offset = 0; offset < visible.length; offset += 6) {
      agents.push(...await Promise.all(visible.slice(offset, offset + 6).map(async child => info(child, await this.status(child.thread, activity.get(child.thread.id))))));
    }
    agents.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return { agents, count: agents.length, truncated };
  }

  async detail(session: SessionRow, id: string, viewer: Viewer): Promise<SubagentDetail> {
    if (!session.thread_id) throw new ApiError(404, 'session_not_found');
    const { allowed } = await this.visibleThreads(session.thread_id, viewer);
    const child = allowed.get(id);
    if (!child) throw new ApiError(404, 'session_not_found');
    const [page, parent] = await Promise.all([
      this.nativeTurns(id, TURN_LIMIT, 'full'),
      this.nativeTurns(child.spawn.parent_thread_id, TURN_LIMIT, 'notLoaded').catch(() => null),
    ]);
    const inherited = new Set([...this.sessions.turnIds(session.id), ...(parent?.data.map(turn => turn.id) ?? [])]);
    const liveRoot = this.turns.snapshot(session.id)?.turnId;
    if (liveRoot) inherited.add(liveRoot);
    const own = page.data.filter(turn => !inherited.has(turn.id) && (turn.startedAt == null || turn.startedAt >= child.thread.createdAt));
    const entries: TranscriptEntry[] = [];
    let remaining = TEXT_LIMIT;
    let hasMore = !!page.nextCursor;
    const append = (turn: Turn, kind: string, itemKey: string, data: TranscriptEntry['data'], at: number) => {
      const size = Buffer.byteLength(JSON.stringify(data));
      if (entries.length >= ENTRY_LIMIT || size > remaining) {
        hasMore = true;
        return false;
      }
      remaining -= size;
      const id = createHash('sha256').update(JSON.stringify([turn.id, kind, itemKey])).digest().readUIntBE(0, 6);
      entries.push({ id, requestId: null, turnId: turn.id, kind, data, createdAt: at });
      return true;
    };
    for (const turn of own) {
      const startedAt = time(turn.startedAt) ?? time(child.thread.createdAt) ?? 0;
      if (turn.status !== 'inProgress') {
        const end: TurnEndData = { status: turn.status, error: turn.error?.message ? headTail(turn.error.message, 2500) : null,
          startedAt, completedAt: time(turn.completedAt), durationMs: turn.durationMs ?? null, model: null, usage: null };
        if (!append(turn, 'turnEnd', '', end, end.completedAt ?? startedAt)) break;
      }
      const items = turn.items ?? [];
      for (let index = items.length - 1; index >= 0; index--) {
        const item = compactItem(items[index]!);
        if (item && !append(turn, item.type, item.id, { item, media: [] }, startedAt)) break;
      }
      if (remaining <= 0 || entries.length >= ENTRY_LIMIT) break;
    }
    const status = await this.status(child.thread, this.activity(session).get(id), own[0]);
    return { agent: info(child, status), entries: entries.reverse(), hasMore };
  }
}
