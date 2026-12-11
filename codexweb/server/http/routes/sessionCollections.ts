import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MAX_SESSION_SELECTION, type SessionCollection } from '../../../shared/api.js';
import { ApiError } from '../../lib/errors.js';
import type { SessionRow } from '../../services/sessions.js';
import type { AppDeps } from '../context.js';
import { ConsoleScope } from '../scope.js';

const param = z.object({ id: z.string().uuid() });
const nameSchema = z.string().trim().min(1).max(120);
const idsSchema = z.array(z.string().min(1).max(100)).min(1).max(MAX_SESSION_SELECTION);

export function registerSessionCollectionRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db } = deps;
  async function context(req: FastifyRequest) {
    const scope = ConsoleScope.of(deps, req);
    const workspace = await scope.workspace();
    const space = JSON.stringify([scope.full ? null : scope.key.id, workspace.realRoot]);
    return { space, scope };
  }

  function collections(space: string, scope: ConsoleScope): SessionCollection[] {
    const folders = db.all<{ id: string; name: string }>(
      'SELECT id, name FROM session_collections WHERE scope = ? ORDER BY created_at, id', space,
    ).map((row): SessionCollection => ({ ...row, sessions: [] }));
    const byId = new Map(folders.map(folder => [folder.id, folder]));
    const members = db.all<SessionRow & { collection_id: string }>(
      `SELECT s.*, m.collection_id FROM session_collection_members m JOIN sessions s ON s.id = m.session_id
        WHERE m.scope = ? AND s.side_chat_parent_id IS NULL ORDER BY s.updated_at DESC, s.id`, space,
    );
    for (const member of members) {
      if (scope.visible(member)) byId.get(member.collection_id)?.sessions.push(scope.info(member));
    }
    return folders;
  }

  function folder(space: string, id: string) {
    return db.get<{ id: string; name: string }>('SELECT id, name FROM session_collections WHERE scope = ? AND id = ?', space, id);
  }

  function checkName(space: string, name: string, id: string) {
    if (db.get('SELECT id FROM session_collections WHERE scope = ? AND name = ? AND id != ?', space, name, id)) {
      throw new ApiError(409, 'collection_name_exists');
    }
  }

  app.get('/api/session-collections', async req => {
    const { space, scope } = await context(req);
    return { collections: collections(space, scope) };
  });

  app.put('/api/session-collections/:id/members', async req => {
    const { id } = param.parse(req.params);
    const { name, sessionIds } = z.object({ name: nameSchema.optional(), sessionIds: idsSchema }).strict().parse(req.body);
    const { space, scope } = await context(req);
    db.tx(() => {
      const targets = [...new Set(sessionIds)].map(sessionId => scope.actSession(sessionId));
      if (targets.some(session => session.side_chat_parent_id !== null)) throw new ApiError(400, 'bad_request');
      const existing = folder(space, id);
      if (name !== undefined) {
        if (existing && existing.name !== name) throw new ApiError(409, 'collection_name_exists');
        if (!existing) {
          checkName(space, name, id);
          db.run('INSERT INTO session_collections (id, scope, name, created_at) VALUES (?, ?, ?, ?)', id, space, name, Date.now());
        }
      } else if (!existing) {
        throw new ApiError(404, 'not_found');
      }
      for (const session of targets) {
        db.run(
          `INSERT INTO session_collection_members (scope, session_id, collection_id) VALUES (?, ?, ?)
           ON CONFLICT(scope, session_id) DO UPDATE SET collection_id = excluded.collection_id`,
          space, session.id, id,
        );
      }
    });
    return { collections: collections(space, scope) };
  });

  app.patch('/api/session-collections/:id', async req => {
    const { id } = param.parse(req.params);
    const { name } = z.object({ name: nameSchema }).strict().parse(req.body);
    const { space, scope } = await context(req);
    db.tx(() => {
      if (!folder(space, id)) throw new ApiError(404, 'not_found');
      checkName(space, name, id);
      db.run('UPDATE session_collections SET name = ? WHERE scope = ? AND id = ?', name, space, id);
    });
    return { collections: collections(space, scope) };
  });

  app.delete('/api/session-collections/:id', async req => {
    const { id } = param.parse(req.params);
    const { space, scope } = await context(req);
    db.run('DELETE FROM session_collections WHERE scope = ? AND id = ?', space, id);
    return { collections: collections(space, scope) };
  });

  app.delete('/api/session-collections/:id/members/:sessionId', async req => {
    const { id, sessionId } = param.extend({ sessionId: z.string().min(1).max(100) }).parse(req.params);
    const { space, scope } = await context(req);
    scope.actSession(sessionId);
    db.run('DELETE FROM session_collection_members WHERE scope = ? AND session_id = ? AND collection_id = ?', space, sessionId, id);
    return { collections: collections(space, scope) };
  });
}
