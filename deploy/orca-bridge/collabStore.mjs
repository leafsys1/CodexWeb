import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.COLLAB_DATA_DIR || '/state/codexweb/collab';
const STORE_FILE = path.join(DATA_DIR, 'tasks.json');

export const VALID_TASK_STATUSES = ['active', 'review', 'done', 'paused'];
export const VALID_WORKER_STATUSES = ['idle', 'running', 'review', 'done', 'failed', 'blocked'];
export const VALID_LOOP_STATES = ['idle', 'cli_active', 'waiting_dev', 'waiting_audit', 'paused', 'passed', 'blocked', 'max_rounds', 'error'];

export const DEFAULT_AUDIT_PROMPT = [
  '请作为严格、独立的对抗审计与验收专家，核查开发方本轮交付：',
  '1. 核对真实源码、实验原件、数值口径与独立复算，主动寻找逻辑漏洞、过拟合/作弊、边界遗漏、精度退化或未验证断言；',
  '2. 核查完成后，使用下方提供的 collab-task send --to dev 命令直接把裁定实时回传给开发方（审计期间开发方并行推进，无需等待其停止）；',
  '3. 发现阻断问题或待修复缺陷时使用 --verdict fix 并逐条列出证据与修改要求；',
  '4. 仅当全部核心指标与边界验证均无异议、可直接放行时使用 --verdict pass；遇必须由人工拍板或缺少外部权限/资源的硬阻塞时使用 --verdict blocked。',
].join('\n');

export const DEFAULT_FIX_PROMPT = [
  '请根据审计方实时回传的每一条问题逐项核实、修复代码或补齐真实实验证据；',
  '完成阶段整改与验证后，再次使用 collab-task send --to audit 命令主动送审，同时可继续推进下一项低冲突工作。',
].join('\n');

export function workerRoleRank(role) {
  const r = String(role || '').trim().toLowerCase();
  if (!r) return 50;
  if (r === 'framework' || r === 'framework_lead' || r.includes('框架')) return 10;
  if (r === 'dev' || r === 'developer' || r.includes('开发')) return 15;
  if (r === 'operator' || r === 'op' || r === 'explore' || r.includes('算子') || r.includes('探索') || r.includes('开荒')) return 20;
  if (r === 'relay' || r === 'refine' || r === 'gpt-relay' || r.includes('精修') || r.includes('接力')) return 30;
  if (r === 'auditor' || r === 'audit' || r === 'verifier' || r === 'verify' || r === 'review' || r.includes('验收') || r.includes('盲测') || r.includes('审计') || r.includes('对抗')) return 40;
  return 50;
}

export function sortWorkersStable(workers) {
  return [...(workers || [])].sort((a, b) => {
    const ra = workerRoleRank(a.role);
    const rb = workerRoleRank(b.role);
    if (ra !== rb) return ra - rb;
    const oa = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
    const ob = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
    if (oa !== ob) return oa - ob;
    return (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0);
  });
}

function parseOrder(val, fallback = null) {
  if (val === null || val === '') return null;
  if (val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function sanitizeFilePath(val) {
  if (val === null) return null;
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 1024);
}

function ensureStoreDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readAll() {
  ensureStoreDir();
  if (!fs.existsSync(STORE_FILE)) return [];
  const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
  if (!Array.isArray(parsed.tasks)) throw new Error('Invalid collaboration task store');
  return parsed.tasks;
}

function writeAll(tasks) {
  ensureStoreDir();
  const tmp = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, updatedAt: Date.now(), tasks }), { mode: 0o600, flush: true });
    fs.renameSync(tmp, STORE_FILE);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeWorker(w, now) {
  return {
    id: String(w.id).trim(),
    engine: w.engine,
    title: String(w.title || w.id).trim().slice(0, 140),
    role: String(w.role || '').trim().slice(0, 60),
    runId: w.runId ? String(w.runId).trim() : null,
    status: VALID_WORKER_STATUSES.includes(w.status) ? w.status : 'idle',
    summary: typeof w.summary === 'string' ? w.summary.trim().slice(0, 240) : '',
    order: parseOrder(w.order, null),
    addedAt: Number(w.addedAt) || now,
    updatedAt: Number(w.updatedAt) || now,
  };
}

