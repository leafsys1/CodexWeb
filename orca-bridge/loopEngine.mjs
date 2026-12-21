import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {
  DEFAULT_AUDIT_PROMPT,
  DEFAULT_FIX_PROMPT,
  getCollabTask,
  listCollabTasks,
  mutateCollabTask,
} from './collabStore.mjs';

const AGY_API_BASE = process.env.AGY_LOCAL_API || 'http://127.0.0.1:3999/api';
const AGY_PUBLIC_ORIGIN = (process.env.AGYWEB_ORIGIN || (process.env.CC_PUBLIC_ORIGIN || 'http://127.0.0.1:8787')).replace(/\/+$/, '');
const AGY_KEY_FILE = process.env.AGY_GATEWAY_KEY_FILE || '/state/codexweb/agy/gateway.key';
const ORCA_GATEWAY_KEY_FILE = process.env.ORCA_GATEWAY_KEY_FILE || process.env.CC_ORCA_GATEWAY_FILE || '/state/codexweb/orca/gateway.key';
const ORCA_GATEWAY_HEADER = 'x-codexweb-orca-gateway';
const CODEX_LOCAL_ORIGIN = (process.env.CODEX_LOCAL_ORIGIN || `http://127.0.0.1:${process.env.CC_PORT || 8787}`).replace(/\/+$/, '');
const CODEX_SESSION_CONFIG = process.env.CODEX_SESSION_CONFIG || '/state/codexweb/session-input/config.json';
const MAX_RELAY_CHARS = 60_000;
const MAX_GOAL_RELAY_CHARS = 12_000;

export function textHash(text) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean).digest('hex');
}

export function extractLatestAgyText(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const parts = [];
  for (let i = lastUserIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role === 'assistant' && typeof m.text === 'string' && m.text.trim()) {
      parts.push(m.text.trim());
    }
  }
  return parts.join('\n\n').trim();
}

export function extractLatestCodexText(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.kind === 'userMessage') {
      lastUserIdx = i;
      break;
    }
  }
  const parts = [];
  for (let i = lastUserIdx + 1; i < entries.length; i++) {
    const e = entries[i];
    if (e?.kind !== 'agentMessage') continue;
    const raw = e.data?.item?.text ?? e.data?.text ?? '';
    if (typeof raw === 'string' && raw.trim()) {
      parts.push(raw.trim());
    }
  }
  return parts.join('\n\n').trim();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasMarkerSignal(text, marker) {
  const cleanMarker = String(marker || '').trim();
  if (!cleanMarker || !text) return false;
  // Require the marker to stand alone on its own line (allowing optional markdown wrappers like **, `, >, -, *, #)
  // so explanatory sentences like "暂不能输出 [AUDIT_PASS]" never false-positive.
  const lineRe = new RegExp(`^\\s*(?:[-*>#]+\\s*)*(?:[*_\`]{1,3})?${escapeRegExp(cleanMarker)}(?:[*_\`]{1,3})?\\s*$`, 'im');
  return lineRe.test(text);
}

export function detectAuditVerdict(text, passMarker = '[AUDIT_PASS]', blockedMarker = '[AUDIT_BLOCKED]') {
  if (hasMarkerSignal(text, blockedMarker)) return 'blocked';
  if (hasMarkerSignal(text, passMarker)) return 'passed';
  return 'needs_fix';
}

function clipForRelay(text) {
  const clean = String(text || '').trim();
  if (clean.length <= MAX_RELAY_CHARS) return clean;
  return `${clean.slice(0, MAX_RELAY_CHARS)}\n\n…（输出过长，已保留前 ${MAX_RELAY_CHARS} 字符，完整记录请查看工作区文件或开发方原会话）`;
}

export function buildAuditHandoffMessage(loop, devOutput, taskGoal = '') {
  const devLabel = loop.devEngine === 'agy' ? 'Antigravity (Gemini)' : 'Codex (GPT)';
  const cleanGoal = String(taskGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS);
  const lines = [
    `【双核自动对抗审计 · 第 ${loop.round}/${loop.maxRounds} 轮 · 来自开发方 ${devLabel}】`,
    '',
    loop.auditPrompt || DEFAULT_AUDIT_PROMPT,
    '',
    `（自动闭环判定协议：若全部验收通过请单独一行输出 ${loop.passMarker}；若遇硬阻塞需人工决策请单独一行输出 ${loop.blockedMarker}；否则直接列出须整改的问题清单，系统将自动发回开发方修改。）`,
  ];
  if (cleanGoal) {
    lines.push('', '---', '### 当前开发任务目标（请以此最新目标为验收基准）', '', cleanGoal);
  }
  lines.push('', '---', '### 开发方本轮交付输出', '', clipForRelay(devOutput));
  return lines.join('\n');
}

