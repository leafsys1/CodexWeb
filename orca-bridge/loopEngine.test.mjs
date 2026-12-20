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
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
