import path from 'node:path';
import os from 'node:os';
import { readFile, stat } from 'node:fs/promises';

const SAFE_ID = /^[A-Za-z0-9_-]{4,128}$/;

function defaultBrainDir() {
  if (process.env.AGY_BRAIN_DIR) return process.env.AGY_BRAIN_DIR;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
}

function safeBrainPath(brainDir, sessionId, ...parts) {
  if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) return null;
  const resolved = path.resolve(brainDir, sessionId, ...parts);
  const base = path.resolve(brainDir) + path.sep;
  if (!resolved.startsWith(base)) return null;
  return resolved;
}

function extractConversationId(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const match = /\\?"conversationId\\?"\s*:\s*\\?"([A-Za-z0-9_-]{8,128})\\?"/.exec(text)
    || /conversationId["'\\]?\s*[:=]\s*["'\\]?([A-Za-z0-9_-]{8,128})/.exec(text)
    || /conversation:\/\/([A-Za-z0-9_-]{8,128})/.exec(text);
  return match?.[1] ?? null;
}

function shortText(value, max = 4000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

const TRANSCRIPT_CACHE = new Map();
const LIST_CACHE = new Map();
const MAX_CACHE = 128;

function rememberCache(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function parseJsonLines(raw, maxLines = 4000) {
  const entries = [];
  const lines = raw.split('\n');
  const start = Math.max(0, lines.length - maxLines);
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try { entries.push(JSON.parse(line)); } catch { /* skip malformed line */ }
  }
  return entries;
}

async function readTranscriptMeta(brainDir, sessionId) {
  const file = safeBrainPath(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!file) return { subagentLines: [], lastStep: null, mtimeMs: null, size: 0, exists: false };
  try {
    const info = await stat(file);
    const cached = TRANSCRIPT_CACHE.get(file);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.data;
    const raw = await readFile(file, 'utf8');
    const lines = raw.split('\n');
    const start = Math.max(0, lines.length - 4000);
    const subagentLines = [];
    let lastStep = null;
    for (let i = start; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.includes('invoke_subagent')) subagentLines.push(line);
    }
    for (let i = lines.length - 1; i >= start; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try { lastStep = JSON.parse(line); break; } catch { /* skip malformed tail */ }
    }
    const data = { subagentLines, lastStep, mtimeMs: info.mtimeMs, size: info.size, exists: true };
    rememberCache(TRANSCRIPT_CACHE, file, { mtimeMs: info.mtimeMs, size: info.size, data });
    return data;
  } catch {
    return { subagentLines: [], lastStep: null, mtimeMs: null, size: 0, exists: false };
  }
}

async function readTranscriptSteps(brainDir, sessionId) {
  const file = safeBrainPath(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!file) return { steps: [], mtimeMs: null, exists: false };
  try {
    const info = await stat(file);
    const raw = await readFile(file, 'utf8');
    return { steps: parseJsonLines(raw), mtimeMs: info.mtimeMs, exists: true };
  } catch {
    return { steps: [], mtimeMs: null, exists: false };
  }
}

function inferStatusFromLastStep(last, mtimeMs) {
  if (!last) return 'unknown';
  const s = String(last?.status || '').toUpperCase();
  if (s === 'RUNNING' || s === 'PENDING' || s === 'IN_PROGRESS') return 'running';
  if (s === 'ERROR' || s === 'FAILED') return 'failed';
  if (s === 'CANCELLED' || s === 'INTERRUPTED') return 'interrupted';
  if (mtimeMs && Date.now() - mtimeMs < 15_000 && last?.type === 'GENERIC') return 'running';
  if (s === 'DONE' || s === 'COMPLETED') return 'completed';
  return 'idle';
}

function collectFromState(state, found) {
  if (!state?.messages) return;
  for (const item of state.messages) {
    if (item.role !== 'tool' || !item.tool) continue;
    const title = String(item.tool.title || '');
    const input = item.tool.input && typeof item.tool.input === 'object' ? item.tool.input : null;
    const likely = /invoke_subagent/i.test(title)
      || Boolean(input && ('TypeName' in input || 'Role' in input || 'typeName' in input))
      || (typeof item.tool.content === 'string' && item.tool.content.includes('invoke_subagent'));
    if (!likely) continue;
    const subId = extractConversationId(item.tool.content) || extractConversationId(item.tool.input);
    if (!subId || subId === state.sessionId) continue;
    const prev = found.get(subId);
    const toolStatus = String(item.tool.status || '').toLowerCase();
    const status = toolStatus === 'failed' || toolStatus === 'error' ? 'failed'
      : toolStatus === 'completed' || toolStatus === 'done' ? 'completed'
      : toolStatus === 'running' || toolStatus === 'in_progress' || toolStatus === 'pending' ? 'running'
      : prev?.status || 'unknown';
    found.set(subId, {
      id: subId,
      name: shortText(input?.Role || input?.role || prev?.name || 'Subagent', 200),
      typeName: shortText(input?.TypeName || input?.typeName || prev?.typeName || '', 120),
      model: shortText(input?.Model || input?.model || prev?.model || '', 120),
      prompt: shortText(input?.Prompt || input?.prompt || prev?.prompt || '', 500),
      status,
      depth: 1,
      updatedAt: item.timestamp || prev?.updatedAt || Date.now(),
    });
  }
}

function collectFromSubagentLines(lines, parentId, depth, found) {
  const discoveredIds = [];
  for (const raw of lines) {
    const subId = extractConversationId(raw);
    if (!subId || subId === parentId || found.has(subId)) continue;
    const roleMatch = /\\?"Role\\?"\s*:\s*\\?"([^"\\]{1,200})\\?"/.exec(raw);
    const typeMatch = /\\?"TypeName\\?"\s*:\s*\\?"([^"\\]{1,120})\\?"/.exec(raw);
    const modelMatch = /\\?"Model\\?"\s*:\s*\\?"([^"\\]{1,120})\\?"/.exec(raw);
    const tsMatch = /"created_at"\s*:\s*"([^"]+)"/.exec(raw);
    const ts = tsMatch ? Date.parse(tsMatch[1]) : Date.now();
    found.set(subId, {
      id: subId,
      name: roleMatch?.[1] || typeMatch?.[1] || `Subagent ${subId.slice(0, 8)}`,
      typeName: typeMatch?.[1] || '',
      model: modelMatch?.[1] || '',
      prompt: '',
      status: 'unknown',
      depth,
      updatedAt: Number.isFinite(ts) ? ts : Date.now(),
    });
    discoveredIds.push(subId);
  }
  return discoveredIds;
}

