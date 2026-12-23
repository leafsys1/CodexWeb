import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ConsoleProject, ProjectDirectoryListing, ProjectSettings } from '../../../shared/api.js';
import { ApiError } from '../../lib/errors.js';
import { Workspace } from '../../services/workspace.js';
import type { AppDeps } from '../context.js';
import { ConsoleScope } from '../scope.js';

const rulesLimit = 128 * 1024;
const maxSkillFiles = 128;
const skillLimit = 16 * 1024 * 1024;
const projectParam = z.object({ id: z.string().uuid() });

function namespace(scope: ConsoleScope, ws: Workspace): string {
  return JSON.stringify([scope.full ? null : scope.key.id, ws.realRoot]);
}

function segments(value: string): string[] {
  if (/[\x00-\x1f\x7f]/.test(value) || value.startsWith('/') || path.isAbsolute(value))
    throw new ApiError(400, 'path_invalid');
  const result = Workspace.segments(value);
  if (!result.length || result.some(part => Buffer.byteLength(part) > 255))
    throw new ApiError(400, 'path_invalid');
  return result;
}

function skillName(value: string): string {
  if (segments(value).length !== 1 || value.includes('/') || value.startsWith('.'))
    throw new ApiError(400, 'path_invalid');
  return value;
}

// Directory identity is the registered relative path. Refuse symlinks rather than
// allowing a second spelling of one project or following a redirected project.
async function realDirectory(root: string, parts: string[], create: boolean): Promise<string> {
  let dir = root;
  for (const part of parts) {
    dir = path.join(dir, part);
    let stat = await fs.lstat(dir).catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (!stat && create) {
      await fs.mkdir(dir, { mode: 0o750 }).catch(err => { if (err.code !== 'EEXIST') throw err; });
      stat = await fs.lstat(dir);
    }
    if (!stat) throw new ApiError(404, 'file_not_found');
    if (stat.isSymbolicLink()) throw new ApiError(403, 'path_outside_workspace');
    if (!stat.isDirectory()) throw new ApiError(400, 'not_a_directory');
  }
  if (await fs.realpath(dir) !== dir) throw new ApiError(403, 'path_outside_workspace');
  return dir;
}

function findProject(deps: AppDeps, space: string, id: string) {
  const value = deps.db.get<ConsoleProject>('SELECT id, name, path FROM console_projects WHERE scope = ? AND id = ?', space, id);
  if (!value) throw new ApiError(404, 'not_found');
  return value;
}

/** Project hierarchy is derived from canonical registered directory paths, not a second index. */
function projectsInScope(deps: AppDeps, space: string): ConsoleProject[] {
  const rows = deps.db.all<ConsoleProject>('SELECT id, name, path FROM console_projects WHERE scope = ? ORDER BY created_at, id', space);
  const byPath = new Map(rows.map(project => [project.path, project]));
  return rows.map(project => {
    let folder = project.path;
    while (folder.includes('/')) {
      folder = folder.slice(0, folder.lastIndexOf('/'));
      const parent = byPath.get(folder);
      if (parent) return { ...project, parentId: parent.id };
    }
    return project;
  });
}

function projectAncestors(projects: ConsoleProject[], project: ConsoleProject): ConsoleProject[] {
  const result: ConsoleProject[] = [];
  const byId = new Map(projects.map(item => [item.id, item]));
  let parentId = project.parentId;
  while (parentId) {
    const parent = byId.get(parentId);
    if (!parent) break;
    result.unshift(parent);
    parentId = parent.parentId;
  }
  return result;
}

export async function projectFolder(deps: AppDeps, scope: ConsoleScope, id: string): Promise<string> {
  const ws = await scope.workspace();
  const project = findProject(deps, namespace(scope, ws), id);
  await realDirectory(ws.realRoot, segments(project.path), false);
  return path.join(ws.realRoot, project.path);
}

