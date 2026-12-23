import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-peer-test-'));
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
  assert.equal(detectAuditVerdict('发现 3 个阻断问题，暂不能输出 [AUDIT_PASS]，请先修复。'), 'needs_fix');
});

test('bilateral CLI peer collaboration launches dev in Goal Mode, disables polling loop, and relays non-blocking dev<->audit via CLI', async () => {
  const sent = [];
  const startedGoals = [];
  const goalUpdates = [];
  const clients = {
    async readSession(engine, id) {
      return { loaded: true, running: true, needsApproval: false, error: null, latestText: 'working...', title: `${engine}:${id}` };
    },
    async sendMessage(engine, id, text, opts = {}) {
      sent.push({ engine, id, text, opts });
      return { delivery: opts.steer ? 'steered' : 'started' };
    },
    async startGoalOrPrompt(engine, id, objectiveText, opts = {}) {
      startedGoals.push({ engine, id, objectiveText, opts });
      return { delivery: 'started', goalStarted: Boolean(opts.enableGoal) };
    },
    async sendGoalUpdate(engine, id, text, newGoal, fullObjective) {
      goalUpdates.push({ engine, id, text, newGoal, fullObjective });
      return { delivery: 'steered', goalSynced: true };
    },
  };

  const engine = createLoopEngine({ workspaceRoot: tmpDir, clients });
  const task = createCollabTask({
    title: '推理仿真 v4',
    goal: '完成 M1/M2/M3 仿真系统并通过盲测',
    cwd: tmpDir,
    leadEngine: 'agy',
    leadSessionId: 'agy-dev-1',
    workers: [{ engine: 'codex', id: 'codex-aud-1', title: 'GPT 审计官', role: 'auditor' }],
  }, tmpDir);

  let t = await engine.configureLoop(task.id, {
    devEngine: 'agy',
    devSessionId: 'agy-dev-1',
    auditEngine: 'codex',
    auditSessionId: 'codex-aud-1',
    enableDevGoal: true,
    launchDev: true,
  });

  assert.equal(t.loop.mode, 'cli_peer');
  assert.equal(t.loop.enabled, false);
  assert.equal(t.loop.state, 'cli_active');
  assert.equal(startedGoals.length, 1);
  assert.equal(startedGoals[0].engine, 'agy');
  assert.equal(startedGoals[0].opts.enableGoal, true);
  assert.match(startedGoals[0].objectiveText, new RegExp(`collab-task send ${task.id} --to audit`));
  assert.match(startedGoals[0].objectiveText, /审计时不耽误开发/);

  // Platform polling tickTask must NOT auto-relay
  await engine.tickTask(task.id);
  assert.equal(sent.length, 0);

  // Dev submits milestone via CLI while continuing to work
  const r1 = await engine.sendPeerMessage(task.id, {
    to: 'audit',
    message: 'M1 原型与 56/56 单测完成，证据在 m1/report.json',
  });
  assert.equal(r1.to, 'audit');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].engine, 'codex');
  assert.equal(sent[0].id, 'codex-aud-1');
  assert.match(sent[0].text, new RegExp(`collab-task send ${task.id} --to dev --steer --verdict fix`));
  assert.match(sent[0].text, /M1 原型与 56\/56 单测完成/);
  assert.equal(r1.task.loop.state, 'cli_active');

  // Auditor steers fix verdict back to running AGY dev without pausing dev
  const r2 = await engine.sendPeerMessage(task.id, {
    to: 'dev',
    verdict: 'fix',
    message: '发现 1 项边界缺陷：多 DP 栅栏未对齐，请修复。',
  });
  assert.equal(r2.delivery, 'steered');
  assert.equal(r2.verdict, 'fix');
  assert.equal(r2.round, 2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].engine, 'agy');
  assert.equal(sent[1].opts.steer, true);
  assert.match(sent[1].text, /多 DP 栅栏未对齐/);

  // Mid-flight goal update syncs AGY Goal Mode & injects latest goal into next audit handoff
  const gRes = await engine.updateTaskGoal(task.id, {
    goal: '更新目标：聚焦 910C 16-die 全量盲测 MAE <= 4pp',
    syncToDev: true,
  });
  assert.equal(gRes.goalSynced, true);
  assert.equal(goalUpdates.length, 1);
  assert.match(goalUpdates[0].fullObjective, /MAE <= 4pp/);

  await engine.sendPeerMessage(task.id, {
    to: 'audit',
    message: 'M2 Round 3 全量盲测完成，MAE=2.8pp',
  });
  assert.match(sent[2].text, /MAE <= 4pp/);

  // Auditor signs off PASS -> marks task done & notifies dev
  const rPass = await engine.sendPeerMessage(task.id, {
    to: 'dev',
    verdict: 'pass',
    message: '独立复算核对无误，正式签收 PASS。',
  });
  assert.equal(rPass.verdict, 'pass');
  assert.equal(rPass.task.loop.state, 'passed');
  assert.equal(rPass.task.status, 'done');
  assert.equal(getCollabTask(task.id, tmpDir).loop.history.length, 5);
});

