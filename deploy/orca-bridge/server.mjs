#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readProgressDoc, scanWorkspaceProgress } from './progress.mjs';
import { createLoopEngine } from './loopEngine.mjs';
import {
  addCollabWorker,
  createCollabTask,
  importBrowserTask,
  deleteCollabTask,
  getCollabTask,
  listCollabTasks,
  listLinkedCollabSessions,
  readCollabTaskDoc,
  removeCollabWorker,
  updateCollabTask,
  updateCollabWorker,
} from './collabStore.mjs';

const HOST = process.env.ORCA_BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.ORCA_BRIDGE_PORT || 4099);
const ORCA_BIN = process.env.ORCA_BIN || 'orca-ide';
const ORCA_DATA_DIR = process.env.ORCA_DATA_DIR || '/state/codexweb/orca';
const WORKSPACE_ROOT = path.resolve(process.env.ORCA_WORKSPACE_ROOT || '/workspace');
const GATEWAY_KEY_FILE = process.env.ORCA_GATEWAY_KEY_FILE || '/state/codexweb/orca/gateway.key';
const GATEWAY_HEADER = 'x-codexweb-orca-gateway';
const ALLOWED_AGENTS = new Set(['antigravity', 'codex', 'dsh', 'claude']);
const loopEngine = createLoopEngine({ workspaceRoot: WORKSPACE_ROOT });

function readGatewayKey() {
  try {
    const stat = fs.statSync(GATEWAY_KEY_FILE);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 512) return null;
    const val = fs.readFileSync(GATEWAY_KEY_FILE, 'utf8').trim();
    return /^[A-Za-z0-9_-]{32,256}$/.test(val) ? val : null;
  } catch {
    return null;
  }
}

function verifyGateway(req) {
  const expected = readGatewayKey();
  if (!expected) return false;
  const provided = String(req.headers[GATEWAY_HEADER] || '').trim();
  if (!provided || provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  } catch {
    return false;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function runOrca(args, { stdin = null, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ORCA_BIN, args, {
      cwd: WORKSPACE_ROOT,
      env: {
        ...process.env,
        ORCA_DATA_DIR,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGTERM');
        reject(Object.assign(new Error(`orca-ide timed out after ${timeoutMs}ms`), { status: 504 }));
      }
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(Object.assign(new Error(err.message), { status: 502 }));
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      let parsed = null;
      const trimmed = stdout.trim();
      if (trimmed) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const lines = trimmed.split('\n').filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i--) {
            try {
              parsed = JSON.parse(lines[i]);
              break;
            } catch { /* keep scanning */ }
          }
        }
      }
      resolve({ code, stdout: trimmed, stderr: stderr.trim(), json: parsed });
    });

    if (stdin !== null) {
      child.stdin.write(String(stdin));
    }
    child.stdin.end();
  });
}

function extractResult(res, fallbackErr = 'Orca command failed') {
  if (res.json && res.json.ok === true) return res.json.result ?? res.json;
  const msg = res.json?.error?.message || res.stderr || res.stdout || fallbackErr;
  const code = res.json?.error?.code || 'orca_error';
  throw Object.assign(new Error(msg), { status: res.code === 0 ? 500 : 400, code, details: res.json?.error || null });
}

function slugifyProjectId(absPath) {
  const rel = path.relative(WORKSPACE_ROOT, absPath) || path.basename(absPath);
  const hash = crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 8);
  const clean = rel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'workspace';
  return `folder:${clean}-${hash}`;
}

function resolveWorkspaceDir(inputPath) {
  const raw = String(inputPath || '').trim();
  const abs = raw
    ? (path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(WORKSPACE_ROOT, raw))
    : WORKSPACE_ROOT;
  if (abs !== WORKSPACE_ROOT && !abs.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw Object.assign(new Error('Path must be inside workspace root'), { status: 400, code: 'path_outside_workspace' });
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory() || fs.realpathSync(abs) !== abs) {
    throw Object.assign(new Error('Directory does not exist'), { status: 404, code: 'dir_not_found' });
  }
  return abs;
}

function sanitizeId(raw, label = 'id') {
  const value = String(raw || '').trim();
  if (!value || !/^[A-Za-z0-9._:@/-]{1,160}$/.test(value)) {
    throw Object.assign(new Error(`Invalid ${label}`), { status: 400, code: 'invalid_param' });
  }
  return value;
}

