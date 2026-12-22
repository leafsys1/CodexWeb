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
const AGY_PUBLIC_ORIGIN = (process.env.AGYWEB_ORIGIN || (process.env.CC_PUBLIC_ORIGIN || 'https://127.0.0.1:8787')).replace(/\/+$/, '');
const AGY_KEY_FILE = process.env.AGY_GATEWAY_KEY_FILE || (
  fs.existsSync('/state/codexweb/agy/gateway.key')
    ? '/state/codexweb/agy/gateway.key'
    : '/home/hzzg/.hermes/workspace/codexweb-install/data/agy/gateway.key'
);
const ORCA_GATEWAY_KEY_FILE = process.env.ORCA_GATEWAY_KEY_FILE || process.env.CC_ORCA_GATEWAY_FILE || (
  fs.existsSync('/state/codexweb/orca/gateway.key')
    ? '/state/codexweb/orca/gateway.key'
    : '/home/hzzg/.hermes/workspace/codexweb-install/data/orca/gateway.key'
);
const ORCA_GATEWAY_HEADER = 'x-codexweb-orca-gateway';
const CODEX_LOCAL_SCHEME = (process.env.CC_TLS_CERT && process.env.CC_TLS_KEY) ? 'https' : 'http';
const CODEX_LOCAL_ORIGIN = (process.env.CODEX_LOCAL_ORIGIN || `${CODEX_LOCAL_SCHEME}://127.0.0.1:${process.env.CC_PORT || 8787}`).replace(/\/+$/, '');
const CODEX_SESSION_CONFIG = process.env.CODEX_SESSION_CONFIG || (
  fs.existsSync('/state/codexweb/session-input/config.json')
    ? '/state/codexweb/session-input/config.json'
    : '/home/hzzg/.hermes/workspace/codexweb-install/control/session-input/config.json'
);
const MAX_RELAY_CHARS = 60_000;
const MAX_GOAL_RELAY_CHARS = 12_000;
const MAX_AGY_GOAL_CHARS = 9_600;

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
  return `${clean.slice(0, MAX_RELAY_CHARS)}\n\n…（输出过长，已保留前 ${MAX_RELAY_CHARS} 字符，完整记录请查看工作区文件或原会话）`;
}

function engineLabel(engine) {
  return engine === 'agy' ? 'Antigravity (Gemini)' : 'Codex (GPT)';
}

export function buildDevPeerProtocolBlock(taskId, loop) {
  const auditLabel = engineLabel(loop.auditEngine);
  return [
    `【双核实时协作协议 · CLI 互发（审计时不耽误开发）】`,
    `- 协作任务 ID：\`${taskId}\``,
    `- 独立审计方：${auditLabel}（\`${loop.auditSessionId}\`）`,
    `- **阶段送审命令（非阻塞）**：每完成一个可验证的阶段里程碑，立即通过命令行将本阶段交付摘要、关键指标与证据路径发给审计方：`,
    `  \`collab-task send ${taskId} --to audit --message "<阶段交付摘要、关键结论与证据文件路径>"\``,
    `  （若交付内容较长，可先写入 Markdown 文件再执行 \`collab-task send ${taskId} --to audit --file <路径>\`）`,
    `- **并行推进原则**：送审后**无需停止或退出目标模式干等审计**，可直接继续推进下一项低冲突开发/验证工作；当审计方通过实时插话（steer）发回修改意见时，优先按审计意见核实修复并再次送审，直至审计方签收 \`PASS\`。`,
  ].join('\n');
}

export function buildDevObjectiveWithProtocol(taskId, loop, taskGoal, { maxChars = MAX_AGY_GOAL_CHARS } = {}) {
  const protocol = buildDevPeerProtocolBlock(taskId, loop);
  const cleanGoal = String(taskGoal || '').trim();
  if (!cleanGoal) return protocol.slice(0, maxChars);
  const sep = '\n\n---\n';
  const budget = Math.max(400, maxChars - protocol.length - sep.length);
  const clippedGoal = cleanGoal.length <= budget ? cleanGoal : `${cleanGoal.slice(0, budget - 1)}…`;
  return `${clippedGoal}${sep}${protocol}`;
}