export function resolveSafeMarkdownPath(workspaceRoot, cwd, explicitPath, fallbacks = []) {
  const rootAbs = path.resolve(workspaceRoot);
  const candidates = [];
  if (explicitPath && typeof explicitPath === 'string' && explicitPath.trim()) {
    const p = explicitPath.trim();
    if (path.isAbsolute(p)) {
      candidates.push(p);
    } else {
      if (cwd) candidates.push(path.resolve(cwd, p));
      candidates.push(path.resolve(rootAbs, p));
    }
  } else if (cwd && typeof cwd === 'string' && cwd.trim()) {
    for (const name of fallbacks) {
      candidates.push(path.resolve(cwd.trim(), name));
    }
  }
  for (const abs of candidates) {
    const resolved = path.resolve(abs);
    if (!/\.md$/i.test(resolved)) continue;
    if (resolved !== rootAbs && !resolved.startsWith(rootAbs + path.sep)) continue;
    try {
      const real = fs.realpathSync(resolved);
      if (real.startsWith(fs.realpathSync(rootAbs) + path.sep) && fs.statSync(real).isFile()) {
        return {
          abs: real,
          rel: path.relative(rootAbs, resolved).split(path.sep).join('/'),
        };
      }
    } catch { /* ignore */ }
  }
  return null;
}

function normalizeLoop(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const devEngine = raw.devEngine === 'codex' ? 'codex' : 'agy';
  const auditEngine = raw.auditEngine === 'agy' ? 'agy' : 'codex';
  const devSessionId = typeof raw.devSessionId === 'string' ? raw.devSessionId.trim() : '';
  const auditSessionId = typeof raw.auditSessionId === 'string' ? raw.auditSessionId.trim() : '';
  if (!devSessionId || !auditSessionId) return null;
  const maxRounds = Math.min(200, Math.max(1, Math.trunc(Number(raw.maxRounds) || 20)));
  const round = Math.min(maxRounds + 1, Math.max(1, Math.trunc(Number(raw.round) || 1)));
  const rawState = VALID_LOOP_STATES.includes(raw.state) ? raw.state : 'cli_active';
  // Migrate legacy polling states to bilateral CLI peer collaboration mode automatically
  const state = (rawState === 'waiting_dev' || rawState === 'waiting_audit' || rawState === 'idle')
    ? 'cli_active'
    : rawState;
  const history = Array.isArray(raw.history)
    ? raw.history
        .filter((h) => h && typeof h === 'object')
        .slice(-50)
        .map((h) => ({
          round: Math.max(1, Math.trunc(Number(h.round) || 1)),
          from: h.from === 'audit' ? 'audit' : (h.from === 'user' ? 'user' : 'dev'),
          to: ['audit', 'dev', 'done', 'blocked'].includes(h.to) ? h.to : 'audit',
          at: Number(h.at) || 0,
          snippet: typeof h.snippet === 'string' ? h.snippet.slice(0, 260) : '',
        }))
    : [];
  return {
    mode: 'cli_peer',
    enabled: false,
    devGoalMode: Boolean(raw.devGoalMode),
    state,
    devEngine,
    devSessionId,
    auditEngine,
    auditSessionId,
    round,
    maxRounds,
    auditPrompt: typeof raw.auditPrompt === 'string' && raw.auditPrompt.trim() ? raw.auditPrompt.trim().slice(0, 8000) : DEFAULT_AUDIT_PROMPT,
    fixPrompt: typeof raw.fixPrompt === 'string' && raw.fixPrompt.trim() ? raw.fixPrompt.trim().slice(0, 8000) : DEFAULT_FIX_PROMPT,
    passMarker: typeof raw.passMarker === 'string' && raw.passMarker.trim() ? raw.passMarker.trim().slice(0, 64) : '[AUDIT_PASS]',
    blockedMarker: typeof raw.blockedMarker === 'string' && raw.blockedMarker.trim() ? raw.blockedMarker.trim().slice(0, 64) : '[AUDIT_BLOCKED]',
    lastDevHash: typeof raw.lastDevHash === 'string' ? raw.lastDevHash.slice(0, 128) : '',
    lastAuditHash: typeof raw.lastAuditHash === 'string' ? raw.lastAuditHash.slice(0, 128) : '',
    lastRelayAt: typeof raw.lastRelayAt === 'number' && Number.isFinite(raw.lastRelayAt) ? raw.lastRelayAt : null,
    lastSummary: typeof raw.lastSummary === 'string' ? raw.lastSummary.slice(0, 300) : '',
    lastError: typeof raw.lastError === 'string' && raw.lastError.trim() ? raw.lastError.slice(0, 400) : null,
    history,
  };
}

