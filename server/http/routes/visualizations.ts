import path from 'node:path';
import fs from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { splitInlineVisualizations } from '../../../shared/inlineVisualization.js';
import { ApiError } from '../../lib/errors.js';
import { Workspace } from '../../services/workspace.js';
import { ConsoleScope } from '../scope.js';
import type { AppDeps } from '../context.js';
import { VISUALIZATION_CSP, visualizationDocument } from '../visualizationFrame.js';

const MAX_BYTES = 1024 * 1024;
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);
function threadVisualizationDirectory(codexHome: string, threadId: string | null): string | null {
  if (!threadId || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(threadId)) return null;
  const millis = Number.parseInt(threadId.replace(/-/g, '').slice(0, 12), 16);
  if (!Number.isFinite(millis)) return null;
  const date = new Date(millis);
  if (!Number.isFinite(date.getTime())) return null;
  return path.join(codexHome, 'visualizations', ...date.toISOString().slice(0,10).split('-'), threadId);
}

async function readBoundFragment(deps: AppDeps, scope: ConsoleScope, sessionId: string, reference: string): Promise<string> {
  const session = scope.session(sessionId);
  const scoped = await scope.workspace();
  const cwd = await fs.realpath(session.cwd).catch(() => null);
  if (!cwd || !scoped.contains(cwd)) throw new ApiError(404, 'file_not_found');
  const nativeDir = threadVisualizationDirectory(deps.bridge.codexHome, session.thread_id);
  const candidates = path.isAbsolute(reference) ? [path.resolve(reference)] :
    [...(nativeDir && path.basename(reference) === reference ? [path.join(nativeDir,reference)] : []), path.resolve(cwd,reference)];
  for (const candidate of candidates) {
    if (path.extname(candidate).toLowerCase() !== '.html') continue;
    let root: string | null = null;
    if (inside(cwd, candidate)) root = cwd;
    else if (nativeDir && path.dirname(candidate) === nativeDir) {
      const nativeRoot = await fs.realpath(path.join(deps.bridge.codexHome,'visualizations')).catch(() => null);
      const realDir = await fs.realpath(nativeDir).catch(() => null);
      if (nativeRoot && realDir && inside(nativeRoot,realDir) && path.basename(realDir) === session.thread_id) root = realDir;
    }
    if (!root) continue;
    const real = await fs.realpath(candidate).catch(() => null);
    if (!real || !inside(root,real) || path.extname(real).toLowerCase() !== '.html') continue;
    const workspace = new Workspace(root);
    workspace.realRoot = root; // Existing canonical directory; never create runtime directories here.
    const relative = workspace.relOf(real);
    if (!relative) continue;
    const file = await workspace.openForRead(relative);
    try {
      if (file.size <= 0 || file.size > MAX_BYTES) throw new ApiError(400, 'bad_request', 'visualization exceeds size limit');
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const {bytesRead}=await file.handle.read(buffer,length,buffer.length-length,length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_BYTES) throw new ApiError(400,'bad_request','visualization exceeds size limit');
      return buffer.subarray(0,length).toString('utf8');
    } finally { await file.handle.close(); }
  }
  throw new ApiError(404,'file_not_found');
}

export function registerVisualizationRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/api/sessions/:id/visualization', async (req, reply) => {
    const {id} = z.object({id:z.string().min(1).max(100)}).parse(req.params);
    const {item,index} = z.object({item:z.string().min(1).max(200),index:z.coerce.number().int().min(0).max(31)}).parse(req.query);
    const scope = ConsoleScope.of(deps,req);
    scope.session(id);
    const entry=deps.db.get<{data:string}>("SELECT data FROM transcript WHERE session_id=? AND item_id=? AND kind='agentMessage' ORDER BY id DESC LIMIT 1",id,item);
    if (!entry) throw new ApiError(404,'file_not_found');
    const record=JSON.parse(entry.data) as {item?:{text?:string}};
    const references=splitInlineVisualizations(record.item?.text ?? '').flatMap(part=>part.reference?[part.reference]:[]);
    const ref=references[index];
    if (!ref) throw new ApiError(404,'file_not_found');
    const fragment=await readBoundFragment(deps,scope,id,ref.path);
    return reply.header('Content-Security-Policy',VISUALIZATION_CSP).header('Cache-Control','no-store').type('text/html; charset=utf-8').send(visualizationDocument(fragment));
  });
}