export function buildBindBriefingMessage(taskId, loop, taskGoal = '') {
  const lines = [
    `【双核实时协作已绑定 · CLI 互发模式】`,
    '',
    buildDevPeerProtocolBlock(taskId, loop),
  ];
  const cleanGoal = String(taskGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS);
  if (cleanGoal) {
    lines.push('', '---', '### 当前权威开发目标', '', cleanGoal);
  }
  lines.push('', '（说明：本消息仅同步双核 CLI 互发指令，无需回复空回执，请继续推进当前工作并在阶段完成时用上述命令送审。）');
  return lines.join('\n');
}

export function buildAuditHandoffMessage(loop, devOutput, taskGoal = '', taskId = '') {
  const devLabel = engineLabel(loop.devEngine);
  const cleanGoal = String(taskGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS);
  const tid = taskId || '<taskId>';
  const lines = [
    `【双核实时协作送审 · 第 ${loop.round} 轮 · 来自开发方 ${devLabel}】`,
    '',
    loop.auditPrompt || DEFAULT_AUDIT_PROMPT,
    '',
    '### 审计结论回传命令（CLI 实时插话，不耽误开发方并行推进）',
    `- 发现问题需要整改：\`collab-task send ${tid} --to dev --steer --verdict fix --message "<逐条问题、证据与明确修改要求>"\``,
    `- 全部验证通过放行：\`collab-task send ${tid} --to dev --steer --verdict pass --message "<验收通过结论与核对摘要>"\``,
    `- 遇硬阻塞需人工拍板：\`collab-task send ${tid} --to dev --verdict blocked --message "<阻塞原因与待人工决策事项>"\``,
    `- （长报告可改用 \`--file <评审报告.md>\` 替代 \`--message\`；请勿只把结论留在当前对话里，务必执行上述命令回传。）`,
  ];
  if (cleanGoal) {
    lines.push('', '---', '### 当前开发任务目标（请以此最新目标为验收基准）', '', cleanGoal);
  }
  lines.push('', '---', '### 开发方本轮送审交付', '', clipForRelay(devOutput));
  return lines.join('\n');
}

export function buildFixHandoffMessage(loop, nextRound, auditOutput, taskGoal = '', taskId = '', verdict = 'fix') {
  const auditLabel = engineLabel(loop.auditEngine);
  const cleanGoal = String(taskGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS);
  const tid = taskId || '<taskId>';
  const header = verdict === 'pass'
    ? `【双核实时协作 · 第 ${loop.round} 轮审计通过 (PASS) · 来自审计方 ${auditLabel}】`
    : verdict === 'blocked'
      ? `【双核实时协作 · 第 ${loop.round} 轮审计标记阻塞 (BLOCKED) · 来自审计方 ${auditLabel}】`
      : `【双核实时协作 · 第 ${loop.round} 轮审计意见（进入第 ${nextRound} 轮整改）· 来自审计方 ${auditLabel}】`;
  const lines = [header, ''];
  if (verdict === 'pass') {
    lines.push('审计方已正式签收本阶段交付通过，请据此推进下一阶段里程碑或完成最终收口。');
  } else if (verdict === 'blocked') {
    lines.push('审计方标记存在需人工拍板的硬阻塞项，请核对下方阻塞说明并等待人工决策。');
  } else {
    lines.push(loop.fixPrompt || DEFAULT_FIX_PROMPT);
    lines.push('', `（完成修复与验证后，请执行 \`collab-task send ${tid} --to audit --message "<逐条整改对照与最新证据>"\` 再次送审，无需回复空回执。）`);
  }
  if (cleanGoal) {
    lines.push('', '---', '### 当前开发任务目标（最新权威目标）', '', cleanGoal);
  }
  lines.push('', '---', '### 审计方本轮独立核查与裁定', '', clipForRelay(auditOutput));
  return lines.join('\n');
}

export function buildGoalUpdateMessage(newGoal, round = null, taskId = '') {
  const header = round
    ? `【双核实时协作 · 第 ${round} 轮 · 开发任务目标已更新】`
    : '【双核实时协作 · 开发任务目标已更新】';
  const lines = [
    header,
    '',
    '用户已中途更新本任务的开发目标，请立即以以下最新目标为准推进后续开发、验证与交付（如与此前目标有冲突，以本次更新为准）：',
    '',
    '---',
    String(newGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS),
  ];
  if (taskId) {
    lines.push('', `（阶段完成后请继续使用 \`collab-task send ${taskId} --to audit --message "..."\` 主动送审。）`);
  }
  return lines.join('\n');
}