test('default clients talk to AGY (goal/steer) and Codex (loopback service login) via session-input/config.json', async () => {
  const orcaKeyFile = path.join(tmpDir, 'orca-gateway.key');
  const agyKeyFile = path.join(tmpDir, 'agy-gateway.key');
  const orcaKey = 'a'.repeat(64);
  const agyKey = 'b'.repeat(64);
  fs.writeFileSync(orcaKeyFile, `${orcaKey}\n`, { mode: 0o600 });
  fs.writeFileSync(agyKeyFile, `${agyKey}\n`, { mode: 0o600 });

  const codexCalls = [];
  const agyCalls = [];

  const codexServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/auth/key') {
        assert.equal(JSON.parse(body).key, orcaKey);
        res.writeHead(200, {'Content-Type':'application/json','set-cookie':'ccsess=fixture; HttpOnly'});
        return res.end('{}');
      }
      assert.equal(req.headers.cookie, 'ccsess=fixture');
      codexCalls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/sessions/ses_aud') {
        return res.end(JSON.stringify({ session: { id: 'ses_aud', title: 'Codex Auditor', running: false } }));
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });

  const agyServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      assert.equal(req.headers['x-codexweb-agy-gateway'], agyKey);
      const parsed = body ? JSON.parse(body) : null;
      agyCalls.push({ method: req.method, url: req.url, body: parsed });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/sessions/agy_dev/open') {
        return res.end(JSON.stringify({ loaded: true, busy: true, goal: { status: 'active', objective: 'old' }, messages: [] }));
      }
      res.end(JSON.stringify({ ok: true, delivery:'steered' }));
    });
  });

  await new Promise((r) => codexServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => agyServer.listen(0, '127.0.0.1', r));
  const codexPort = codexServer.address().port;
  const agyPort = agyServer.address().port;

  try {
    process.env.ORCA_GATEWAY_KEY_FILE = orcaKeyFile;
    process.env.AGY_GATEWAY_KEY_FILE = agyKeyFile;
    process.env.CODEX_LOCAL_ORIGIN = `http://127.0.0.1:${codexPort}`;
    process.env.AGY_LOCAL_API = `http://127.0.0.1:${agyPort}/api`;
    process.env.CODEX_SESSION_CONFIG = path.join(tmpDir, 'test-input.json');
    fs.writeFileSync(process.env.CODEX_SESSION_CONFIG, JSON.stringify({origin:process.env.CODEX_LOCAL_ORIGIN,keyFile:orcaKeyFile}),{mode:0o600});

    const fresh = await import(`./loopEngine.mjs?peerTest=${Date.now()}`);
    const loopEng = fresh.createLoopEngine({ workspaceRoot: tmpDir });
    const task = createCollabTask({
      title: 'Live Gateway Peer Test',
      goal: 'initial goal',
      cwd: tmpDir,
      leadEngine: 'agy',
      leadSessionId: 'agy_dev',
      workers: [{ engine: 'codex', id: 'ses_aud', title: 'Auditor', role: 'auditor' }],
    }, tmpDir);

    // Dev -> Audit (to Codex via loopback gateway)
    const r1 = await loopEng.sendPeerMessage(task.id, { to: 'audit', message: 'Stage 1 ready' });
    assert.equal(r1.delivery, 'started');
    assert.ok(codexCalls.some((c) => c.method === 'POST' && c.url === '/api/sessions/ses_aud/turns'));

    // Audit -> Dev (to running AGY via steer: true)
    const r2 = await loopEng.sendPeerMessage(task.id, { to: 'dev', verdict: 'fix', message: 'Fix bug #1' });
    assert.equal(r2.delivery, 'steered');
    assert.ok(agyCalls.some((c) => c.url === '/api/sessions/agy_dev/prompt' && c.body?.steer === true));

    // Mid-flight goal update to running AGY goal -> uses POST /goal action=update
    const r3 = await loopEng.updateTaskGoal(task.id, { goal: 'updated goal', syncToDev: true });
    assert.equal(r3.delivery, 'steered');
    assert.equal(r3.goalSynced, true);
    assert.ok(agyCalls.some((c) => c.url === '/api/sessions/agy_dev/goal' && c.body?.action === 'update'));
  } finally {
    codexServer.close();
    agyServer.close();
    // Shared task fixtures are removed after all tests finish.
  }
});

test('legacy imports remain paused and never start a background relay', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-import-'));
  try {
    const {importBrowserTask} = await import('./collabStore.mjs');
    const legacy = {
      id: crypto.randomUUID(), title:'prior loop', cwd:root,
      leadEngine:'codex', leadSessionId:'olddev',
      loop:{enabled:true,state:'waiting_audit',devEngine:'codex',devSessionId:'olddev',
        auditEngine:'agy',auditSessionId:'oldaud',round:2,history:[{round:2,from:'dev',to:'audit',snippet:'done'}]},
    };
    const task = importBrowserTask(legacy,root);
    const engine = createLoopEngine({workspaceRoot:root,clients:{}});
    assert.equal(task.loop.state,'paused');
    assert.equal(task.loop.mode,'cli_peer');
    assert.equal(importBrowserTask(legacy,root).loop.history.length,1);
    await assert.rejects(engine.sendPeerMessage(task.id,{to:'audit',message:'wait'}),{status:409});
    const resumed = await engine.controlLoop(task.id,{action:'resume'});
    assert.equal(resumed.loop.state,'cli_active');
    assert.equal((await engine.tickTask(task.id)).loop.history.length,1);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