export function enrichCollabTask(task, workspaceRoot) {
  if (!task) return null;
  const resultHit = workspaceRoot
    ? resolveSafeMarkdownPath(workspaceRoot, task.cwd, task.resultFile, ['result.md', 'results.md'])
    : null;
  const researchHit = workspaceRoot
    ? resolveSafeMarkdownPath(workspaceRoot, task.cwd, task.researchFile, ['research.md'])
    : null;
  return {
    ...task,
    resultFile: task.resultFile ?? null,
    researchFile: task.researchFile ?? null,
    effectiveResultFile: resultHit?.rel ?? null,
    effectiveResearchFile: researchHit?.rel ?? null,
    versionTag: typeof task.versionTag === 'string' ? task.versionTag : '',
    runLabel: typeof task.runLabel === 'string' ? task.runLabel : '',
    headline: typeof task.headline === 'string' ? task.headline : '',
    loop: normalizeLoop(task.loop),
    workers: sortWorkersStable(
      (task.workers || []).map((w) => ({
        ...w,
        status: VALID_WORKER_STATUSES.includes(w.status) ? w.status : 'idle',
        summary: typeof w.summary === 'string' ? w.summary : '',
        order: parseOrder(w.order, null),
        updatedAt: Number(w.updatedAt) || Number(w.addedAt) || Number(task.updatedAt) || 0,
      })),
    ),
  };
}

export function readCollabTaskDoc(task, workspaceRoot, kind) {
  if (!task) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  const hit = kind === 'research'
    ? resolveSafeMarkdownPath(workspaceRoot, task.cwd, task.researchFile, ['research.md'])
    : resolveSafeMarkdownPath(workspaceRoot, task.cwd, task.resultFile, ['result.md', 'results.md']);
  if (!hit) {
    throw Object.assign(new Error(`${kind} markdown file not found`), { status: 404, code: 'doc_not_found' });
  }
  const st = fs.statSync(hit.abs);
  const maxBytes = 512 * 1024;
  let text = fs.readFileSync(hit.abs, 'utf8');
  let truncated = false;
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    text = text.slice(0, maxBytes);
    truncated = true;
  }
  return {
    ok: true,
    kind: kind === 'research' ? 'research' : 'result',
    path: hit.rel,
    updatedAt: Math.round(st.mtimeMs),
    bytes: st.size,
    truncated,
    text,
  };
}

export function listCollabTasks(workspaceRoot = null) {
  const tasks = readAll();
  tasks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return tasks.map((t) => enrichCollabTask(t, workspaceRoot));
}

export function getCollabTask(taskId, workspaceRoot = null) {
  const found = readAll().find((t) => t.id === taskId) || null;
  return found ? enrichCollabTask(found, workspaceRoot) : null;
}

export function importBrowserTask(input, workspaceRoot) {
  if (!/^[a-f0-9-]{36}$/i.test(input.id)) {
    throw Object.assign(new Error('Invalid legacy task ID'), {status:400});
  }
  const existing = getCollabTask(input.id, workspaceRoot);
  if (existing) return existing;
  const loop = normalizeLoop(input.loop);
  if (loop) {
    loop.enabled = false;
    if (loop.state === 'cli_active') {
      loop.state = 'paused';
      loop.lastSummary = '已导入旧记录，请核对最近一次回复后恢复双向协作';
    }
  }
  return createCollabTask({ ...input, loop }, workspaceRoot, input.id);
}

