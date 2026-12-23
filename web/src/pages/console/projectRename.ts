import type { ConsoleProject } from '../../../../shared/api.js';
import { patch } from '../../api';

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
        if (!current) continue;
        if (current.name === name) {
          setLocalOverride(id, null);
          continue;
        }
        try {
          await patch<{ project: ConsoleProject }>(`/api/projects/${encodeURIComponent(id)}`, { name });
          setLocalOverride(id, null);
        } catch (err) {
          // Retry the original browser-only rename on a later project read.
          break;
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

export async function renameProject(
  project: ConsoleProject,
  rawName: string,
): Promise<{ project: ConsoleProject; syncedServer: boolean }> {
  const name = rawName.trim().slice(0, 120);
  if (!name) throw new Error('Project name cannot be empty');
  const result = await patch<{ project: ConsoleProject }>('/api/projects/' + encodeURIComponent(project.id), { name });
  setLocalOverride(project.id, null);
  projectEvents.dispatchEvent(new CustomEvent<ConsoleProject>('renamed', { detail: result.project }));
  return { project: result.project, syncedServer: true };
}