export function buildFixHandoffMessage(loop, nextRound, auditOutput, taskGoal = '') {
  const auditLabel = loop.auditEngine === 'codex' ? 'Codex (GPT)' : 'Antigravity (Gemini)';
  const cleanGoal = String(taskGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS);
  const lines = [
    `【双核自动对抗整改 · 第 ${nextRound}/${loop.maxRounds} 轮 · 来自审计方 ${auditLabel}】`,
    '',
    loop.fixPrompt || DEFAULT_FIX_PROMPT,
  ];
  if (cleanGoal) {
    lines.push('', '---', '### 当前开发任务目标（最新权威目标）', '', cleanGoal);
  }
  lines.push('', '---', '### 审计方本轮对抗测试与审计意见', '', clipForRelay(auditOutput));
  return lines.join('\n');
}

export function buildGoalUpdateMessage(newGoal, round = null, maxRounds = null) {
  const header = round && maxRounds
    ? `【双核协作 · 第 ${round}/${maxRounds} 轮 · 开发任务目标已更新】`
    : '【双核协作 · 开发任务目标已更新】';
  return [
    header,
    '',
    '用户已中途更新本任务的开发目标，请立即以以下最新目标为准推进后续开发、验证与交付（如与此前目标有冲突，以本次更新为准）：',
    '',
    '---',
    String(newGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS),
  ].join('\n');
}