export async function listSubagents(sessionId, state = null, brainDir = defaultBrainDir()) {
  const root = await readTranscriptMeta(brainDir, sessionId);
  const cacheKey = `${brainDir}\0${sessionId}`;
  const stateRev = state?.revision ?? -1;
  const cached = LIST_CACHE.get(cacheKey);
  if (cached && cached.mtimeMs === root.mtimeMs && cached.size === root.size && cached.stateRev === stateRev &&
      Date.now() - cached.at < 3000) {
    return cached.result;
  }
  const found = new Map();
  collectFromState(state, found);
  const queue = collectFromSubagentLines(root.subagentLines, sessionId, 1, found).map(id => ({ id, depth: 1 }));
  for (const id of found.keys()) {
    if (!queue.some(item => item.id === id)) queue.push({ id, depth: 1 });
  }
  const visited = new Set([sessionId]);
  while (queue.length && found.size < 100) {
    const next = queue.shift();
    if (!next || visited.has(next.id)) continue;
    visited.add(next.id);
    const child = await readTranscriptMeta(brainDir, next.id);
    const info = found.get(next.id);
    if (info && child.exists) {
      info.status = inferStatusFromLastStep(child.lastStep, child.mtimeMs);
      if (child.mtimeMs) info.updatedAt = Math.round(child.mtimeMs);
    }
    if (child.exists && next.depth < 4) {
      const nested = collectFromSubagentLines(child.subagentLines, next.id, next.depth + 1, found);
      for (const childId of nested) queue.push({ id: childId, depth: next.depth + 1 });
    }
  }
  const subagents = [...found.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const result = { subagents };
  rememberCache(LIST_CACHE, cacheKey, { mtimeMs: root.mtimeMs, size: root.size, stateRev, at: Date.now(), result });
  return result;
}

export async function readSubagentDetail(parentSessionId, subagentId, state = null, brainDir = defaultBrainDir()) {
  const { subagents } = await listSubagents(parentSessionId, state, brainDir);
  const agent = subagents.find(item => item.id === subagentId);
  if (!agent) return null;
  const { steps } = await readTranscriptSteps(brainDir, subagentId);
  const entries = [];
  for (const step of steps) {
    const type = String(step.type || '');
    const source = String(step.source || '');
    const content = typeof step.content === 'string'
      ? step.content
      : step.content != null ? JSON.stringify(step.content, null, 2) : '';
    if (!content.trim()) continue;
    const ts = step.created_at ? Date.parse(step.created_at) : null;
    const id = `step-${step.step_index ?? entries.length}`;
    if (source === 'USER_EXPLICIT' || type === 'USER_INPUT') {
      entries.push({ id, role: 'user', text: content.slice(0, 64_000), timestamp: Number.isFinite(ts) ? ts : null });
    } else if (type === 'PLANNER_RESPONSE') {
      entries.push({ id, role: 'assistant', text: content.slice(0, 64_000), timestamp: Number.isFinite(ts) ? ts : null });
    } else if (source === 'MODEL' && type === 'GENERIC') {
      entries.push({
        id, role: 'tool',
        tool: { title: `Step #${step.step_index ?? entries.length}`, status: String(step.status || '').toLowerCase(), content: content.slice(0, 32_000) },
        timestamp: Number.isFinite(ts) ? ts : null,
      });
    }
  }
  const truncated = entries.length > 300;
  return { agent, entries: truncated ? entries.slice(-300) : entries, hasMore: truncated };
}
