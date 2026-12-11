import { randomUUID } from 'node:crypto';
import { HttpError } from './sessions.mjs';

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const ALLOWED_COLORS = new Set(['blue', 'green', 'amber', 'rose', 'violet', 'cyan']);

function sanitizeName(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid collection name');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) throw new HttpError(400, 'Invalid collection name');
  return trimmed;
}

function sanitizeProjectId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid project id');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) throw new HttpError(400, 'Invalid project id');
  return trimmed;
}

function sanitizeParentGroupId(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid parent group id');
  const trimmed = value.trim();
  if (!SAFE_ID.test(trimmed)) throw new HttpError(400, 'Invalid parent group id');
  return trimmed;
}

function sanitizeColor(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && ALLOWED_COLORS.has(value)) return value;
  return null;
}

function sanitizeIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new HttpError(400, 'Invalid session ids');
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 200))];
  if (!unique.length) throw new HttpError(400, 'Invalid session ids');
  return unique;
}

export class AgyCollectionStore {
  constructor(metadata) {
    this.metadata = metadata;
  }

  async #readMap() {
    const all = await this.metadata.all();
    const raw = all.get('folders');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  }

  #format(folders) {
    return Object.values(folders)
      .filter(f => f && typeof f.id === 'string' && typeof f.name === 'string' && Array.isArray(f.sessionIds))
      .map(f => ({
        id: f.id,
        name: f.name,
        projectId: typeof f.projectId === 'string' && f.projectId ? f.projectId : null,
        parentGroupId: typeof f.parentGroupId === 'string' && f.parentGroupId ? f.parentGroupId : null,
        color: typeof f.color === 'string' && ALLOWED_COLORS.has(f.color) ? f.color : null,
        createdAt: f.createdAt || 0,
        updatedAt: f.updatedAt || 0,
        sessionIds: [...new Set(f.sessionIds.filter(id => typeof id === 'string'))],
      }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.name.localeCompare(b.name));
  }

  async list() {
    return this.#format(await this.#readMap());
  }

  async mutate(body) {
    const action = body?.action;
    const folders = await this.#readMap();
    const now = Date.now();

    if (action === 'create') {
      const id = typeof body.id === 'string' && SAFE_ID.test(body.id) ? body.id : randomUUID();
      const name = sanitizeName(body.name);
      const projectId = sanitizeProjectId(body.projectId);
      let parentGroupId = sanitizeParentGroupId(body.parentGroupId);
      if (parentGroupId === id || (parentGroupId && folders[parentGroupId]?.parentGroupId)) {
        parentGroupId = null; // Enforce max 2 levels
      }
      const color = sanitizeColor(body.color);
      folders[id] = {
        id,
        name,
        ...(projectId ? { projectId } : {}),
        ...(parentGroupId ? { parentGroupId } : {}),
        ...(color ? { color } : {}),
        createdAt: folders[id]?.createdAt || now,
        updatedAt: now,
        sessionIds: Array.isArray(folders[id]?.sessionIds) ? folders[id].sessionIds : [],
      };
      await this.metadata.update('folders', folders);
      return { collections: this.#format(folders), folderId: id };
    }

    if (action === 'move') {
      const sessionIds = sanitizeIds(body.sessionIds);
      const id = typeof body.id === 'string' && SAFE_ID.test(body.id) ? body.id : randomUUID();
      const existing = folders[id];
      const name = existing ? existing.name : sanitizeName(body.name);
      const projectId = Object.hasOwn(body, 'projectId') ? sanitizeProjectId(body.projectId) : (existing?.projectId || null);
      let parentGroupId = Object.hasOwn(body, 'parentGroupId') ? sanitizeParentGroupId(body.parentGroupId) : (existing?.parentGroupId || null);
      if (parentGroupId === id || (parentGroupId && folders[parentGroupId]?.parentGroupId)) parentGroupId = null;
      const color = Object.hasOwn(body, 'color') ? sanitizeColor(body.color) : (existing?.color || null);
      const moving = new Set(sessionIds);
      for (const folder of Object.values(folders)) {
        if (!folder || folder.id === id) continue;
        folder.sessionIds = (folder.sessionIds || []).filter(sid => !moving.has(sid));
      }
      const prev = existing?.sessionIds || [];
      folders[id] = {
        id,
        name,
        ...(projectId ? { projectId } : {}),
        ...(parentGroupId ? { parentGroupId } : {}),
        ...(color ? { color } : {}),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        sessionIds: [...new Set([...prev, ...sessionIds])],
      };
      await this.metadata.update('folders', folders);
      return { collections: this.#format(folders), folderId: id };
    }

    if (action === 'rename') {
      const id = typeof body.id === 'string' ? body.id : '';
      if (!folders[id]) throw new HttpError(404, 'Collection not found');
      const next = { ...folders[id], name: sanitizeName(body.name), updatedAt: now };
      if (Object.hasOwn(body, 'color')) {
        const c = sanitizeColor(body.color);
        if (c) next.color = c;
        else delete next.color;
      }
      if (Object.hasOwn(body, 'projectId')) {
        const pid = sanitizeProjectId(body.projectId);
        if (pid) next.projectId = pid;
        else delete next.projectId;
      }
      if (Object.hasOwn(body, 'parentGroupId')) {
        const pgid = sanitizeParentGroupId(body.parentGroupId);
        const hasChildren = Object.values(folders).some(f => f && f.parentGroupId === id);
        if (pgid && pgid !== id && !hasChildren && !folders[pgid]?.parentGroupId) next.parentGroupId = pgid;
        else delete next.parentGroupId;
      }
      folders[id] = next;
      await this.metadata.update('folders', folders);
      return { collections: this.#format(folders), folderId: id };
    }

    if (action === 'remove-member') {
      const id = typeof body.id === 'string' ? body.id : '';
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      if (!folders[id]) throw new HttpError(404, 'Collection not found');
      folders[id] = {
        ...folders[id],
        sessionIds: (folders[id].sessionIds || []).filter(sid => sid !== sessionId),
        updatedAt: now,
      };
      await this.metadata.update('folders', folders);
      return { collections: this.#format(folders) };
    }

    if (action === 'dissolve') {
      const id = typeof body.id === 'string' ? body.id : '';
      if (!folders[id]) throw new HttpError(404, 'Collection not found');
      delete folders[id];
      // Promote any child subgroups back to level-1 groups safely
      for (const folder of Object.values(folders)) {
        if (folder && folder.parentGroupId === id) {
          delete folder.parentGroupId;
          folder.updatedAt = now;
        }
      }
      // Replace the full folders map cleanly
      await this.metadata.replace?.('folders', folders);
      if (!this.metadata.replace) {
        // Fallback if replace isn't defined on metadata: write deleted tombstone
        folders[id] = null;
        await this.metadata.update('folders', folders);
      }
      return { collections: this.#format(folders) };
    }

    throw new HttpError(400, 'Unknown collection action');
  }

  async replaceMember(oldSessionId, newSessionId) {
    if (!oldSessionId || !newSessionId || oldSessionId === newSessionId) return false;
    const folders = await this.#readMap();
    let changed = false;
    const now = Date.now();
    for (const folder of Object.values(folders)) {
      if (!folder || !Array.isArray(folder.sessionIds)) continue;
      const idx = folder.sessionIds.indexOf(oldSessionId);
      if (idx < 0) continue;
      folder.sessionIds = folder.sessionIds.map(sid => (sid === oldSessionId ? newSessionId : sid));
      folder.updatedAt = now;
      changed = true;
    }
    if (changed) await this.metadata.update('folders', folders);
    return changed;
  }
}