function makeSnippet(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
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
          ...(origin.protocol === 'https:' && cfg.mode === 'gateway' && !ca ? { rejectUnauthorized: false } : {}),
          headers: {
            Host: origin.host,
            Origin: origin.origin,
            'X-Codex-Console': '1',
            'User-Agent': 'collab-peer-engine',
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

  async function sendSteerOrPrompt(engine, sessionId, text, { steer = false } = {}) {
    if (engine === 'agy') {
      const snap = await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
      if (snap.busy && steer) {
        try {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            prompt: text,
            steer: true,
          });
          return { delivery: 'steered' };
        } catch {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            prompt: text,
            enqueue: true,
          });
          return { delivery: 'queued' };
        }
      }
      try {
        await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
          prompt: text,
          enqueue: false,
        });
        return { delivery: 'started' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('409') || msg.toLowerCase().includes('busy') || msg.toLowerCase().includes('progress')) {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
            prompt: text,
            enqueue: true,
          });
          return { delivery: 'queued' };
        }
        throw err;
      }
    }
    if (engine === 'codex') {
      const sessionRes = await codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}`).catch(() => ({ session: {} }));
      if (sessionRes?.session?.running && steer) {
        try {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/steer`, { text });
          return { delivery: 'steered' };
        } catch {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/queue`, { text });
          return { delivery: 'queued' };
        }
      }
      try {
        await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/turns`, { text });
        return { delivery: 'started' };
      } catch (err) {
        if (err?.status === 409 || err?.code === 'turn_in_progress') {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/queue`, { text });
          return { delivery: 'queued' };
        }
        throw err;
      }
    }
    throw new Error(`Unsupported engine: ${engine}`);
  }

  return {
    async readSession(engine, sessionId) {
      if (engine === 'agy') {
        const snap = await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        return {
          loaded: Boolean(snap.loaded),
          running: Boolean(snap.busy || snap.loading),
          needsApproval: Array.isArray(snap.permissions) && snap.permissions.length > 0,
          goalActive: snap.goal?.status === 'active',
          goalStatus: snap.goal?.status || null,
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
      throw new Error(`Unsupported engine: ${engine}`);
    },

    async sendMessage(engine, sessionId, text, opts = {}) {
      return await sendSteerOrPrompt(engine, sessionId, text, opts);
    },

    async startGoalOrPrompt(engine, sessionId, objectiveText, { enableGoal = true } = {}) {
      if (!enableGoal) {
        return { ...(await sendSteerOrPrompt(engine, sessionId, objectiveText, { steer: false })), goalStarted: false };
      }
      if (engine === 'agy') {
        const snap = await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        const clipped = String(objectiveText || '').trim().slice(0, MAX_AGY_GOAL_CHARS);
        if (!snap.busy) {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/goal`, {
            action: 'set',
            objective: clipped,
            startNow: true,
          });
          return { delivery: 'started', goalStarted: true };
        }
        return { ...(await sendSteerOrPrompt(engine, sessionId, clipped, { steer: true })), goalStarted: false };
      }
      if (engine === 'codex') {
        let goalStarted = false;
        try {
          await codexRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/goal`, {
            objective: String(objectiveText || '').trim().slice(0, MAX_GOAL_RELAY_CHARS),
          });
          goalStarted = true;
        } catch {
          // Fall back to regular turn if native goal mode unavailable
        }
        const res = await sendSteerOrPrompt(engine, sessionId, objectiveText, { steer: false });
        return { ...res, goalStarted };
      }
      throw new Error(`Unsupported engine: ${engine}`);
    },

    async sendGoalUpdate(engine, sessionId, text, newGoal, fullObjective) {
      if (engine === 'agy') {
        const snap = await agyPost(`/sessions/${encodeURIComponent(sessionId)}/open`, { slim: true });
        const clippedObj = String(fullObjective || newGoal || '').trim().slice(0, MAX_AGY_GOAL_CHARS);
        if (snap.busy && snap.goal?.status === 'active') {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/goal`, {
            action: 'update',
            objective: clippedObj,
          });
          return { delivery: 'steered', goalSynced: true };
        }
        if (!snap.busy && snap.goal) {
          await agyPost(`/sessions/${encodeURIComponent(sessionId)}/goal`, {
            action: 'resume',
            objective: clippedObj,
          });
          return { delivery: 'started', goalSynced: true };
        }
        const res = await sendSteerOrPrompt('agy', sessionId, text, { steer: true });
        return { ...res, goalSynced: false };
      }
      if (engine === 'codex') {
        let goalSynced = false;
        try {
          const gRes = await codexRequest('GET', `/api/sessions/${encodeURIComponent(sessionId)}/goal`);
          if (gRes?.goal && gRes.goal.status && gRes.goal.status !== 'completed') {
            await codexRequest('PATCH', `/api/sessions/${encodeURIComponent(sessionId)}/goal`, {
              objective: String(fullObjective || newGoal || '').trim().slice(0, MAX_GOAL_RELAY_CHARS),
            });
            goalSynced = true;
          }
        } catch {
          // Best-effort sync with native Codex Goal Mode
        }
        const res = await sendSteerOrPrompt('codex', sessionId, text, { steer: true });
        return { ...res, goalSynced };
      }
      throw new Error(`Unsupported engine: ${engine}`);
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