export function createCollabTask(input, workspaceRoot = null, importedId = null) {
  const tasks = readAll();
  const now = Date.now();
  const title = String(input.title || '').trim().slice(0, 140) || '未命名协作任务';
  const leadEngine = input.leadEngine === 'codex' || input.leadEngine === 'agy' ? input.leadEngine : 'agy';
  const source = ['agy', 'codex', 'collab', 'cli'].includes(input.source) ? input.source : 'collab';
  const workers = Array.isArray(input.workers)
    ? sortWorkersStable(
        input.workers
          .filter((w) => w && w.id && ['codex', 'agy', 'orca'].includes(w.engine))
          .map((w) => normalizeWorker(w, now)),
      )
    : [];

  const task = {
    id: importedId || makeId('col'),
    title,
    goal: String(input.goal || '').trim().slice(0, 12000),
    cwd: String(input.cwd || '').trim(),
    projectName: String(input.projectName || '').trim().slice(0, 120),
    source,
    leadEngine,
    leadSessionId: input.leadSessionId ? String(input.leadSessionId).trim() : null,
    status: VALID_TASK_STATUSES.includes(input.status) ? input.status : 'active',
    note: String(input.note || '').trim().slice(0, 2000),
    resultFile: sanitizeFilePath(input.resultFile) ?? null,
    researchFile: sanitizeFilePath(input.researchFile) ?? null,
    versionTag: typeof input.versionTag === 'string' ? input.versionTag.trim().slice(0, 60) : '',
    runLabel: typeof input.runLabel === 'string' ? input.runLabel.trim().slice(0, 60) : '',
    headline: typeof input.headline === 'string' ? input.headline.trim().slice(0, 200) : '',
    loop: normalizeLoop(input.loop),
    workers,
    createdAt: now,
    updatedAt: now,
  };

  tasks.unshift(task);
  writeAll(tasks);
  return enrichCollabTask(task, workspaceRoot);
}

export function updateCollabTask(taskId, patch, workspaceRoot = null) {
  const tasks = readAll();
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  const cur = tasks[idx];
  const next = { ...cur, updatedAt: Date.now() };
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = patch.title.trim().slice(0, 140);
  if (typeof patch.goal === 'string') next.goal = patch.goal.trim().slice(0, 12000);
  if (typeof patch.cwd === 'string' && patch.cwd.trim()) next.cwd = patch.cwd.trim();
  if (typeof patch.projectName === 'string') next.projectName = patch.projectName.trim().slice(0, 120);
  if (patch.leadEngine === 'codex' || patch.leadEngine === 'agy') next.leadEngine = patch.leadEngine;
  if (typeof patch.leadSessionId === 'string') next.leadSessionId = patch.leadSessionId.trim() || null;
  if (VALID_TASK_STATUSES.includes(patch.status)) next.status = patch.status;
  if (typeof patch.note === 'string') next.note = patch.note.trim().slice(0, 2000);
  if (patch.resultFile !== undefined) next.resultFile = sanitizeFilePath(patch.resultFile) ?? null;
  if (patch.researchFile !== undefined) next.researchFile = sanitizeFilePath(patch.researchFile) ?? null;
  if (typeof patch.versionTag === 'string') next.versionTag = patch.versionTag.trim().slice(0, 60);
  if (typeof patch.runLabel === 'string') next.runLabel = patch.runLabel.trim().slice(0, 60);
  if (typeof patch.headline === 'string') next.headline = patch.headline.trim().slice(0, 200);
  if (patch.loop !== undefined) next.loop = patch.loop === null ? null : normalizeLoop(patch.loop);
  if (next.loop?.enabled && ['paused', 'done'].includes(next.status)) {
    next.loop = { ...next.loop, enabled: false, state: 'paused' };
  }
  tasks[idx] = next;
  writeAll(tasks);
  return enrichCollabTask(next, workspaceRoot);
}

export function mutateCollabTask(taskId, mutator, workspaceRoot = null) {
  const tasks = readAll();
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  const cur = tasks[idx];
  const draft = mutator(cur);
  if (!draft) return enrichCollabTask(cur, workspaceRoot);
  const next = {
    ...draft,
    loop: normalizeLoop(draft.loop),
    workers: sortWorkersStable(draft.workers || []),
    updatedAt: Date.now(),
  };
  tasks[idx] = next;
  writeAll(tasks);
  return enrichCollabTask(next, workspaceRoot);
}