async function readRules(dir: string): Promise<Omit<ProjectSettings, 'skills'>> {
  const file = path.join(dir, 'AGENTS.md');
  const info = await fs.lstat(file).catch(err => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (!info) return { agents: '', revision: 'missing' };
  if (!info.isFile() || info.isSymbolicLink()) throw new ApiError(403, 'path_outside_workspace');
  if (info.size > rulesLimit) throw new ApiError(413, 'file_too_large');
  const handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.size > rulesLimit) throw new ApiError(413, 'file_too_large');
    const bytes = Buffer.alloc(rulesLimit + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > rulesLimit) throw new ApiError(413, 'file_too_large');
    const content = bytes.subarray(0, bytesRead);
    const agents = new TextDecoder('utf8', { fatal: true }).decode(content);
    return { agents, revision: crypto.createHash('sha256').update(content).digest('hex') };
  } finally {
    await handle.close();
  }
}

async function listSkills(dir: string): Promise<string[]> {
  let skills: string;
  try { skills = await realDirectory(dir, ['.agents', 'skills'], false); }
  catch (err) { if (err instanceof ApiError && err.status === 404) return []; throw err; }
  const entries = await fs.readdir(skills, { withFileTypes: true });
  const names = await Promise.all(entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(async e => {
    const rule = await fs.lstat(path.join(skills, e.name, 'SKILL.md')).catch(() => null);
    return rule?.isFile() ? e.name : null;
  }));
  return names.filter((name): name is string => name !== null).sort();
}