function resolvePair(task) {
  if (task.loop?.devSessionId && task.loop?.auditSessionId) {
    return {
      devEngine: task.loop.devEngine,
      devSessionId: task.loop.devSessionId,
      auditEngine: task.loop.auditEngine,
      auditSessionId: task.loop.auditSessionId,
      round: task.loop.round || 1,
      maxRounds: task.loop.maxRounds || 20,
      auditPrompt: task.loop.auditPrompt || DEFAULT_AUDIT_PROMPT,
      fixPrompt: task.loop.fixPrompt || DEFAULT_FIX_PROMPT,
      passMarker: task.loop.passMarker || '[AUDIT_PASS]',
      blockedMarker: task.loop.blockedMarker || '[AUDIT_BLOCKED]',
    };
  }
  const devEngine = task.leadEngine || 'agy';
  const devSessionId = task.leadSessionId || '';
  const auditor = (task.workers || []).find(
    (w) => (w.engine === 'codex' || w.engine === 'agy') && !(w.engine === devEngine && w.id === devSessionId),
  );
  if (!devSessionId || !auditor) {
    throw Object.assign(new Error('Task does not have both developer and auditor sessions bound'), {
      status: 400,
      code: 'peer_not_configured',
    });
  }
  return {
    devEngine,
    devSessionId,
    auditEngine: auditor.engine,
    auditSessionId: auditor.id,
    round: 1,
    maxRounds: 20,
    auditPrompt: DEFAULT_AUDIT_PROMPT,
    fixPrompt: DEFAULT_FIX_PROMPT,
    passMarker: '[AUDIT_PASS]',
    blockedMarker: '[AUDIT_BLOCKED]',
  };
}

