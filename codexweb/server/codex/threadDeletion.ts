import { createHash } from 'node:crypto';
import { open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionDeletePlan } from '../../shared/api.js';
import { ApiError } from '../lib/errors.js';

interface ThreadRecord {
  id: string;
  cwd: string;
  archived: number;
  rollout_path: string;
  creator_account_id: string | null;
}

interface NativeThread {
  id: string;
  cwd: string;
  archived: boolean;
  owner: string | null;
  references: Set<string>;
}

const maximumBranches = 500;
const invalidHistory = () => new ApiError(409, 'bad_request', 'The native thread history could not be verified.');

function within(root: string, target: string): boolean {
  return target.startsWith(root + path.sep);
}

async function references(home: string, record: ThreadRecord): Promise<Set<string>> {
  if (!path.isAbsolute(record.rollout_path) || !within(home, record.rollout_path)) throw invalidHistory();
  const resolved = await realpath(record.rollout_path);
  if (!within(path.join(home, 'sessions'), resolved) && !within(path.join(home, 'archived_sessions'), resolved)) {
    throw invalidHistory();
  }
  const handle = await open(resolved, 'r');
  try {
    const buffer = Buffer.allocUnsafe(512 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const newline = buffer.subarray(0, bytesRead).indexOf(10);
    if (newline < 0) throw invalidHistory();
    const header = JSON.parse(buffer.toString('utf8', 0, newline));
    if (header.type !== 'session_meta' || header.payload?.id !== record.id) throw invalidHistory();
    const meta = header.payload;
    return new Set([meta.forked_from_id, meta.history_base?.thread_id, meta.source?.subagent?.thread_spawn?.parent_thread_id]
      .filter((id): id is string => typeof id === 'string' && id !== record.id));
  } finally {
    await handle.close();
  }
}

async function nativeThreads(codexHome: string): Promise<NativeThread[]> {
  try {
    const home = await realpath(codexHome);
    const candidates = (await readdir(home, { withFileTypes: true }))
      .filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
      .map(entry => ({ name: entry.name, version: Number(entry.name.match(/\d+/)![0]) }))
      .sort((a, b) => b.version - a.version);
    const candidate = candidates[0];
    if (!candidate) throw invalidHistory();
    const database = new DatabaseSync(path.join(home, candidate.name), { readOnly: true });
    let rows: ThreadRecord[];
    try {
      rows = database.prepare('SELECT id, cwd, archived, rollout_path, creator_account_id FROM threads LIMIT 10001').all() as unknown as ThreadRecord[];
    } finally {
      database.close();
    }
    if (rows.length > 10000) throw invalidHistory();
    const result: NativeThread[] = [];
    for (const row of rows) {
      result.push({ id: row.id, cwd: row.cwd, archived: row.archived === 1, owner: row.creator_account_id, references: await references(home, row) });
    }
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalidHistory();
  }
}

/** Branch history can be absent from thread/list. Inspect native provenance read-only and leave deletion to Codex. */
export async function planThreadDeletion(codexHome: string, rootId: string): Promise<{
  preview: SessionDeletePlan;
  order: NativeThread[];
}> {
  const index = await nativeThreads(codexHome);
  const root = index.find(thread => thread.id === rootId);
  if (!root) throw new ApiError(404, 'thread_not_found');
  const owner = root.owner;
  const children = new Map<string, NativeThread[]>();
  for (const thread of index) {
    for (const parent of thread.references) {
      const related = children.get(parent) ?? [];
      related.push(thread);
      children.set(parent, related);
    }
  }
  const order: NativeThread[] = [];
  const visited = new Set<string>();
  const ancestors = new Set<string>();
  function visit(thread: NativeThread) {
    if (ancestors.has(thread.id)) throw invalidHistory();
    if (visited.has(thread.id)) return;
    if (visited.size >= maximumBranches + 1) throw new ApiError(409, 'bad_request', 'The deletion plan is too large.');
    if (owner && thread.owner && owner !== thread.owner) throw new ApiError(403, 'setting_not_allowed');
    visited.add(thread.id);
    ancestors.add(thread.id);
    const members = children.get(thread.id) ?? [];
    members.sort((a, b) => a.id.localeCompare(b.id));
    for (const child of members) visit(child);
    ancestors.delete(thread.id);
    order.push(thread);
  }
  visit(root);
  const branches = order.slice(0, -1);
  const token = createHash('sha256').update(JSON.stringify(order.map(({ id, archived }) => [id, archived]))).digest('hex');
  return { preview: { token, branches: branches.length, archivedBranches: branches.filter(thread => thread.archived).length }, order };
}