function makeSnippet(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

// ---- Local Gateway Clients (AGY & CodexWeb) ----

function createDefaultClients() {
  let codexCookie = null;
  let codexConfigCache = null;

  function readAgyKey() {
    const stat = fs.statSync(AGY_KEY_FILE);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new Error('AGY gateway key permissions invalid');
    }
    return fs.readFileSync(AGY_KEY_FILE, 'utf8').trim();
  }

  async function agyPost(route, body = {}) {
    const key = readAgyKey();
    const res = await fetch(`${AGY_API_BASE}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codexweb-agy-gateway': key,
        Origin: AGY_PUBLIC_ORIGIN,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || data?.error || `AGY HTTP ${res.status}`);
    }
    return data;
  }

  function readOrcaGatewayKey() {
    const stat = fs.statSync(ORCA_GATEWAY_KEY_FILE);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 512) {
      throw new Error('Orca gateway key permissions invalid');
    }
    const val = fs.readFileSync(ORCA_GATEWAY_KEY_FILE, 'utf8').trim();
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(val)) {
      throw new Error('Orca gateway key format invalid');
    }
    return val;
  }

  function loadCodexConfig() {
    if (codexConfigCache) return codexConfigCache;
    // If legacy session-input config exists on disk (e.g. standalone host with TLS), honor it;
    // otherwise authenticate directly to local CodexWeb loopback using the shared Orca gateway key.
    if (fs.existsSync(CODEX_SESSION_CONFIG)) {
      const raw = JSON.parse(fs.readFileSync(CODEX_SESSION_CONFIG, 'utf8'));
      const origin = new URL(raw.origin);
      const keyStat = fs.statSync(raw.keyFile);
      if (!keyStat.isFile() || (keyStat.mode & 0o077) !== 0) {
        throw new Error('Codex session key permissions invalid');
      }
      const secret = fs.readFileSync(raw.keyFile, 'utf8').trim();
      const ca = raw.caFile ? fs.readFileSync(raw.caFile) : undefined;
      codexConfigCache = { mode: 'session-input', origin, secret, ca };
      return codexConfigCache;
    }
    if (fs.existsSync(ORCA_GATEWAY_KEY_FILE)) {
      readOrcaGatewayKey();
      codexConfigCache = { mode: 'gateway', origin: new URL(CODEX_LOCAL_ORIGIN), secret: null, ca: undefined };
      return codexConfigCache;
    }
    throw new Error(`CodexWeb loopback auth unavailable (missing ${ORCA_GATEWAY_KEY_FILE} and ${CODEX_SESSION_CONFIG})`);
  }

  function codexRawRequest(method, route, body) {
    const cfg = loadCodexConfig();
    const { origin, ca } = cfg;
    const transport = origin.protocol === 'https:' ? https : http;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const extraAuth = cfg.mode === 'gateway'
      ? { [ORCA_GATEWAY_HEADER]: readOrcaGatewayKey() }
      : (codexCookie ? { Cookie: codexCookie } : {});
    return new Promise((resolve, reject) => {
      const req = transport.request(
        new URL(route, origin),
        {
          method,
          ca,
          headers: {
            Host: origin.host,
            Origin: origin.origin,
            'X-Codex-Console': '1',
            'User-Agent': 'collab-loop-engine',
            ...extraAuth,
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { raw += chunk; });
          res.on('error', reject);
          res.on('end', () => {
            let data = {};
            try { data = JSON.parse(raw || '{}'); } catch { /* ignore */ }
            if (route === '/api/auth/key' && res.statusCode >= 200 && res.statusCode < 300) {
              const found = (res.headers['set-cookie'] || [])
                .find((s) => /^(?:__Host-)?ccsess=/.test(s))
                ?.split(';')[0];
              if (found) codexCookie = found;
            }
            resolve({ status: res.statusCode || 500, data });
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(30_000, () => req.destroy(new Error('Codex request timed out')));
      req.end(payload);
    });
  }

  async function codexRequest(method, route, body, retried = false) {
    const cfg = loadCodexConfig();
    if (cfg.mode === 'session-input' && !codexCookie) {
      const auth = await codexRawRequest('POST', '/api/auth/key', { key: cfg.secret });
      if (auth.status < 200 || auth.status >= 300 || !codexCookie) {
        throw new Error(`Codex auth failed (${auth.status})`);
      }
    }
    const res = await codexRawRequest(method, route, body);
    if (res.status === 401 && !retried) {
      codexCookie = null;
      codexConfigCache = null;
      return codexRequest(method, route, body, true);
    }
    if (res.status < 200 || res.status >= 300) {
      const msg = res.data?.error?.detail || res.data?.error?.code || `Codex HTTP ${res.status}`;
      throw Object.assign(new Error(msg), { status: res.status, code: res.data?.error?.code });
    }
    return res.data;
  }

  return {
    async readSession(engine, sessionId) {
      if (engine === 'agy') {
        const snap = await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        return {
          loaded: Boolean(snap.loaded),
          running: Boolean(snap.busy || snap.loading),
          needsApproval: Array.isArray(snap.permissions) && snap.permissions.length > 0,
          error: typeof snap.error === 'string' && snap.error.trim() ? snap.error.trim() : null,
          latestText: extractLatestAgyText(snap.messages || []),
          title: snap.web?.title || snap.title || sessionId,
        };
      }
      if (engine === 'codex') {
        const [sessionRes, histRes, approvalsRes, goalRes] = await Promise.all([
          codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}`),
          codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}/history?limit=400`),
          codexRequest('GET', '/api/approvals').catch(() => ({ approvals: [] })),
          codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}/goal`).catch(() => ({ goal: null })),
        ]);
        const s = sessionRes.session || {};
        const approvals = Array.isArray(approvalsRes.approvals) ? approvalsRes.approvals : [];
        const needsApproval = approvals.some((a) => a.sessionId === sessionId);
        const goalStatus = goalRes?.goal?.status || null;
        return {
          loaded: true,
          running: Boolean(s.running),
          needsApproval,
          goalActive: goalStatus === 'active',
          goalStatus,
          error: null,
          latestText: extractLatestCodexText(histRes.entries || []),
          title: s.title || sessionId,
        };
      }
      throw new Error(`Unsupported loop engine: ${engine}`);
    },

    async sendMessage(engine, sessionId, text) {
      if (engine === 'agy') {
        await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        try {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            prompt: text,
            enqueue: false,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('409') || msg.toLowerCase().includes('busy') || msg.toLowerCase().includes('progress')) {
            await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
              prompt: text,
              enqueue: true,
            });
            return;
          }
          throw err;
        }
        return;
      }
      if (engine === 'codex') {
        try {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/turns`, { text });
        } catch (err) {
          if (err?.status === 409 || err?.code === 'turn_in_progress') {
            await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/queue`, { text });
            return;
          }
          throw err;
        }
        return;
      }
      throw new Error(`Unsupported loop engine: ${engine}`);
    },

    async sendGoalUpdate(engine, sessionId, text, newGoal) {
      if (engine === 'codex') {
        let goalSynced = false;
        try {
          const gRes = await codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}/goal`);
          if (gRes?.goal && gRes.goal.status && gRes.goal.status !== 'completed') {
            await codexRequest('PATCH', `/api/sessions/${encodeURIComponent(sessionId)}/goal`, {
              objective: String(newGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS),
            });
            goalSynced = true;
          }
        } catch {
          // Best-effort sync with native Codex Goal Mode; continue delivering prompt/steer.
        }
        const sessionRes = await codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}`).catch(() => ({ session: {} }));
        if (sessionRes?.session?.running) {
          try {
            await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/steer`, { text });
            return { delivery: 'steered', goalSynced };
          } catch {
            await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/queue`, { text });
            return { delivery: 'queued', goalSynced };
          }
        }
        try {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/turns`, { text });
          return { delivery: 'started', goalSynced };
        } catch (err) {
          if (err?.status === 409 || err?.code === 'turn_in_progress') {
            await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/queue`, { text });
            return { delivery: 'queued', goalSynced };
          }
          throw err;
        }
      }
      if (engine === 'agy') {
        await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        try {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            prompt: text,
            enqueue: false,
          });
          return { delivery: 'started', goalSynced: false };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('409') || msg.toLowerCase().includes('busy') || msg.toLowerCase().includes('progress')) {
            await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
              prompt: text,
              enqueue: true,
            });
            return { delivery: 'queued', goalSynced: false };
          }
          throw err;
        }
      }
      throw new Error(`Unsupported loop engine: ${engine}`);
    },
  };
}

