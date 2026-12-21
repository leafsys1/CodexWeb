import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-loop-test-'));
process.env.COLLAB_DATA_DIR = tmpDir;

const { createCollabTask, getCollabTask } = await import('./collabStore.mjs');
const {
  createLoopEngine,
  detectAuditVerdict,
  extractLatestAgyText,
  extractLatestCodexText,
} = await import('./loopEngine.mjs');

test('extractLatestAgyText and extractLatestCodexText return only latest turn assistant replies', () => {
  const agyMsgs = [
    { role: 'user', text: 'turn 1' },
    { role: 'assistant', text: 'old reply' },
    { role: 'user', text: 'turn 2' },
    { role: 'thinking', text: 'thinking...' },
    { role: 'tool', tool: { title: 'run' } },
    { role: 'assistant', text: 'part A' },
    { role: 'assistant', text: 'part B' },
  ];
  assert.equal(extractLatestAgyText(agyMsgs), 'part A\n\npart B');

  const codexEntries = [
    { kind: 'userMessage', data: { item: { text: 'q1' } } },
    { kind: 'agentMessage', data: { item: { text: 'old audit' } } },
    { kind: 'userMessage', data: { item: { text: 'q2' } } },
    { kind: 'commandExecution', data: { item: { command: 'ls' } } },
    { kind: 'agentMessage', data: { item: { text: 'Found 2 issues.' } } },
  ];
  assert.equal(extractLatestCodexText(codexEntries), 'Found 2 issues.');
});

test('detectAuditVerdict distinguishes pass, blocked, and needs_fix', () => {
  assert.equal(detectAuditVerdict('All 9/9 checks verified.\n\n[AUDIT_PASS]'), 'passed');
  assert.equal(detectAuditVerdict('Verified.\n**[AUDIT_PASS]**'), 'passed');
  assert.equal(detectAuditVerdict('Need GPU approval.\n[AUDIT_BLOCKED]'), 'blocked');
  assert.equal(detectAuditVerdict('Cannot grant [AUDIT_PASS] yet.\n[AUDIT_BLOCKED]'), 'blocked');
  assert.equal(detectAuditVerdict('发现 3 个阻断问题，暂不能输出 [AUDIT_PASS]，请先修复。'), 'needs_fix');
  assert.equal(detectAuditVerdict('Bug 1: off-by-one in kernel.\nPlease fix.'), 'needs_fix');
});

test('full multi-round AGY dev <-> Codex audit loop relays, deduplicates, pauses on approval, and passes', async () => {
  const stateMap = new Map([
    ['agy:dev-1', { loaded: true, running: true, needsApproval: false, error: null, latestText: '', title: '仿真开发' }],
    ['codex:aud-1', { loaded: true, running: false, needsApproval: false, error: null, latestText: '', title: '仿真审计' }],
  ]);
  const sent = [];
  const clients = {
    async readSession(engine, id) {
      return { ...stateMap.get(`${engine}:${id}`) };
    },
    async sendMessage(engine, id, text) {
      sent.push({ engine, id, text });
      const cur = stateMap.get(`${engine}:${id}`);
      stateMap.set(`${engine}:${id}`, { ...cur, running: true });
    },
  };

  const engine = createLoopEngine({ workspaceRoot: tmpDir, clients, pollIntervalMs: 60_000 });
  const task = createCollabTask({
    title: '仿真双核对抗',
    cwd: tmpDir,
    leadEngine: 'agy',
    leadSessionId: 'dev-1',
    workers: [{ engine: 'codex', id: 'aud-1', title: '仿真审计', role: 'auditor' }],
  }, tmpDir);

  let t = await engine.configureLoop(task.id, {
    devEngine: 'agy',
    devSessionId: 'dev-1',
    auditEngine: 'codex',
    auditSessionId: 'aud-1',
    maxRounds: 3,
    startPhase: 'waiting_dev',
  });
  assert.equal(t.loop.state, 'waiting_dev');
  assert.equal(t.loop.round, 1);

  // While dev is still running, tick should not relay
  await engine.tickTask(task.id);
  assert.equal(sent.length, 0);

  // Dev finishes round 1 -> auto relays to Codex auditor
  stateMap.set('agy:dev-1', { loaded: true, running: false, needsApproval: false, error: null, latestText: 'v3.2 实测报告完成，吞吐 +15%', title: '仿真开发' });
  t = await engine.tickTask(task.id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].engine, 'codex');
  assert.equal(sent[0].id, 'aud-1');
  assert.match(sent[0].text, /第 1\/3 轮/);
  assert.match(sent[0].text, /v3\.2 实测报告完成/);
  assert.equal(t.loop.state, 'waiting_audit');

  // Auditor hits approval -> auto pauses
  stateMap.set('codex:aud-1', { loaded: true, running: true, needsApproval: true, error: null, latestText: '', title: '仿真审计' });
  t = await engine.tickTask(task.id);
  assert.equal(t.loop.state, 'paused');
  assert.equal(t.loop.enabled, false);

  // Resume and auditor finishes with defect -> auto relays back to AGY dev for round 2
  stateMap.set('codex:aud-1', { loaded: true, running: false, needsApproval: false, error: null, latestText: '发现硬伤：置信区间未独立复算，请补齐。', title: '仿真审计' });
  t = await engine.controlLoop(task.id, { action: 'resume', phase: 'waiting_audit' });
  // Wait for immediate tick triggered by resume or invoke tickTask explicitly
  await new Promise((r) => setTimeout(r, 20));
  t = getCollabTask(task.id, tmpDir);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].engine, 'agy');
  assert.equal(sent[1].id, 'dev-1');
  assert.match(sent[1].text, /第 2\/3 轮/);
  assert.match(sent[1].text, /置信区间未独立复算/);
  assert.equal(t.loop.round, 2);
  assert.equal(t.loop.state, 'waiting_dev');

  // Dev finishes round 2 -> auto relays to Codex auditor
  stateMap.set('agy:dev-1', { loaded: true, running: false, needsApproval: false, error: null, latestText: '已补齐独立复算脚本，全部 9/9 通过。', title: '仿真开发' });
  t = await engine.tickTask(task.id);
  assert.equal(sent.length, 3);
  assert.equal(t.loop.state, 'waiting_audit');

  // Auditor finishes with [AUDIT_PASS] -> loop completes cleanly and marks task done
  stateMap.set('codex:aud-1', { loaded: true, running: false, needsApproval: false, error: null, latestText: '独立复算核对无误。\n[AUDIT_PASS]', title: '仿真审计' });
  t = await engine.tickTask(task.id);
  assert.equal(t.loop.state, 'passed');
  assert.equal(t.loop.enabled, false);
  assert.equal(t.status, 'done');
  assert.equal(t.loop.history.length, 4);
});