export function registerProjectRoutes(app: FastifyInstance, deps: AppDeps): void {
  const scopeOf = (req: Parameters<typeof ConsoleScope.of>[1]) => ConsoleScope.of(deps, req);
  async function locate(req: Parameters<typeof ConsoleScope.of>[1]) {
    const { id } = projectParam.parse(req.params);
    const scope = scopeOf(req);
    const ws = await scope.workspace();
    const project = findProject(deps, namespace(scope, ws), id);
    const dir = await realDirectory(ws.realRoot, segments(project.path), false);
    return { project, dir, ws, space: namespace(scope, ws) };
  }

  app.get('/api/projects', async req => {
    const scope = scopeOf(req);
    const ws = await scope.workspace();
    return { projects: projectsInScope(deps, namespace(scope, ws)), workspaceRoot: ws.realRoot };
  });

  app.get('/api/projects/directories', async (req): Promise<ProjectDirectoryListing> => {
    const { path: asked } = z.object({ path: z.string().max(1000).optional() }).strict().parse(req.query);
    const ws = await scopeOf(req).workspace();
    const parts = asked ? segments(asked) : [];
    const dir = await realDirectory(ws.realRoot, parts, false);
    const directories = (await fs.readdir(dir, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !/[\\\x00-\x1f\x7f]/.test(entry.name))
      .map(entry => ({ name: entry.name, path: [...parts, entry.name].join('/') }))
      .filter(entry => entry.path.length <= 1000)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { root: ws.realRoot, path: parts.join('/'), directories: directories.slice(0, 500), truncated: directories.length > 500 };
  });

  app.post('/api/projects', async req => {
    const body = z.object({
      name: z.string().trim().min(1).max(120),
      path: z.string().min(1).max(1000),
      mode: z.enum(['new', 'existing']).optional(),
      parentId: z.string().uuid().optional(),
    }).strict().parse(req.body);
    const scope = scopeOf(req);
    const ws = await scope.workspace();
    const parts = segments(body.path);
    const projectPath = parts.join('/');
    const space = namespace(scope, ws);
    const validateHierarchy = (registered: ConsoleProject[]) => {
      if (body.parentId) {
        const parent = registered.find(project => project.id === body.parentId);
        if (!parent) throw new ApiError(404, 'not_found');
        if (parent.parentId || parts.slice(0, -1).join('/') !== parent.path)
          throw new ApiError(400, 'bad_request', 'Choose a direct folder inside a top-level project.');
      }
      // New registrations support two levels. Old nested registrations remain
      // readable and can be reselected without changing identity.
      if (registered.some(project => project.path === projectPath)) return;
      const ancestors = registered.filter(project => projectPath.startsWith(project.path + '/'));
      const descendants = registered.filter(project => project.path.startsWith(projectPath + '/'));
      if (ancestors.length > 1 || (ancestors.length && descendants.length) ||
          descendants.some(child => descendants.some(other => child.path.startsWith(other.path + '/'))))
        throw new ApiError(400, 'bad_request', 'Projects support a main project and one subproject level.');
    };
    validateHierarchy(projectsInScope(deps, space));
    if (body.parentId) await realDirectory(ws.realRoot, parts.slice(0, -1), false);
    if (body.mode === 'new') {
      const parent = await realDirectory(ws.realRoot, parts.slice(0, -1), true);
      try {
        await fs.mkdir(path.join(parent, parts.at(-1)!), { mode: ws.opts.shared ? 0o770 : 0o750 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new ApiError(409, 'file_exists');
        throw err;
      }
    }
    await realDirectory(ws.realRoot, parts, body.mode === undefined);
    return deps.db.tx(() => {
      validateHierarchy(projectsInScope(deps, space));
      const existing = deps.db.get<ConsoleProject>('SELECT id, name, path FROM console_projects WHERE scope = ? AND path = ?', space, projectPath);
      if (existing) return { project: projectsInScope(deps, space).find(item => item.id === existing.id)! };
      const project = { id: crypto.randomUUID(), name: body.name, path: projectPath };
      deps.db.run('INSERT INTO console_projects(id, scope, path, name, created_at) VALUES (?, ?, ?, ?, ?)', project.id, space, project.path, project.name, Date.now());
      return { project: projectsInScope(deps, space).find(item => item.id === project.id)! };
    });
  });

  app.patch('/api/projects/:id', async req => {
    const { id } = projectParam.parse(req.params);
    const body = z.object({
      name: z.string().trim().min(1).max(120),
    }).strict().parse(req.body);
    const scope = scopeOf(req);
    const space = namespace(scope, await scope.workspace());
    const project = deps.db.tx(() => {
      findProject(deps, space, id);
      deps.db.run('UPDATE console_projects SET name = ? WHERE scope = ? AND id = ?', body.name, space, id);
      return projectsInScope(deps, space).find(item => item.id === id)!;
    });
    return { project };
  });

  app.delete('/api/projects/:id', async req => {
    const { id } = projectParam.parse(req.params);
    const scope = scopeOf(req);
    const space = namespace(scope, await scope.workspace());
    deps.db.tx(() => {
      findProject(deps, space, id);
      deps.db.run('DELETE FROM console_projects WHERE scope = ? AND id = ?', space, id);
    });
    return { ok: true };
  });

  app.get('/api/projects/:id/settings', async req => {
    const { dir, project, ws, space } = await locate(req);
    const [rules, skills] = await Promise.all([readRules(dir), listSkills(dir)]);
    const projects = projectsInScope(deps, space);
    const current = projects.find(item => item.id === project.id)!;
    const inherited = await Promise.all(projectAncestors(projects, current).map(async parent => {
      const folder = await realDirectory(ws.realRoot, segments(parent.path), false);
      const [parentRules, parentSkills] = await Promise.all([readRules(folder), listSkills(folder)]);
      return { project: parent, agents: parentRules.agents, skills: parentSkills };
    }));
    return { ...rules, skills, ...(inherited.length ? { inherited } : {}) };
  });

  const updating = new Set<string>();
  app.put('/api/projects/:id/agents', async req => {
    const body = z.object({ text: z.string().max(rulesLimit), revision: z.string().regex(/^(missing|[a-f0-9]{64})$/) }).strict().parse(req.body);
    if (Buffer.byteLength(body.text) > rulesLimit) throw new ApiError(413, 'file_too_large');
    const { project, dir, ws } = await locate(req);
    if (updating.has(dir)) throw new ApiError(409, 'file_exists');
    updating.add(dir);
    const temp = path.join(dir, '.agents-md-' + crypto.randomUUID());
    try {
      if ((await readRules(dir)).revision !== body.revision)
        throw new ApiError(409, 'file_exists', 'AGENTS.md changed. Reload the project settings first.');
      await fs.writeFile(temp, body.text, { flag: 'wx', mode: ws.opts.shared ? 0o660 : 0o640 });
      await realDirectory(ws.realRoot, segments(project.path), false);
      if ((await readRules(dir)).revision !== body.revision)
        throw new ApiError(409, 'file_exists', 'AGENTS.md changed. Reload the project settings first.');
      if (body.revision === 'missing') await fs.link(temp, path.join(dir, 'AGENTS.md'));
      else await fs.rename(temp, path.join(dir, 'AGENTS.md'));
      return readRules(dir);
    } finally {
      updating.delete(dir);
      await fs.unlink(temp).catch(() => undefined);
    }
  });

  app.delete('/api/projects/:id/skills/:name', async req => {
    const { project, dir, ws } = await locate(req);
    const { name } = z.object({ name: z.string().min(1).max(120) }).parse(req.params);
    const target = await realDirectory(dir, ['.agents', 'skills', skillName(name)], false);
    const entry = await fs.lstat(path.join(target, 'SKILL.md')).catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (!entry?.isFile()) throw new ApiError(404, 'file_not_found');
    const recoveryRoot = await realDirectory(dir, ['.agents', '.removed-skills'], true);
    const recovery = await fs.mkdtemp(path.join(recoveryRoot, 'copy-'));
    try {
      await realDirectory(ws.realRoot, [...segments(project.path), '.agents', 'skills', name], false);
      await fs.rename(target, path.join(recovery, name));
    } catch (err) {
      await fs.rmdir(recovery).catch(() => undefined);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new ApiError(404, 'file_not_found');
      throw err;
    }
    return { ok: true };
  });

  app.post('/api/projects/:id/skills', async req => {
    const { project, dir, ws } = await locate(req);
    if (!req.isMultipart()) throw new ApiError(400, 'bad_request');
    const parent = await realDirectory(dir, ['.agents'], true);
    const skillRoot = await realDirectory(parent, ['skills'], true);
    const staging = await fs.mkdtemp(path.join(parent, '.skill-upload-'));
    let manifest: { name: string; files: string[] } | null = null;
    let count = 0;
    let bytes = 0;
    try {
      for await (const part of req.parts({ limits: { files: maxSkillFiles, parts: maxSkillFiles + 1, fields: 1, fieldSize: 128 * 1024, fileSize: skillLimit + 1 } })) {
        if (part.type === 'field') {
          if (manifest || count || part.fieldname !== 'manifest' || typeof part.value !== 'string' || part.valueTruncated) throw new ApiError(400, 'bad_request');
          let data: unknown;
          try { data = JSON.parse(part.value); } catch { throw new ApiError(400, 'bad_request'); }
          manifest = z.object({ name: z.string().min(1).max(120), files: z.array(z.string().max(1000)).min(1).max(maxSkillFiles) }).strict().parse(data);
          skillName(manifest.name);
          manifest.files = manifest.files.map(file => segments(file).join('/'));
          if (new Set(manifest.files).size !== manifest.files.length || !manifest.files.includes('SKILL.md'))
            throw new ApiError(400, 'bad_request', 'Select one skill folder containing SKILL.md.');
          if (await fs.lstat(path.join(skillRoot, manifest.name)).catch(err => { if (err.code !== 'ENOENT') throw err; return null; }))
            throw new ApiError(409, 'file_exists');
          continue;
        }
        if (!manifest || part.fieldname !== 'file' || count >= manifest.files.length) {
          part.file.resume();
          throw new ApiError(400, 'bad_request');
        }
        const parts = segments(manifest.files[count++]!);
        const dest = await realDirectory(staging, parts.slice(0, -1), true);
        const output = await fs.open(path.join(dest, parts.at(-1)!), 'wx', 0o640);
        try {
          for await (const chunk of part.file) {
            bytes += chunk.length;
            if (bytes > skillLimit || part.file.truncated) throw new ApiError(413, 'file_too_large');
            await output.writeFile(chunk);
          }
          if (part.file.truncated) throw new ApiError(413, 'file_too_large');
        } finally { await output.close(); }
      }
      if (!manifest || count !== manifest.files.length) throw new ApiError(400, 'bad_request');
      // Keep the bundle private while staging and publish it as a complete folder.
      await realDirectory(ws.realRoot, [...segments(project.path), '.agents', 'skills'], false);
      const target = path.join(skillRoot, manifest.name);
      try { await fs.mkdir(target, { mode: 0o700 }); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new ApiError(409, 'file_exists');
        throw err;
      }
      try {
        await fs.chmod(staging, 0o750);
        await fs.rename(staging, target);
      } catch (err) {
        await fs.rmdir(target).catch(() => undefined);
        throw err;
      }
      return { name: manifest.name, files: count };
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  });
}