function updateWorkerInList(workers, engine, id, patch) {
  const now = Date.now();
  return (workers || []).map((w) => (
    w.engine === engine && w.id === id
      ? { ...w, ...patch, updatedAt: now }
      : w
  ));
}

export function createLoopEngine({ workspaceRoot, clients = createDefaultClients(), pollIntervalMs = 4000 } = {}) {
  const inFlight = new Set();
  let timer = null;

  async function relayDevToAudit(taskId, task, devState) {
    const loop = task.loop;
    const hash = textHash(devState.latestText);
    const msg = buildAuditHandoffMessage(loop, devState.latestText, task.goal);
    await clients.sendMessage(loop.auditEngine, loop.auditSessionId, msg);
    const now = Date.now();
    return mutateCollabTask(taskId, (cur) => {
      if (!cur.loop) return null;
      const history = [
        ...(cur.loop.history || []),
        {
          round: cur.loop.round,
          from: 'dev',
          to: 'audit',
          at: now,
          snippet: makeSnippet(devState.latestText),
        },
      ].slice(-30);
      let workers = updateWorkerInList(cur.workers, cur.loop.devEngine, cur.loop.devSessionId, {
        status: 'done',
        summary: `第 ${cur.loop.round} 轮开发完成，已交审计`,
      });
      workers = updateWorkerInList(workers, cur.loop.auditEngine, cur.loop.auditSessionId, {
        status: 'running',
        summary: `第 ${cur.loop.round} 轮对抗审计中`,
      });
      return {
        ...cur,
        status: 'active',
        workers,
        loop: {
          ...cur.loop,
          enabled: true,
          state: 'waiting_audit',
          lastDevHash: hash,
          lastRelayAt: now,
          lastError: null,
          lastSummary: `第 ${cur.loop.round}/${cur.loop.maxRounds} 轮 · 已自动转交审计方，等待审计结论`,
          history,
        },
      };
    }, workspaceRoot);
  }

  async function relayAuditDecision(taskId, task, auditState, { forceSend = false } = {}) {
    const loop = task.loop;
    const hash = textHash(auditState.latestText);
    const verdict = detectAuditVerdict(auditState.latestText, loop.passMarker, loop.blockedMarker);
    const now = Date.now();

    if (verdict === 'passed' && !forceSend) {
      return mutateCollabTask(taskId, (cur) => {
        if (!cur.loop) return null;
        const history = [
          ...(cur.loop.history || []),
          { round: cur.loop.round, from: 'audit', to: 'done', at: now, snippet: makeSnippet(auditState.latestText) },
        ].slice(-30);
        let workers = updateWorkerInList(cur.workers, cur.loop.auditEngine, cur.loop.auditSessionId, {
          status: 'done',
          summary: `第 ${cur.loop.round} 轮验收通过 (${cur.loop.passMarker})`,
        });
        workers = updateWorkerInList(workers, cur.loop.devEngine, cur.loop.devSessionId, { status: 'done' });
        return {
          ...cur,
          status: 'done',
          workers,
          loop: {
            ...cur.loop,
            enabled: false,
            state: 'passed',
            lastAuditHash: hash,
            lastRelayAt: now,
            lastError: null,
            lastSummary: `第 ${cur.loop.round}/${cur.loop.maxRounds} 轮 · 审计通过（${cur.loop.passMarker}），自动闭环完成`,
            history,
          },
        };
      }, workspaceRoot);
    }

    if (verdict === 'blocked' && !forceSend) {
      return mutateCollabTask(taskId, (cur) => {
        if (!cur.loop) return null;
        const history = [
          ...(cur.loop.history || []),
          { round: cur.loop.round, from: 'audit', to: 'blocked', at: now, snippet: makeSnippet(auditState.latestText) },
        ].slice(-30);
        const workers = updateWorkerInList(cur.workers, cur.loop.auditEngine, cur.loop.auditSessionId, {
          status: 'blocked',
          summary: `第 ${cur.loop.round} 轮遇阻塞 (${cur.loop.blockedMarker})`,
        });
        return {
          ...cur,
          status: 'review',
          workers,
          loop: {
            ...cur.loop,
            enabled: false,
            state: 'blocked',
            lastAuditHash: hash,
            lastRelayAt: now,
            lastError: null,
            lastSummary: `第 ${cur.loop.round}/${cur.loop.maxRounds} 轮 · 审计标记阻塞（${cur.loop.blockedMarker}），请人工拍板`,
            history,
          },
        };
      }, workspaceRoot);
    }

    if (loop.round >= loop.maxRounds && !forceSend) {
      return mutateCollabTask(taskId, (cur) => {
        if (!cur.loop) return null;
        const workers = updateWorkerInList(cur.workers, cur.loop.auditEngine, cur.loop.auditSessionId, {
          status: 'review',
          summary: `第 ${cur.loop.round} 轮审计完成（达轮次上限）`,
        });
        return {
          ...cur,
          status: 'review',
          workers,
          loop: {
            ...cur.loop,
            enabled: false,
            state: 'max_rounds',
            lastAuditHash: hash,
            lastRelayAt: now,
            lastError: null,
            lastSummary: `已达最大轮次（${cur.loop.round}/${cur.loop.maxRounds}），可增加轮次后继续`,
          },
        };
      }, workspaceRoot);
    }

    const nextRound = loop.round + 1;
    const msg = buildFixHandoffMessage(loop, nextRound, auditState.latestText, task.goal);
    await clients.sendMessage(loop.devEngine, loop.devSessionId, msg);
    return mutateCollabTask(taskId, (cur) => {
      if (!cur.loop) return null;
      const history = [
        ...(cur.loop.history || []),
        { round: cur.loop.round, from: 'audit', to: 'dev', at: now, snippet: makeSnippet(auditState.latestText) },
      ].slice(-30);
      let workers = updateWorkerInList(cur.workers, cur.loop.auditEngine, cur.loop.auditSessionId, {
        status: 'review',
        summary: `第 ${cur.loop.round} 轮发现问题，已打回修改`,
      });
      workers = updateWorkerInList(workers, cur.loop.devEngine, cur.loop.devSessionId, {
        status: 'running',
        summary: `第 ${nextRound} 轮按审计意见整改中`,
      });
      return {
        ...cur,
        status: 'active',
        workers,
        loop: {
          ...cur.loop,
          enabled: true,
          round: nextRound,
          maxRounds: Math.max(cur.loop.maxRounds, nextRound),
          state: 'waiting_dev',
          lastAuditHash: hash,
          lastRelayAt: now,
          lastError: null,
          lastSummary: `第 ${nextRound}/${Math.max(cur.loop.maxRounds, nextRound)} 轮 · 已将审计问题发回开发方整改`,
          history,
        },
      };
    }, workspaceRoot);
  }

  async function tickTask(taskId) {
    if (inFlight.has(taskId)) return null;
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task?.loop || !task.loop.enabled) return task;
    if (task.loop.state !== 'waiting_dev' && task.loop.state !== 'waiting_audit') return task;

    inFlight.add(taskId);
    try {
      const loop = task.loop;
      if (loop.state === 'waiting_dev') {
        const dev = await clients.readSession(loop.devEngine, loop.devSessionId);
        if (dev.needsApproval) {
          return mutateCollabTask(taskId, (cur) => cur.loop ? ({
            ...cur,
            loop: { ...cur.loop, enabled: false, state: 'paused', lastSummary: '开发方等待审批，自动闭环已暂停' },
          }) : null, workspaceRoot);
        }
        if (dev.error) {
          return mutateCollabTask(taskId, (cur) => cur.loop ? ({
            ...cur,
            loop: { ...cur.loop, enabled: false, state: 'error', lastError: dev.error, lastSummary: '开发方运行出错，自动闭环已暂停' },
          }) : null, workspaceRoot);
        }
        if (!dev.loaded || dev.running) {
          const desiredSummary = dev.running && dev.goalActive
            ? `第 ${loop.round}/${loop.maxRounds} 轮 · 开发方目标模式运行中，待目标暂停或完成后自动转交审计`
            : (loop.lastError ? `第 ${loop.round}/${loop.maxRounds} 轮 · 等待开发方完成后自动转交审计` : loop.lastSummary);
          if (loop.lastError || desiredSummary !== loop.lastSummary) {
            return mutateCollabTask(taskId, (cur) => cur.loop ? ({
              ...cur,
              loop: { ...cur.loop, lastError: null, lastSummary: desiredSummary },
            }) : null, workspaceRoot);
          }
          return task;
        }
        const hash = textHash(dev.latestText);
        if (!hash || hash === loop.lastDevHash) return task;
        return await relayDevToAudit(taskId, task, dev);
      }

      if (loop.state === 'waiting_audit') {
        const audit = await clients.readSession(loop.auditEngine, loop.auditSessionId);
        if (audit.needsApproval) {
          return mutateCollabTask(taskId, (cur) => cur.loop ? ({
            ...cur,
            loop: { ...cur.loop, enabled: false, state: 'paused', lastSummary: '审计方等待审批，自动闭环已暂停' },
          }) : null, workspaceRoot);
        }
        if (audit.error) {
          return mutateCollabTask(taskId, (cur) => cur.loop ? ({
            ...cur,
            loop: { ...cur.loop, enabled: false, state: 'error', lastError: audit.error, lastSummary: '审计方运行出错，自动闭环已暂停' },
          }) : null, workspaceRoot);
        }
        if (!audit.loaded || audit.running) {
          if (loop.lastError) {
            return mutateCollabTask(taskId, (cur) => cur.loop ? ({
              ...cur,
              loop: { ...cur.loop, lastError: null },
            }) : null, workspaceRoot);
          }
          return task;
        }
        const hash = textHash(audit.latestText);
        if (!hash || hash === loop.lastAuditHash) return task;
        return await relayAuditDecision(taskId, task, audit);
      }
      return task;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        mutateCollabTask(taskId, (cur) => cur.loop ? ({
          ...cur,
          loop: { ...cur.loop, lastError: msg },
        }) : null, workspaceRoot);
      } catch { /* ignore */ }
      return null;
    } finally {
      inFlight.delete(taskId);
    }
  }

  async function configureLoop(taskId, opts) {
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task) {
      throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
    }
    const devEngine = opts.devEngine === 'codex' ? 'codex' : 'agy';
    const auditEngine = opts.auditEngine === 'agy' ? 'agy' : 'codex';
    const devSessionId = String(opts.devSessionId || '').trim();
    const auditSessionId = String(opts.auditSessionId || '').trim();
    if (!devSessionId || !auditSessionId) {
      throw Object.assign(new Error('devSessionId and auditSessionId are required'), { status: 400, code: 'invalid_param' });
    }
    if (devEngine === auditEngine && devSessionId === auditSessionId) {
      throw Object.assign(new Error('Developer and auditor sessions must be different'), { status: 400, code: 'invalid_param' });
    }

    const startPhase = ['waiting_dev', 'waiting_audit', 'relay_dev_now', 'relay_audit_now', 'paused'].includes(opts.startPhase)
      ? opts.startPhase
      : 'waiting_dev';
    const maxRounds = Math.min(200, Math.max(1, Math.trunc(Number(opts.maxRounds) || 5)));

    // Snapshot existing hashes safely so we don't accidentally re-forward stale turns when attaching mid-run
    const [devState, auditState] = await Promise.all([
      clients.readSession(devEngine, devSessionId).catch(() => null),
      clients.readSession(auditEngine, auditSessionId).catch(() => null),
    ]);

    const initialState = startPhase === 'paused'
      ? 'paused'
      : (startPhase === 'waiting_audit' || startPhase === 'relay_audit_now')
        ? 'waiting_audit'
        : 'waiting_dev';

    // When waiting_dev on a brand-new or running session, record any pre-existing stale dev text hash
    // so only the newly completed turn triggers relay. If dev is idle and user chose waiting_dev, keep
    // lastDevHash = '' only if it's a fresh launch; if attaching an already-idle session with text, snapshot
    // unless startPhase === 'relay_dev_now'.
    const lastDevHash = startPhase === 'relay_dev_now'
      ? ''
      : (devState?.latestText && (devState.running || opts.attachExisting) ? textHash(devState.latestText) : '');
    const lastAuditHash = startPhase === 'relay_audit_now'
      ? ''
      : (auditState?.latestText ? textHash(auditState.latestText) : '');

    let updated = mutateCollabTask(taskId, (cur) => {
      const workers = [...(cur.workers || [])];
      const ensureParticipant = (engine, id, defaultRole, fallbackTitle) => {
        if (cur.leadEngine === engine && cur.leadSessionId === id) return;
        if (workers.some((w) => w.engine === engine && w.id === id)) return;
        workers.push({
          id,
          engine,
          title: fallbackTitle || id,
          role: defaultRole,
          runId: null,
          status: 'idle',
          summary: '',
          order: defaultRole === 'auditor' ? 40 : 15,
          addedAt: Date.now(),
          updatedAt: Date.now(),
        });
      };
      ensureParticipant(devEngine, devSessionId, 'dev', devState?.title || '开发');
      ensureParticipant(auditEngine, auditSessionId, 'auditor', auditState?.title || '对抗审计');

      const summary = initialState === 'paused'
        ? '已绑定双核闭环（当前暂停）'
        : initialState === 'waiting_audit'
          ? `第 1/${maxRounds} 轮 · 等待审计方完成对抗测试`
          : `第 1/${maxRounds} 轮 · 等待开发方完成后自动转交审计`;

      return {
        ...cur,
        status: initialState === 'paused' ? cur.status : 'active',
        workers,
        loop: {
          enabled: initialState !== 'paused',
          state: initialState,
          devEngine,
          devSessionId,
          auditEngine,
          auditSessionId,
          round: 1,
          maxRounds,
          auditPrompt: typeof opts.auditPrompt === 'string' && opts.auditPrompt.trim() ? opts.auditPrompt.trim() : DEFAULT_AUDIT_PROMPT,
          fixPrompt: typeof opts.fixPrompt === 'string' && opts.fixPrompt.trim() ? opts.fixPrompt.trim() : DEFAULT_FIX_PROMPT,
          passMarker: typeof opts.passMarker === 'string' && opts.passMarker.trim() ? opts.passMarker.trim() : '[AUDIT_PASS]',
          blockedMarker: typeof opts.blockedMarker === 'string' && opts.blockedMarker.trim() ? opts.blockedMarker.trim() : '[AUDIT_BLOCKED]',
          lastDevHash,
          lastAuditHash,
          lastRelayAt: null,
          lastSummary: summary,
          lastError: null,
          history: cur.loop?.history || [],
        },
      };
    }, workspaceRoot);

    if (startPhase === 'relay_dev_now') {
      if (!devState?.latestText) {
        throw Object.assign(new Error('开发方会话目前还没有可转发的回复内容'), { status: 400, code: 'empty_output' });
      }
      updated = await relayDevToAudit(taskId, updated, devState);
    } else if (startPhase === 'relay_audit_now') {
      if (!auditState?.latestText) {
        throw Object.assign(new Error('审计方会话目前还没有可回传的审计内容'), { status: 400, code: 'empty_output' });
      }
      updated = await relayAuditDecision(taskId, updated, auditState, { forceSend: true });
    }
    return updated;
  }

  async function updateTaskGoal(taskId, body = {}) {
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task) {
      throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
    }
    if (typeof body.goal !== 'string') {
      throw Object.assign(new Error('goal must be a string'), { status: 400, code: 'invalid_param' });
    }
    const nextGoal = body.goal.trim().slice(0, MAX_GOAL_RELAY_CHARS);
    const syncToDev = Boolean(body.syncToDev);
    const targetEngine = task.loop?.devEngine || task.leadEngine;
    const targetSessionId = task.loop?.devSessionId || task.leadSessionId || '';
    let delivery = 'saved_only';
    let goalSynced = false;
    let devHashAfterSync = null;

    if (syncToDev && nextGoal && targetSessionId && (targetEngine === 'codex' || targetEngine === 'agy')) {
      const devBefore = await clients.readSession(targetEngine, targetSessionId).catch(() => null);
      if (devBefore?.latestText) {
        devHashAfterSync = textHash(devBefore.latestText);
      }
      const msg = buildGoalUpdateMessage(nextGoal, task.loop?.round ?? null, task.loop?.maxRounds ?? null);
      if (typeof clients.sendGoalUpdate === 'function') {
        const res = await clients.sendGoalUpdate(targetEngine, targetSessionId, msg, nextGoal);
        delivery = res?.delivery || 'sent';
        goalSynced = Boolean(res?.goalSynced);
      } else {
        await clients.sendMessage(targetEngine, targetSessionId, msg);
        delivery = 'sent';
      }
    }

    const now = Date.now();
    const deliveryNote = delivery === 'steered'
      ? (goalSynced ? '已实时引导开发方并同步目标模式' : '已实时引导运行中的开发方')
      : delivery === 'queued'
        ? (goalSynced ? '已排队发送给开发方并同步目标模式' : '已排队发送给开发方')
        : delivery === 'started' || delivery === 'sent'
          ? (goalSynced ? '已发送给开发方并同步目标模式' : '已发送给开发方执行')
          : '已更新任务目标';

    const updated = mutateCollabTask(taskId, (cur) => {
      if (!cur.loop) {
        return {
          ...cur,
          goal: nextGoal,
        };
      }
      const history = [
        ...(cur.loop.history || []),
        {
          round: cur.loop.round,
          from: 'user',
          to: 'dev',
          at: now,
          snippet: `${deliveryNote}：${makeSnippet(nextGoal || '（已清空目标）')}`,
        },
      ].slice(-30);
      const workers = syncToDev && nextGoal
        ? updateWorkerInList(cur.workers, cur.loop.devEngine, cur.loop.devSessionId, {
            status: 'running',
            summary: `第 ${cur.loop.round} 轮按新目标推进中`,
          })
        : cur.workers;
      const shouldSnapshotHash = syncToDev && nextGoal && cur.loop.state === 'waiting_dev' && devHashAfterSync;
      return {
        ...cur,
        goal: nextGoal,
        workers,
        loop: {
          ...cur.loop,
          lastDevHash: shouldSnapshotHash ? devHashAfterSync : cur.loop.lastDevHash,
          lastError: null,
          lastSummary: `第 ${cur.loop.round}/${cur.loop.maxRounds} 轮 · ${deliveryNote}`,
          history,
        },
      };
    }, workspaceRoot);

    return { task: updated, delivery, goalSynced };
  }

  async function controlLoop(taskId, body) {
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task) {
      throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
    }
    if (!task.loop) {
      throw Object.assign(new Error('This task has no adversarial loop configured'), { status: 400, code: 'loop_not_configured' });
    }
    const action = String(body?.action || 'update');
    if (action === 'pause') {
      return mutateCollabTask(taskId, (cur) => cur.loop ? ({
        ...cur,
        loop: { ...cur.loop, enabled: false, state: 'paused', lastError: null, lastSummary: `第 ${cur.loop.round}/${cur.loop.maxRounds} 轮 · 已手动暂停` },
      }) : null, workspaceRoot);
    }
    if (action === 'stop') {
      return mutateCollabTask(taskId, (cur) => ({ ...cur, loop: null }), workspaceRoot);
    }
    if (action === 'update_goal') {
      const res = await updateTaskGoal(taskId, body);
      return res.task;
    }
    if (action === 'update') {
      let updated = mutateCollabTask(taskId, (cur) => {
        if (!cur.loop) return null;
        const maxRounds = body.maxRounds !== undefined
          ? Math.min(200, Math.max(cur.loop.round, Math.trunc(Number(body.maxRounds) || cur.loop.maxRounds)))
          : cur.loop.maxRounds;
        return {
          ...cur,
          ...(typeof body.goal === 'string' && !body.syncToDev ? { goal: body.goal.trim().slice(0, MAX_GOAL_RELAY_CHARS) } : {}),
          loop: {
            ...cur.loop,
            maxRounds,
            auditPrompt: typeof body.auditPrompt === 'string' && body.auditPrompt.trim() ? body.auditPrompt.trim() : cur.loop.auditPrompt,
            fixPrompt: typeof body.fixPrompt === 'string' && body.fixPrompt.trim() ? body.fixPrompt.trim() : cur.loop.fixPrompt,
            passMarker: typeof body.passMarker === 'string' && body.passMarker.trim() ? body.passMarker.trim() : cur.loop.passMarker,
            blockedMarker: typeof body.blockedMarker === 'string' && body.blockedMarker.trim() ? body.blockedMarker.trim() : cur.loop.blockedMarker,
          },
        };
      }, workspaceRoot);
      if (typeof body.goal === 'string' && body.syncToDev) {
        const res = await updateTaskGoal(taskId, { goal: body.goal, syncToDev: true });
        updated = res.task;
      }
      return updated;
    }
    if (action === 'resume') {
      const targetPhase = body.phase === 'waiting_audit' || body.phase === 'waiting_dev'
        ? body.phase
        : (task.loop.history?.at(-1)?.to === 'audit' ? 'waiting_audit' : 'waiting_dev');
      const nextMax = body.maxRounds !== undefined
        ? Math.min(200, Math.max(task.loop.round, Math.trunc(Number(body.maxRounds) || task.loop.maxRounds)))
        : (task.loop.state === 'max_rounds' ? Math.min(200, task.loop.maxRounds + 3) : task.loop.maxRounds);
      const updated = mutateCollabTask(taskId, (cur) => cur.loop ? ({
        ...cur,
        status: 'active',
        loop: {
          ...cur.loop,
          enabled: true,
          state: targetPhase,
          maxRounds: nextMax,
          lastError: null,
          lastSummary: targetPhase === 'waiting_audit'
            ? `第 ${cur.loop.round}/${nextMax} 轮 · 已恢复，等待审计方完成`
            : `第 ${cur.loop.round}/${nextMax} 轮 · 已恢复，等待开发方完成`,
        },
      }) : null, workspaceRoot);
      void tickTask(taskId);
      return updated;
    }
    if (action === 'relay_now') {
      const direction = body.direction === 'audit_to_dev' || body.direction === 'dev_to_audit'
        ? body.direction
        : (task.loop.state === 'waiting_audit' ? 'audit_to_dev' : 'dev_to_audit');
      if (direction === 'dev_to_audit') {
        const dev = await clients.readSession(task.loop.devEngine, task.loop.devSessionId);
        if (dev.running) {
          throw Object.assign(new Error('开发方仍在运行中，请等待本轮完成后交接'), { status: 409, code: 'session_running' });
        }
        if (!dev.latestText) {
          throw Object.assign(new Error('开发方暂无可转发的回复内容'), { status: 400, code: 'empty_output' });
        }
        return await relayDevToAudit(taskId, task, dev);
      }
      const audit = await clients.readSession(task.loop.auditEngine, task.loop.auditSessionId);
      if (audit.running) {
        throw Object.assign(new Error('审计方仍在运行中，请等待本轮完成后交接'), { status: 409, code: 'session_running' });
      }
      if (!audit.latestText) {
        throw Object.assign(new Error('审计方暂无可回传的审计意见'), { status: 400, code: 'empty_output' });
      }
      return await relayAuditDecision(taskId, task, audit, { forceSend: Boolean(body.forceSend) });
    }
    throw Object.assign(new Error(`Unknown loop action: ${action}`), { status: 400, code: 'invalid_param' });
  }

  async function tickAll() {
    const tasks = listCollabTasks(workspaceRoot);
    const active = tasks.filter((t) => t.loop?.enabled && (t.loop.state === 'waiting_dev' || t.loop.state === 'waiting_audit'));
    if (active.length === 0) return;
    await Promise.allSettled(active.map((t) => tickTask(t.id)));
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      void tickAll();
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    start,
    stop,
    tickAll,
    tickTask,
    configureLoop,
    controlLoop,
    updateTaskGoal,
  };
}