export function addCollabWorker(taskId, worker, workspaceRoot = null) {
  const tasks = readAll();
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  const engine = worker?.engine;
  const id = String(worker?.id || '').trim();
  if (!id || !['codex', 'agy', 'orca'].includes(engine)) {
    throw Object.assign(new Error('Invalid worker engine or id'), { status: 400, code: 'invalid_param' });
  }
  const cur = tasks[idx];
  const existing = (cur.workers || []).find((w) => w.engine === engine && w.id === id);
  const now = Date.now();
  const entry = {
    id,
    engine,
    title: String(worker.title || existing?.title || id).trim().slice(0, 140),
    role: String(worker.role !== undefined ? worker.role : (existing?.role || '')).trim().slice(0, 60),
    runId: worker.runId !== undefined ? (worker.runId ? String(worker.runId).trim() : null) : (existing?.runId || null),
    status: VALID_WORKER_STATUSES.includes(worker.status) ? worker.status : (existing?.status || 'idle'),
    summary: typeof worker.summary === 'string' ? worker.summary.trim().slice(0, 240) : (existing?.summary || ''),
    order: parseOrder(worker.order, existing?.order ?? null),
    addedAt: existing?.addedAt || now,
    updatedAt: now,
  };
  const rest = (cur.workers || []).filter((w) => !(w.engine === engine && w.id === id));
  const next = {
    ...cur,
    workers: sortWorkersStable([...rest, entry]).slice(0, 60),
    updatedAt: now,
  };
  tasks[idx] = next;
  writeAll(tasks);
  return enrichCollabTask(next, workspaceRoot);
}

export function updateCollabWorker(taskId, engine, workerId, patch, workspaceRoot = null) {
  const tasks = readAll();
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  if (!['codex', 'agy', 'orca'].includes(engine) || !workerId) {
    throw Object.assign(new Error('Invalid worker engine or id'), { status: 400, code: 'invalid_param' });
  }
  const cur = tasks[idx];
  const wIdx = (cur.workers || []).findIndex((w) => w.engine === engine && w.id === workerId);
  if (wIdx < 0) {
    throw Object.assign(new Error('Collab worker not found'), { status: 404, code: 'worker_not_found' });
  }
  const prev = cur.workers[wIdx];
  const now = Date.now();
  const updated = {
    ...prev,
    title: typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim().slice(0, 140) : prev.title,
    role: typeof patch.role === 'string' ? patch.role.trim().slice(0, 60) : prev.role,
    runId: patch.runId !== undefined ? (patch.runId ? String(patch.runId).trim() : null) : (prev.runId || null),
    status: VALID_WORKER_STATUSES.includes(patch.status) ? patch.status : (prev.status || 'idle'),
    summary: typeof patch.summary === 'string' ? patch.summary.trim().slice(0, 240) : (prev.summary || ''),
    order: parseOrder(patch.order, prev.order ?? null),
    updatedAt: now,
  };
  const nextWorkers = cur.workers.slice();
  nextWorkers[wIdx] = updated;
  const next = {
    ...cur,
    workers: sortWorkersStable(nextWorkers),
    updatedAt: now,
  };
  tasks[idx] = next;
  writeAll(tasks);
  return enrichCollabTask(next, workspaceRoot);
}

export function removeCollabWorker(taskId, engine, workerId, workspaceRoot = null) {
  const tasks = readAll();
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  const cur = tasks[idx];
  const next = {
    ...cur,
    workers: (cur.workers || []).filter((w) => !(w.engine === engine && w.id === workerId)),
    updatedAt: Date.now(),
  };
  tasks[idx] = next;
  writeAll(tasks);
  return enrichCollabTask(next, workspaceRoot);
}

export function deleteCollabTask(taskId) {
  const tasks = readAll();
  const filtered = tasks.filter((t) => t.id !== taskId);
  if (filtered.length === tasks.length) {
    throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
  }
  writeAll(filtered);
  return true;
}

export function listLinkedCollabSessions() {
  const tasks = readAll();
  const agy = {};
  const codex = {};
  for (const task of tasks) {
    const base = {
      taskId: task.id,
      taskTitle: task.title,
      taskStatus: task.status || 'active',
      versionTag: task.versionTag || '',
      runLabel: task.runLabel || '',
    };
    if (task.leadSessionId) {
      const target = task.leadEngine === 'codex' ? codex : agy;
      if (!target[task.leadSessionId]) {
        target[task.leadSessionId] = { ...base, isLead: true, role: 'lead' };
      }
    }
    for (const w of task.workers || []) {
      if (w.engine !== 'agy' && w.engine !== 'codex') continue;
      const target = w.engine === 'codex' ? codex : agy;
      target[w.id] = {
        ...base,
        isLead: false,
        role: w.role || 'worker',
        workerStatus: w.status || 'idle',
      };
    }
  }
  return { ok: true, agy, codex };
}