test('mid-flight dev goal update syncs to dev, prevents stale relay, and injects latest goal into audit/fix handoffs', async () => {
  const stateMap = new Map([
    ['codex:dev-2', { loaded: true, running: false, needsApproval: false, goalActive: false, error: null, latestText: '旧目标阶段输出', title: '开发' }],
    ['agy:aud-2', { loaded: true, running: false, needsApproval: false, error: null, latestText: '', title: '审计' }],
  ]);
  const sent = [];
  const goalUpdates = [];
  const clients = {
    async readSession(engine, id) {
      return { ...stateMap.get(`${engine}:${id}`) };
    },
    async sendMessage(engine, id, text) {
      sent.push({ engine, id, text });
      const cur = stateMap.get(`${engine}:${id}`);
      stateMap.set(`${engine}:${id}`, { ...cur, running: true });
    },
    async sendGoalUpdate(engine, id, text, newGoal) {
      goalUpdates.push({ engine, id, text, newGoal });
      const cur = stateMap.get(`${engine}:${id}`);
      stateMap.set(`${engine}:${id}`, { ...cur, running: true });
      return { delivery: 'started', goalSynced: true };
    },
  };

  const engine = createLoopEngine({ workspaceRoot: tmpDir, clients, pollIntervalMs: 60_000 });
  const task = createCollabTask({
    title: '形式化验证',
    goal: '初始目标：只测单机确定性',
    cwd: tmpDir,
    leadEngine: 'codex',
    leadSessionId: 'dev-2',
    workers: [{ engine: 'agy', id: 'aud-2', title: '审计', role: 'auditor' }],
  }, tmpDir);

  await engine.configureLoop(task.id, {
    devEngine: 'codex',
    devSessionId: 'dev-2',
    auditEngine: 'agy',
    auditSessionId: 'aud-2',
    maxRounds: 5,
    startPhase: 'waiting_dev',
    attachExisting: true,
  });

  // Update dev goal mid-flight with syncToDev=true
  const res = await engine.updateTaskGoal(task.id, {
    goal: '新目标：阶段一先完成确定性与断连回收并输出验收报告',
    syncToDev: true,
  });
  assert.equal(res.delivery, 'started');
  assert.equal(res.goalSynced, true);
  assert.equal(res.task.goal, '新目标：阶段一先完成确定性与断连回收并输出验收报告');
  assert.equal(goalUpdates.length, 1);
  assert.match(goalUpdates[0].text, /开发任务目标已更新/);
  assert.match(goalUpdates[0].text, /阶段一先完成确定性与断连回收/);
  assert.equal(res.task.loop.history.at(-1).from, 'user');

  // If dev has goalActive=true while running, summary surfaces clear hint without error
  stateMap.set('codex:dev-2', { loaded: true, running: true, needsApproval: false, goalActive: true, error: null, latestText: '旧目标阶段输出', title: '开发' });
  let t = await engine.tickTask(task.id);
  assert.match(t.loop.lastSummary, /目标模式运行中/);
  assert.equal(sent.length, 0);

  // Even if dev briefly becomes idle before producing new text (still showing old text), stale reply must NOT be relayed
  stateMap.set('codex:dev-2', { loaded: true, running: false, needsApproval: false, goalActive: false, error: null, latestText: '旧目标阶段输出', title: '开发' });
  t = await engine.tickTask(task.id);
  assert.equal(sent.length, 0);
  assert.equal(t.loop.state, 'waiting_dev');

  // Dev completes new turn under updated goal -> relays to auditor WITH updated goal
  stateMap.set('codex:dev-2', { loaded: true, running: false, needsApproval: false, goalActive: false, error: null, latestText: '阶段一确定性与断连回收报告已完成', title: '开发' });
  t = await engine.tickTask(task.id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].engine, 'agy');
  assert.match(sent[0].text, /当前开发任务目标/);
  assert.match(sent[0].text, /阶段一先完成确定性与断连回收/);
  assert.match(sent[0].text, /阶段一确定性与断连回收报告已完成/);
  assert.equal(t.loop.state, 'waiting_audit');

  // Auditor rejects -> relays back to dev WITH latest updated goal
  stateMap.set('agy:aud-2', { loaded: true, running: false, needsApproval: false, error: null, latestText: '断连回收缺少首秒采样，请补齐。', title: '审计' });
  t = await engine.tickTask(task.id);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].engine, 'codex');
  assert.match(sent[1].text, /当前开发任务目标/);
  assert.match(sent[1].text, /阶段一先完成确定性与断连回收/);
  assert.match(sent[1].text, /断连回收缺少首秒采样/);
});

