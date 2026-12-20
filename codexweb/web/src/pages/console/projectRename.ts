import type { ConsoleProject } from '../../../../shared/api.js';
import { ApiFailure, get, patch } from '../../api';

const OVERRIDES_KEY = 'codexweb.projectNameOverrides.v1';
const projectEvents = new EventTarget();
let syncingPending = false;

function readOverrides(): Record<string, string> {
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [id, name] of Object.entries(parsed)) {
      if (typeof id === 'string' && id && typeof name === 'string' && name.trim()) {
        out[id] = name.trim().slice(0, 120);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeOverrides(map: Record<string, string>) {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(OVERRIDES_KEY);
    else localStorage.setItem(OVERRIDES_KEY, JSON.stringify(map));
  } catch { /* ignore storage errors */ }
}

function setLocalOverride(id: string, name: string | null) {
  const map = readOverrides();
  if (name === null) {
    if (!(id in map)) return;
    delete map[id];
  } else {
    map[id] = name;
  }
  writeOverrides(map);
}

/**
 * Flush any pre-restart local rename overrides once the server supports PATCH /api/projects/:id.
 */
function flushPendingOverrides(projects: ConsoleProject[]) {
  if (syncingPending) return;
  const map = readOverrides();
  const entries = Object.entries(map);
  if (!entries.length) return;
  const byId = new Map(projects.map(p => [p.id, p]));
  syncingPending = true;
  void (async () => {
    try {
      for (const [id, name] of entries) {
        const current = byId.get(id);
        if (!current || current.name === name) {
          setLocalOverride(id, null);
          continue;
        }
        try {
          await patch<{ project: ConsoleProject }>(`/api/projects/${encodeURIComponent(id)}`, { name });
          setLocalOverride(id, null);
        } catch (err) {
          if (err instanceof ApiFailure && (err.status === 404 || err.status === 405)) {
            // Backend has not restarted yet; stop probing remaining entries until next load.
            break;
          }
        }
      }
    } finally {
      syncingPending = false;
    }
  })();
}

export function applyProjectNameOverrides(projects: ConsoleProject[]): ConsoleProject[] {
  const map = readOverrides();
  if (!Object.keys(map).length) return projects;
  flushPendingOverrides(projects);
  let changed = false;
  const next = projects.map(item => {
    const override = map[item.id];
    if (!override || override === item.name) return item;
    changed = true;
    return { ...item, name: override };
  });
  return changed ? next : projects;
}

export function clearProjectNameOverride(id: string) {
  setLocalOverride(id, null);
}

export function subscribeProjectRename(listener: (project: ConsoleProject) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<ConsoleProject>).detail;
    if (detail && typeof detail.id === 'string') listener(detail);
  };
  projectEvents.addEventListener('renamed', handler);
  return () => projectEvents.removeEventListener('renamed', handler);
}

/**
 * Rename a project's display name via PATCH /api/projects/:id.
 * If the running backend has not restarted yet to load the PATCH route (404/405),
 * verifies the project still exists and transparently persists a shared local override
 * so all 4 workspaces reflect the new name immediately and auto-sync after server restart.
 */
export async function renameProject(
  project: ConsoleProject,
  rawName: string,
): Promise<{ project: ConsoleProject; syncedServer: boolean }> {
  const name = rawName.trim().slice(0, 120);
  if (!name) throw new Error('Project name cannot be empty');
  try {
    const res = await patch<{ project: ConsoleProject }>(`/api/projects/${encodeURIComponent(project.id)}`, { name });
    setLocalOverride(project.id, null);
    const updated = res.project ?? { ...project, name };
    projectEvents.dispatchEvent(new CustomEvent<ConsoleProject>('renamed', { detail: updated }));
    return { project: updated, syncedServer: true };
  } catch (err) {
    if (err instanceof ApiFailure && (err.status === 404 || err.status === 405)) {
      const check = await get<{ projects: ConsoleProject[] }>('/api/projects').catch(() => null);
      if (check && check.projects.some(item => item.id === project.id)) {
        setLocalOverride(project.id, name);
        const updated: ConsoleProject = { ...project, name };
        projectEvents.dispatchEvent(new CustomEvent<ConsoleProject>('renamed', { detail: updated }));
        return { project: updated, syncedServer: false };
      }
    }
    throw err;
  }
}