export function createLoopEngine({ workspaceRoot, clients = createDefaultClients() } = {}) {
  async function sendPeerMessage(taskId, body = {}) {
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task) {
      throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
    }
    const to = body.to === 'dev' ? 'dev' : (body.to === 'audit' ? 'audit' : '');
    if (!to) {
      throw Object.assign(new Error('to must be "audit" or "dev"'), { status: 400, code: 'invalid_param' });
    }
    const rawMsg = String(body.message || '').trim();
    if (!rawMsg) {
      throw Object.assign(new Error('message is required'), { status: 400, code: 'empty_message' });
    }
    const pair = resolvePair(task);
    const now = Date.now();

    if (to === 'audit') {
      const steer = body.steer === true;
      const msg = body.raw === true
        ? clipForRelay(rawMsg)
        : buildAuditHandoffMessage(pair, rawMsg, task.goal, taskId);
      const sendRes = await clients.sendMessage(pair.auditEngine, pair.auditSessionId, msg, { steer });
      const delivery = sendRes?.delivery || 'sent';
      const hash = textHash(rawMsg);
      const updated = mutateCollabTask(taskId, (cur) => {
        const baseLoop = cur.loop || {
          mode: 'cli_peer',
          enabled: false,
          devGoalMode: false,
          state: 'cli_active',
          ...pair,
          lastDevHash: '',
          lastAuditHash: '',
          lastRelayAt: null,
          lastSummary: '',
          lastError: null,
          history: [],
        };
        const history = [
          ...(baseLoop.history || []),
          {
            round: baseLoop.round,
            from: 'dev',
            to: 'audit',
            at: now,
            snippet: makeSnippet(rawMsg),
          },
        ].slice(-50);
        const workers = updateWorkerInList(cur.workers, pair.auditEngine, pair.auditSessionId, {
          status: 'running',
          summary: `第 ${baseLoop.round} 轮独立审计中（CLI 实时送审）`,
        });
        return {
          ...cur,
          status: 'active',
          workers,
          loop: {
            ...baseLoop,
            mode: 'cli_peer',
            enabled: false,
            state: 'cli_active',
            lastDevHash: hash,
            lastRelayAt: now,
            lastError: null,
            lastSummary: `第 ${baseLoop.round} 轮 · 开发方已通过 CLI 送审，审计与开发并行推进中`,
            history,
          },
        };
      }, workspaceRoot);
      return { task: updated, to: 'audit', delivery, round: updated.loop?.round ?? pair.round };
    }

    // to === 'dev'
    const rawVerdict = String(body.verdict || '').trim().toLowerCase();
    let verdict = 'fix';
    if (rawVerdict === 'pass' || rawVerdict === 'passed') verdict = 'pass';
    else if (rawVerdict === 'blocked') verdict = 'blocked';
    else if (rawVerdict === 'fix' || rawVerdict === 'needs_fix') verdict = 'fix';
    else {
      const detected = detectAuditVerdict(rawMsg, pair.passMarker, pair.blockedMarker);
      verdict = detected === 'passed' ? 'pass' : (detected === 'blocked' ? 'blocked' : 'fix');
    }

    const steer = body.steer !== false; // default true so audit feedback never interrupts running dev
    const nextRound = verdict === 'fix' ? pair.round + 1 : pair.round;
    const msg = body.raw === true
      ? clipForRelay(rawMsg)
      : buildFixHandoffMessage(pair, nextRound, rawMsg, task.goal, taskId, verdict);

    const sendRes = await clients.sendMessage(pair.devEngine, pair.devSessionId, msg, { steer });
    const delivery = sendRes?.delivery || (steer ? 'steered' : 'sent');
    const hash = textHash(rawMsg);

    const updated = mutateCollabTask(taskId, (cur) => {
      const baseLoop = cur.loop || {
        mode: 'cli_peer',
        enabled: false,
        devGoalMode: false,
        state: 'cli_active',
        ...pair,
        lastDevHash: '',
        lastAuditHash: '',
        lastRelayAt: null,
        lastSummary: '',
        lastError: null,
        history: [],
      };
      const histTo = verdict === 'pass' ? 'done' : (verdict === 'blocked' ? 'blocked' : 'dev');
      const history = [
        ...(baseLoop.history || []),
        {
          round: baseLoop.round,
          from: 'audit',
          to: histTo,
          at: now,
          snippet: makeSnippet(rawMsg),
        },
      ].slice(-50);

      let workers = cur.workers;
      if (verdict === 'pass') {
        workers = updateWorkerInList(workers, pair.auditEngine, pair.auditSessionId, {
          status: 'done',
          summary: `第 ${baseLoop.round} 轮验收通过 (PASS)`,
        });
        workers = updateWorkerInList(workers, pair.devEngine, pair.devSessionId, {
          status: 'done',
          summary: `第 ${baseLoop.round} 轮已通过审计签收`,
        });
      } else if (verdict === 'blocked') {
        workers = updateWorkerInList(workers, pair.auditEngine, pair.auditSessionId, {
          status: 'blocked',
          summary: `第 ${baseLoop.round} 轮标记硬阻塞待人工拍板`,
        });
      } else {
        workers = updateWorkerInList(workers, pair.auditEngine, pair.auditSessionId, {
          status: 'review',
          summary: `第 ${baseLoop.round} 轮审计意见已实时回传开发方`,
        });
        workers = updateWorkerInList(workers, pair.devEngine, pair.devSessionId, {
          status: 'running',
          summary: `第 ${nextRound} 轮按审计意见并行整改中`,
        });
      }

      const nextState = verdict === 'pass' ? 'passed' : (verdict === 'blocked' ? 'blocked' : 'cli_active');
      const nextStatus = verdict === 'pass' ? 'done' : (verdict === 'blocked' ? 'review' : 'active');
      const deliveryTag = delivery === 'steered' ? '实时插话' : (delivery === 'queued' ? '排队送达' : '已送达');
      const summary = verdict === 'pass'
        ? `第 ${baseLoop.round} 轮 · 审计签收通过 (PASS)，已通知开发方`
        : verdict === 'blocked'
          ? `第 ${baseLoop.round} 轮 · 审计标记阻塞，等待人工拍板`
          : `第 ${nextRound} 轮 · 审计意见已${deliveryTag}开发方并行整改`;

      return {
        ...cur,
        status: nextStatus,
        workers,
        loop: {
          ...baseLoop,
          mode: 'cli_peer',
          enabled: false,
          round: nextRound,
          maxRounds: Math.max(baseLoop.maxRounds || 20, nextRound),
          state: nextState,
          lastAuditHash: hash,
          lastRelayAt: now,
          lastError: null,
          lastSummary: summary,
          history,
        },
      };
    }, workspaceRoot);

    return { task: updated, to: 'dev', verdict, delivery, round: updated.loop?.round ?? nextRound };
  }

  async function configureLoop(taskId, opts = {}) {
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

    const enableDevGoal = opts.enableDevGoal !== false;
    const [devState, auditState] = await Promise.all([
      clients.readSession(devEngine, devSessionId).catch(() => null),
      clients.readSession(auditEngine, auditSessionId).catch(() => null),
    ]);

    const loopDraft = {
      mode: 'cli_peer',
      enabled: false,
      devGoalMode: enableDevGoal,
      state: 'cli_active',
      devEngine,
      devSessionId,
      auditEngine,
      auditSessionId,
      round: 1,
      maxRounds: Math.min(200, Math.max(1, Math.trunc(Number(opts.maxRounds) || 20))),
      auditPrompt: typeof opts.auditPrompt === 'string' && opts.auditPrompt.trim() ? opts.auditPrompt.trim() : DEFAULT_AUDIT_PROMPT,
      fixPrompt: typeof opts.fixPrompt === 'string' && opts.fixPrompt.trim() ? opts.fixPrompt.trim() : DEFAULT_FIX_PROMPT,
      passMarker: typeof opts.passMarker === 'string' && opts.passMarker.trim() ? opts.passMarker.trim() : '[AUDIT_PASS]',
      blockedMarker: typeof opts.blockedMarker === 'string' && opts.blockedMarker.trim() ? opts.blockedMarker.trim() : '[AUDIT_BLOCKED]',
      lastDevHash: devState?.latestText ? textHash(devState.latestText) : '',
      lastAuditHash: auditState?.latestText ? textHash(auditState.latestText) : '',
      lastRelayAt: null,
      lastSummary: enableDevGoal
        ? '双边 CLI 实时协作中 · 开发方目标模式推进，阶段成果主动送审不中断开发'
        : '双边 CLI 实时协作中 · 开发与审计通过 collab-task send 互发消息',
      lastError: null,
      history: [],
    };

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
      ensureParticipant(auditEngine, auditSessionId, 'auditor', auditState?.title || '独立审计');

      return {
        ...cur,
        status: 'active',
        workers,
        loop: loopDraft,
      };
    }, workspaceRoot);

    if (opts.launchDev && updated.goal) {
      const devObj = buildDevObjectiveWithProtocol(taskId, loopDraft, updated.goal);
      if (typeof clients.startGoalOrPrompt === 'function') {
        await clients.startGoalOrPrompt(devEngine, devSessionId, devObj, { enableGoal: enableDevGoal });
      } else {
        await clients.sendMessage(devEngine, devSessionId, devObj, { steer: false });
      }
    } else if (opts.notifyPeers) {
      const briefing = buildBindBriefingMessage(taskId, loopDraft, updated.goal);
      await clients.sendMessage(devEngine, devSessionId, briefing, { steer: true });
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

    if (syncToDev && nextGoal && targetSessionId && (targetEngine === 'codex' || targetEngine === 'agy')) {
      const msg = buildGoalUpdateMessage(nextGoal, task.loop?.round ?? null, task.loop ? taskId : '');
      const fullObjective = task.loop ? buildDevObjectiveWithProtocol(taskId, task.loop, nextGoal) : nextGoal;
      if (typeof clients.sendGoalUpdate === 'function') {
        const res = await clients.sendGoalUpdate(targetEngine, targetSessionId, msg, nextGoal, fullObjective);
        delivery = res?.delivery || 'sent';
        goalSynced = Boolean(res?.goalSynced);
      } else {
        await clients.sendMessage(targetEngine, targetSessionId, msg, { steer: true });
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
        return { ...cur, goal: nextGoal };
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
      ].slice(-50);
      const workers = syncToDev && nextGoal
        ? updateWorkerInList(cur.workers, cur.loop.devEngine, cur.loop.devSessionId, {
            status: 'running',
            summary: `第 ${cur.loop.round} 轮按新目标推进中`,
          })
        : cur.workers;
      return {
        ...cur,
        goal: nextGoal,
        workers,
        loop: {
          ...cur.loop,
          mode: 'cli_peer',
          enabled: false,
          lastError: null,
          lastSummary: `第 ${cur.loop.round} 轮 · ${deliveryNote}`,
          history,
        },
      };
    }, workspaceRoot);

    return { task: updated, delivery, goalSynced };
  }

  async function controlLoop(taskId, body = {}) {
    const task = getCollabTask(taskId, workspaceRoot);
    if (!task) {
      throw Object.assign(new Error('Collab task not found'), { status: 404, code: 'not_found' });
    }
    if (!task.loop) {
      throw Object.assign(new Error('This task has no dual-core collaboration configured'), { status: 400, code: 'loop_not_configured' });
    }
    const action = String(body?.action || 'update');
    if (action === 'pause') {
      return mutateCollabTask(taskId, (cur) => cur.loop ? ({
        ...cur,
        status: 'paused',
        loop: { ...cur.loop, enabled: false, state: 'paused', lastError: null, lastSummary: `第 ${cur.loop.round} 轮 · 协作已暂停` },
      }) : null, workspaceRoot);
    }
    if (action === 'resume') {
      return mutateCollabTask(taskId, (cur) => cur.loop ? ({
        ...cur,
        status: 'active',
        loop: { ...cur.loop, mode: 'cli_peer', enabled: false, state: 'cli_active', lastError: null, lastSummary: `第 ${cur.loop.round} 轮 · 双边 CLI 实时协作中` },
      }) : null, workspaceRoot);
    }
    if (action === 'mark_passed') {
      return mutateCollabTask(taskId, (cur) => cur.loop ? ({
        ...cur,
        status: 'done',
        loop: { ...cur.loop, enabled: false, state: 'passed', lastError: null, lastSummary: `第 ${cur.loop.round} 轮 · 已标记验收通过` },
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
        return {
          ...cur,
          ...(typeof body.goal === 'string' && !body.syncToDev ? { goal: body.goal.trim().slice(0, MAX_GOAL_RELAY_CHARS) } : {}),
          loop: {
            ...cur.loop,
            mode: 'cli_peer',
            enabled: false,
            ...(body.devGoalMode !== undefined ? { devGoalMode: Boolean(body.devGoalMode) } : {}),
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
    if (action === 'relay_now') {
      const direction = body.direction === 'audit_to_dev' ? 'audit_to_dev' : 'dev_to_audit';
      if (direction === 'dev_to_audit') {
        const dev = await clients.readSession(task.loop.devEngine, task.loop.devSessionId);
        if (!dev.latestText) {
          throw Object.assign(new Error('开发方暂无可送审的回复内容'), { status: 400, code: 'empty_output' });
        }
        const res = await sendPeerMessage(taskId, { to: 'audit', message: dev.latestText });
        return res.task;
      }
      const audit = await clients.readSession(task.loop.auditEngine, task.loop.auditSessionId);
      if (!audit.latestText) {
        throw Object.assign(new Error('审计方暂无可回传的审计意见'), { status: 400, code: 'empty_output' });
      }
      const res = await sendPeerMessage(taskId, {
        to: 'dev',
        message: audit.latestText,
        steer: true,
        ...(body.forceSend ? { verdict: 'fix' } : {}),
      });
      return res.task;
    }
    throw Object.assign(new Error(`Unknown loop action: ${action}`), { status: 400, code: 'invalid_param' });
  }

  // Platform polling auto-loop has been intentionally retired in favor of bilateral CLI peer messaging.
  async function tickTask(taskId) {
    return getCollabTask(taskId, workspaceRoot);
  }
  async function tickAll() {
    return listCollabTasks(workspaceRoot);
  }
  function start() { /* no-op: bilateral CLI peer collaboration does not poll */ }
  function stop() { /* no-op */ }

  return {
    start,
    stop,
    tickAll,
    tickTask,
    configureLoop,
    controlLoop,
    updateTaskGoal,
    sendPeerMessage,
  };
}