async function handleRequest(req, res) {
  if (!verifyGateway(req)) {
    return sendJson(res, 401, { error: { code: 'unauthorized', message: 'Invalid gateway key' } });
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method || 'GET';

  try {
    if (method === 'GET' && pathname === '/api/health') {
      const statusRes = await runOrca(['status', '--json'], { timeoutMs: 8000 });
      const data = statusRes.json?.result || {};
      const ready = data.runtime?.state === 'ready' && data.graph?.state === 'ready';
      return sendJson(res, ready ? 200 : 503, {
        ok: ready,
        bridge: 'orca-web-bridge',
        appVersion: data.runtime?.appVersion || null,
        runtimeState: data.runtime?.state || 'unknown',
        graphState: data.graph?.state || 'unknown',
        pid: data.app?.pid || null,
      });
    }

    if (method === 'GET' && pathname === '/api/progress') {
      const force = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, scanWorkspaceProgress(WORKSPACE_ROOT, { force }));
    }

    if (method === 'GET' && pathname === '/api/progress/doc') {
      const docPath = url.searchParams.get('path') || '';
      return sendJson(res, 200, readProgressDoc(WORKSPACE_ROOT, docPath));
    }

    // ---- Collaboration Hub Persistent Tasks ----
    if (method === 'GET' && pathname === '/api/collab/linked-sessions') {
      return sendJson(res, 200, listLinkedCollabSessions());
    }

    if (method === 'GET' && pathname === '/api/collab/tasks') {
      return sendJson(res, 200, { ok: true, tasks: listCollabTasks(WORKSPACE_ROOT) });
    }

    if (method === 'POST' && pathname === '/api/collab/import') {
      const body = await readBody(req);
      return sendJson(res, 200, { ok: true, task: importBrowserTask(body, WORKSPACE_ROOT) });
    }

    if (method === 'POST' && pathname === '/api/collab/tasks') {
      const body = await readBody(req);
      const task = createCollabTask({ ...body, loop: null }, WORKSPACE_ROOT);
      return sendJson(res, 201, { ok: true, task });
    }

    const collabTaskDocMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/doc$/);
    if (method === 'GET' && collabTaskDocMatch) {
      const taskId = sanitizeId(decodeURIComponent(collabTaskDocMatch[1]), 'taskId');
      const kind = url.searchParams.get('kind') === 'research' ? 'research' : 'result';
      const task = getCollabTask(taskId, WORKSPACE_ROOT);
      return sendJson(res, 200, readCollabTaskDoc(task, WORKSPACE_ROOT, kind));
    }

    const collabTaskSendMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/send$/);
    if (collabTaskSendMatch && method === 'POST') {
      const taskId = sanitizeId(decodeURIComponent(collabTaskSendMatch[1]), 'taskId');
      const body = await readBody(req);
      const result = await loopEngine.sendPeerMessage(taskId, body);
      return sendJson(res, 200, { ok: true, ...result });
    }

    const collabTaskGoalMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/goal$/);
    if (collabTaskGoalMatch && (method === 'POST' || method === 'PATCH')) {
      const taskId = sanitizeId(decodeURIComponent(collabTaskGoalMatch[1]), 'taskId');
      const body = await readBody(req);
      const result = await loopEngine.updateTaskGoal(taskId, body);
      return sendJson(res, 200, { ok: true, ...result });
    }

    const collabTaskLoopMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/loop$/);
    if (collabTaskLoopMatch) {
      const taskId = sanitizeId(decodeURIComponent(collabTaskLoopMatch[1]), 'taskId');
      if (method === 'POST') {
        const body = await readBody(req);
        const task = await loopEngine.configureLoop(taskId, body);
        return sendJson(res, 200, { ok: true, task });
      }
      if (method === 'PATCH') {
        const body = await readBody(req);
        const task = await loopEngine.controlLoop(taskId, body);
        return sendJson(res, 200, { ok: true, task });
      }
      if (method === 'DELETE') {
        const task = await loopEngine.controlLoop(taskId, { action: 'stop' });
        return sendJson(res, 200, { ok: true, task });
      }
    }

    const collabTaskMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)$/);
    if (collabTaskMatch) {
      const taskId = sanitizeId(decodeURIComponent(collabTaskMatch[1]), 'taskId');
      if (method === 'GET') {
        const task = getCollabTask(taskId, WORKSPACE_ROOT);
        if (!task) return sendJson(res, 404, { error: { code: 'not_found', message: 'Collab task not found' } });
        return sendJson(res, 200, { ok: true, task });
      }
      if (method === 'PATCH' || method === 'POST') {
        const body = await readBody(req);
        return sendJson(res, 200, { ok: true, task: updateCollabTask(taskId, { ...body, loop: undefined }, WORKSPACE_ROOT) });
      }
      if (method === 'DELETE') {
        deleteCollabTask(taskId);
        return sendJson(res, 200, { ok: true });
      }
    }

    const collabWorkerMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/workers$/);
    if (method === 'POST' && collabWorkerMatch) {
      const taskId = sanitizeId(decodeURIComponent(collabWorkerMatch[1]), 'taskId');
      const body = await readBody(req);
      return sendJson(res, 200, { ok: true, task: addCollabWorker(taskId, body, WORKSPACE_ROOT) });
    }

    const collabWorkerItemMatch = pathname.match(/^\/api\/collab\/tasks\/([^/]+)\/workers\/(codex|agy|orca)\/([^/]+)$/);
    if (collabWorkerItemMatch) {
      const taskId = sanitizeId(decodeURIComponent(collabWorkerItemMatch[1]), 'taskId');
      const engine = collabWorkerItemMatch[2];
      const workerId = sanitizeId(decodeURIComponent(collabWorkerItemMatch[3]), 'workerId');
      if (method === 'PATCH' || method === 'POST') {
        const body = await readBody(req);
        return sendJson(res, 200, { ok: true, task: updateCollabWorker(taskId, engine, workerId, body, WORKSPACE_ROOT) });
      }
      if (method === 'DELETE') {
        return sendJson(res, 200, { ok: true, task: removeCollabWorker(taskId, engine, workerId, WORKSPACE_ROOT) });
      }
    }

    if (method === 'GET' && pathname === '/api/status') {
      const [statusRes, hostRes] = await Promise.all([
        runOrca(['status', '--json'], { timeoutMs: 10000 }),
        runOrca(['host', 'list', '--json'], { timeoutMs: 10000 }),
      ]);
      const st = statusRes.json?.result || {};
      const hosts = hostRes.json?.result?.hosts || [];
      return sendJson(res, 200, {
        ok: true,
        bridge: 'orca-web-bridge',
        workspaceRoot: WORKSPACE_ROOT,
        appVersion: st.runtime?.appVersion || null,
        runtimeState: st.runtime?.state || 'unknown',
        graphState: st.graph?.state || 'unknown',
        reachable: Boolean(st.runtime?.reachable),
        pid: st.app?.pid || null,
        runtimeId: st.runtime?.runtimeId || null,
        hosts,
        supportedAgents: ['antigravity', 'codex', 'dsh'],
      });
    }

    if (method === 'GET' && pathname === '/api/projects') {
      const [projRes, setupRes, wtRes] = await Promise.all([
        runOrca(['project', 'list', '--json'], { timeoutMs: 12000 }),
        runOrca(['project', 'setups', '--json'], { timeoutMs: 12000 }),
        runOrca(['worktree', 'list', '--json'], { timeoutMs: 12000 }),
      ]);
      return sendJson(res, 200, {
        ok: true,
        projects: projRes.json?.result?.projects || [],
        setups: setupRes.json?.result?.setups || [],
        worktrees: wtRes.json?.result?.worktrees || [],
      });
    }

    if (method === 'POST' && pathname === '/api/projects/import') {
      const body = await readBody(req);
      const absPath = resolveWorkspaceDir(body.path);
      const isGit = fs.existsSync(path.join(absPath, '.git'));
      const kind = body.kind === 'git' || body.kind === 'folder' ? body.kind : (isGit ? 'git' : 'folder');
      const projectId = body.projectId ? sanitizeId(body.projectId, 'projectId') : slugifyProjectId(absPath);
      const displayName = String(body.displayName || path.basename(absPath)).trim().slice(0, 120);
      const args = [
        'project', 'setup-existing-folder',
        '--project', projectId,
        '--host', 'local',
        '--path', absPath,
        '--kind', kind,
        '--display-name', displayName,
        '--json',
      ];
      const out = await runOrca(args, { timeoutMs: 25000 });
      const result = extractResult(out, 'Failed to import project into Orca');
      return sendJson(res, 200, { ok: true, result, projectId, path: absPath, kind, displayName });
    }

    if (method === 'GET' && pathname === '/api/runs') {
      const [runsRes, workersRes] = await Promise.all([
        runOrca(['orchestration', 'run-list', '--json'], { timeoutMs: 12000 }),
        runOrca(['orchestration', 'worker-list', '--json'], { timeoutMs: 12000 }),
      ]);
      return sendJson(res, 200, {
        ok: true,
        runs: runsRes.json?.result?.runs || [],
        workers: workersRes.json?.result?.workers || [],
      });
    }

    if (method === 'POST' && pathname === '/api/runs') {
      const body = await readBody(req);
      const objective = String(body.objective || '').trim();
      if (!objective) {
        return sendJson(res, 400, { error: { code: 'missing_objective', message: 'objective is required' } });
      }
      const args = ['orchestration', 'run-create', '--objective', objective.slice(0, 4000), '--json', '--full'];
      const out = await runOrca(args, { timeoutMs: 15000 });
      const result = extractResult(out, 'Failed to create Orca run');
      return sendJson(res, 201, { ok: true, result });
    }

    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (method === 'GET' && runMatch) {
      const runId = sanitizeId(decodeURIComponent(runMatch[1]), 'runId');
      const [showRes, tasksRes, workersRes, inboxRes] = await Promise.all([
        runOrca(['orchestration', 'run-show', '--id', runId, '--json', '--full'], { timeoutMs: 12000 }),
        runOrca(['orchestration', 'task-list', '--run', runId, '--json', '--full'], { timeoutMs: 12000 }),
        runOrca(['orchestration', 'worker-list', '--run', runId, '--json', '--full'], { timeoutMs: 12000 }),
        runOrca(['orchestration', 'inbox', '--run', runId, '--limit', '80', '--json', '--full'], { timeoutMs: 12000 }),
      ]);
      return sendJson(res, 200, {
        ok: true,
        run: showRes.json?.result || null,
        tasks: tasksRes.json?.result?.tasks || [],
        workers: workersRes.json?.result?.workers || [],
        messages: inboxRes.json?.result?.messages || [],
      });
    }

    const runTasksMatch = pathname.match(/^\/api\/runs\/([^/]+)\/tasks$/);
    if (method === 'POST' && runTasksMatch) {
      const runId = sanitizeId(decodeURIComponent(runTasksMatch[1]), 'runId');
      const body = await readBody(req);
      const spec = String(body.spec || '').trim();
      if (!spec) {
        return sendJson(res, 400, { error: { code: 'missing_spec', message: 'spec is required' } });
      }
      const args = ['orchestration', 'task-create', '--run', runId, '--spec-file', '-', '--json', '--full'];
      if (body.title) args.push('--task-title', String(body.title).trim().slice(0, 140));
      if (body.displayName) args.push('--display-name', String(body.displayName).trim().slice(0, 120));
      if (body.parent) args.push('--parent', sanitizeId(body.parent, 'parent'));
      if (Array.isArray(body.deps) && body.deps.length > 0) {
        args.push('--deps', JSON.stringify(body.deps.map((d) => sanitizeId(d, 'dep'))));
      }
      const out = await runOrca(args, { stdin: spec, timeoutMs: 20000 });
      const result = extractResult(out, 'Failed to create Orca task');
      return sendJson(res, 201, { ok: true, result });
    }

    const runWorkersMatch = pathname.match(/^\/api\/runs\/([^/]+)\/workers$/);
    if (method === 'POST' && runWorkersMatch) {
      const runId = sanitizeId(decodeURIComponent(runWorkersMatch[1]), 'runId');
      const body = await readBody(req);
      const agent = String(body.agent || 'antigravity').trim().toLowerCase();
      if (!ALLOWED_AGENTS.has(agent)) {
        return sendJson(res, 400, { error: { code: 'invalid_agent', message: `Unsupported agent: ${agent}` } });
      }
      const spec = String(body.spec || '').trim();
      const taskId = body.taskId ? sanitizeId(body.taskId, 'taskId') : null;
      if (!spec && !taskId) {
        return sendJson(res, 400, { error: { code: 'missing_spec', message: 'spec or taskId is required' } });
      }
      const args = ['orchestration', 'worker-start', '--run', runId, '--agent', agent, '--json'];
      if (taskId) {
        args.push('--task', taskId);
      } else {
        args.push('--spec-file', '-');
        if (body.taskTitle) args.push('--task-title', String(body.taskTitle).trim().slice(0, 140));
      }
      if (body.displayName) args.push('--display-name', String(body.displayName).trim().slice(0, 120));
      if (body.worktree) args.push('--worktree', String(body.worktree).trim());
      if (body.repo) args.push('--repo', String(body.repo).trim());
      if (body.baseBranch) args.push('--base-branch', String(body.baseBranch).trim());
      if (body.name) args.push('--name', String(body.name).trim().slice(0, 80));
      if (body.setup && ['run', 'skip', 'inherit'].includes(String(body.setup))) {
        args.push('--setup', String(body.setup));
      }
      if (body.model) {
        args.push('--model', String(body.model).trim());
        if (body.effort) args.push('--effort', String(body.effort).trim());
      }
      if (body.keepOpen) args.push('--keep-open');
      const out = await runOrca(args, { stdin: taskId ? null : spec, timeoutMs: 60000 });
      const result = extractResult(out, 'Failed to start Orca worker');
      return sendJson(res, 201, { ok: true, result });
    }

    const workerMatch = pathname.match(/^\/api\/workers\/([^/]+)$/);
    if (method === 'GET' && workerMatch) {
      const dispatchId = sanitizeId(decodeURIComponent(workerMatch[1]), 'dispatchId');
      const limit = Math.min(300, Math.max(20, Number(url.searchParams.get('limit') || 120)));
      const [showRes, readRes] = await Promise.all([
        runOrca(['orchestration', 'worker-show', '--dispatch', dispatchId, '--json', '--full'], { timeoutMs: 12000 }),
        runOrca(['orchestration', 'worker-read', '--dispatch', dispatchId, '--source', 'auto', '--limit', String(limit), '--json'], { timeoutMs: 15000 }),
      ]);
      return sendJson(res, 200, {
        ok: true,
        worker: showRes.json?.result || null,
        output: readRes.json?.result || null,
        outputError: readRes.json?.ok === false ? readRes.json.error : null,
      });
    }

    const workerActionMatch = pathname.match(/^\/api\/workers\/([^/]+)\/(send|stop|release)$/);
    if (method === 'POST' && workerActionMatch) {
      const dispatchId = sanitizeId(decodeURIComponent(workerActionMatch[1]), 'dispatchId');
      const action = workerActionMatch[2];
      if (action === 'stop') {
        const out = await runOrca(['orchestration', 'worker-stop', '--dispatch', dispatchId, '--json'], { timeoutMs: 25000 });
        return sendJson(res, 200, { ok: true, result: extractResult(out, 'Failed to stop worker') });
      }
      if (action === 'release') {
        const out = await runOrca(['orchestration', 'worker-release', '--dispatch', dispatchId, '--json'], { timeoutMs: 25000 });
        return sendJson(res, 200, { ok: true, result: extractResult(out, 'Failed to release worker') });
      }
      const body = await readBody(req);
      const text = String(body.body || '').trim();
      if (!text) {
        return sendJson(res, 400, { error: { code: 'missing_body', message: 'body is required' } });
      }
      const args = ['orchestration', 'send', '--to', `dispatch:${dispatchId}`, '--body-file', '-', '--json'];
      if (body.subject) args.push('--subject', String(body.subject).trim().slice(0, 140));
      if (body.interrupt) args.push('--interrupt');
      const out = await runOrca(args, { stdin: text, timeoutMs: 20000 });
      return sendJson(res, 200, { ok: true, result: extractResult(out, 'Failed to send message to worker') });
    }

    return sendJson(res, 404, { error: { code: 'not_found', message: `Unknown route: ${method} ${pathname}` } });
  } catch (err) {
    const status = Number(err?.status) || 500;
    return sendJson(res, status, {
      error: {
        code: err?.code || 'bridge_error',
        message: err?.message || 'Internal error',
        details: err?.details || undefined,
      },
    });
  }
}

const server = http.createServer((req, res) => {
  void handleRequest(req, res);
});

server.listen(PORT, HOST, () => {
  loopEngine.start();
  console.log(`[orca-web-bridge] listening on http://${HOST}:${PORT}`);
});