test('default Codex client authenticates via loopback orca gateway key without session-input/config.json', async () => {
  const http = await import('node:http');
  const keyFile = path.join(tmpDir, 'orca-gateway.key');
  const gatewayKey = 'a'.repeat(64);
  fs.writeFileSync(keyFile, gatewayKey + '\n', { mode: 0o600 });

  const calls = [];
  let running = true;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      assert.equal(req.headers['x-codexweb-orca-gateway'], gatewayKey);
      assert.equal(req.headers['x-codex-console'], '1');
      calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.method === 'GET' && req.url === '/api/sessions/ses_demo') {
        return res.end(JSON.stringify({ session: { id: 'ses_demo', title: 'Demo Dev', running } }));
      }
      if (req.method === 'GET' && req.url.startsWith('/api/sessions/ses_demo/history')) {
        return res.end(JSON.stringify({ entries: [{ kind: 'agentMessage', data: { item: { text: 'hello dev' } } }] }));
      }
      if (req.method === 'GET' && req.url === '/api/approvals') {
        return res.end(JSON.stringify({ approvals: [] }));
      }
      if (req.method === 'GET' && req.url === '/api/sessions/ses_demo/goal') {
        return res.end(JSON.stringify({ goal: { status: 'active', objective: 'old' } }));
      }
      if (req.method === 'PATCH' && req.url === '/api/sessions/ses_demo/goal') {
        return res.end(JSON.stringify({ goal: { status: 'active', objective: JSON.parse(body).objective } }));
      }
      if (req.method === 'POST' && req.url === '/api/sessions/ses_demo/steer') {
        return res.end(JSON.stringify({ ok: true }));
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    process.env.ORCA_GATEWAY_KEY_FILE = keyFile;
    process.env.CODEX_LOCAL_ORIGIN = `http://127.0.0.1:${port}`;
    process.env.CODEX_SESSION_CONFIG = path.join(tmpDir, 'nonexistent-session-input.json');
    const freshMod = await import(`./loopEngine.mjs?gatewayTest=${Date.now()}`);
    const loopEng = freshMod.createLoopEngine({ workspaceRoot: tmpDir, pollIntervalMs: 60_000 });
    const task = createCollabTask({
      title: 'Gateway Loopback Test',
      goal: 'old goal',
      cwd: tmpDir,
      leadEngine: 'codex',
      leadSessionId: 'ses_demo',
    }, tmpDir);

    const res = await loopEng.updateTaskGoal(task.id, { goal: 'new goal via gateway', syncToDev: true });
    assert.equal(res.delivery, 'steered');
    assert.equal(res.goalSynced, true);
    assert.ok(calls.some((c) => c.method === 'PATCH' && c.url === '/api/sessions/ses_demo/goal' && c.body?.objective === 'new goal via gateway'));
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/sessions/ses_demo/steer' && /new goal via gateway/.test(c.body?.text || '')));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
