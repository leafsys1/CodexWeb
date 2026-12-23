#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRIDGE_URL = process.env.ORCA_BRIDGE_URL || 'http://127.0.0.1:4099';
const data = process.env.CC_DATA_DIR || (fs.existsSync('/state/codexweb/orca/gateway.key')
  ? '/state/codexweb' : path.join(os.homedir(), '.local/share/codex-console'));
const KEY_FILE = process.env.ORCA_GATEWAY_KEY_FILE || process.env.CC_ORCA_GATEWAY_FILE || path.join(data, 'orca/gateway.key');
const endpoint = new URL(BRIDGE_URL);
if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname)
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash)
  throw new Error('Orca bridge must use a loopback origin');

function getKey() {
  const st = fs.statSync(KEY_FILE);
  if (!st.isFile() || (st.mode & 0o077) || st.size > 512) throw new Error('Invalid gateway key permissions');
  return fs.readFileSync(KEY_FILE, 'utf8').trim();
}

async function req(method, endpoint, body) {
  const res = await fetch(`${BRIDGE_URL}${endpoint}`, {
    method, redirect: 'error',
    headers: {
      'x-codexweb-orca-gateway': getKey(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    console.error(JSON.stringify(data || { status: res.status }, null, 2));
    process.exit(1);
  }
  return data;
}

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function optStr(v) {
  return typeof v === 'string' ? v : undefined;
}

function optOrder(v) {
  if (v === undefined) return undefined;
  if (v === '' || v === 'null') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function usage() {
  console.log(`collab-task — Create and manage multi-agent tasks in the CodexWeb Collaboration Hub

Usage:
  collab-task list
  collab-task linked-sessions
  collab-task show <taskId>
  collab-task create --title <title> [--cwd <path>] [--project <name>] [--lead agy|codex] [--lead-session <id>]
                     [--source agy|codex|cli] [--goal <text>] [--status active|review|done|paused]
                     [--result-file <path>] [--research-file <path>]
                     [--version <ver>] [--run <label>] [--headline <text>]
  collab-task update <taskId> [--status active|review|done|paused] [--title <title>] [--note <text>]
                     [--lead agy|codex] [--lead-session <id>]
                     [--result-file <path>] [--research-file <path>]
                     [--version <ver>] [--run <label>] [--headline <text>]
  collab-task add-worker <taskId> --engine <codex|agy|orca> --id <sessionOrDispatchId>
                     [--title <shortTitle>] [--role <framework|operator|relay|auditor|worker|...>]
                     [--status idle|running|review|done|failed|blocked] [--summary <text>]
                     [--order <int>] [--run-id <runId>]
  collab-task update-worker <taskId> --engine <codex|agy|orca> --id <sessionOrDispatchId>
                     [--status idle|running|review|done|failed|blocked] [--summary <text>]
                     [--title <shortTitle>] [--role <role>] [--order <int>] [--run-id <runId>]
  collab-task remove-worker <taskId> --engine <codex|agy|orca> --id <sessionOrDispatchId>
  collab-task send <taskId> --to audit|dev [--message <text> | --file <path> | --stdin]
                     [--verdict fix|pass|blocked] [--steer | --no-steer] [--raw]
  collab-task goal <taskId> --goal <text> [--sync]
  collab-task delete <taskId>`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }
  const { flags, pos } = parseFlags(rest);
  if (cmd === 'list') {
    console.log(JSON.stringify(await req('GET', '/api/collab/tasks'), null, 2));
    return;
  }
  if (cmd === 'linked-sessions') {
    console.log(JSON.stringify(await req('GET', '/api/collab/linked-sessions'), null, 2));
    return;
  }
  if (cmd === 'create') {
    const cwd = flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd();
    const out = await req('POST', '/api/collab/tasks', {
      title: optStr(flags.title) || path.basename(cwd),
      goal: optStr(flags.goal) || '',
      cwd,
      projectName: optStr(flags.project) || path.basename(cwd),
      leadEngine: flags.lead === 'codex' ? 'codex' : 'agy',
      leadSessionId: optStr(flags['lead-session']) || null,
      source: optStr(flags.source) || 'cli',
      status: optStr(flags.status),
      resultFile: optStr(flags['result-file']),
      researchFile: optStr(flags['research-file']),
      versionTag: optStr(flags.version),
      runLabel: optStr(flags.run),
      headline: optStr(flags.headline),
    });
    console.log(JSON.stringify({ ...out, url: `/?view=collab&task=${encodeURIComponent(out.task.id)}` }, null, 2));
    return;
  }
  if (cmd === 'show') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    console.log(JSON.stringify(await req('GET', `/api/collab/tasks/${encodeURIComponent(id)}`), null, 2));
    return;
  }
  if (cmd === 'add-worker') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    const out = await req('POST', `/api/collab/tasks/${encodeURIComponent(id)}/workers`, {
      engine: optStr(flags.engine),
      id: optStr(flags.id),
      title: optStr(flags.title),
      role: optStr(flags.role),
      runId: optStr(flags['run-id']),
      status: optStr(flags.status),
      summary: optStr(flags.summary),
      order: optOrder(flags.order),
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'update-worker') {
    const id = pos[0];
    const engine = optStr(flags.engine);
    const workerId = optStr(flags.id);
    if (!id || !engine || !workerId) throw new Error('taskId, --engine, and --id are required');
    const out = await req(
      'PATCH',
      `/api/collab/tasks/${encodeURIComponent(id)}/workers/${encodeURIComponent(engine)}/${encodeURIComponent(workerId)}`,
      {
        title: optStr(flags.title),
        role: optStr(flags.role),
        runId: optStr(flags['run-id']),
        status: optStr(flags.status),
        summary: optStr(flags.summary),
        order: optOrder(flags.order),
      },
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'remove-worker') {
    const id = pos[0];
    const engine = optStr(flags.engine);
    const workerId = optStr(flags.id);
    if (!id || !engine || !workerId) throw new Error('taskId, --engine, and --id are required');
    const out = await req(
      'DELETE',
      `/api/collab/tasks/${encodeURIComponent(id)}/workers/${encodeURIComponent(engine)}/${encodeURIComponent(workerId)}`,
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'update') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    const out = await req('PATCH', `/api/collab/tasks/${encodeURIComponent(id)}`, {
      status: optStr(flags.status),
      title: optStr(flags.title),
      note: optStr(flags.note),
      leadEngine: optStr(flags.lead),
      leadSessionId: optStr(flags['lead-session']),
      resultFile: optStr(flags['result-file']),
      researchFile: optStr(flags['research-file']),
      versionTag: optStr(flags.version),
      runLabel: optStr(flags.run),
      headline: optStr(flags.headline),
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'send') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    const to = optStr(flags.to);
    if (to !== 'audit' && to !== 'dev') throw new Error('--to must be audit or dev');
    let message = optStr(flags.message) || '';
    if (!message && typeof flags.file === 'string') {
      message = fs.readFileSync(path.resolve(flags.file), 'utf8');
    } else if (!message && flags.stdin === true) {
      message = fs.readFileSync(0, 'utf8');
    }
    if (!message.trim()) throw new Error('One of --message, --file, or --stdin is required');
    const steer = flags['no-steer'] === true
      ? false
      : (flags.steer === true ? true : (to === 'dev'));
    const out = await req('POST', `/api/collab/tasks/${encodeURIComponent(id)}/send`, {
      to,
      message,
      verdict: optStr(flags.verdict),
      steer,
      raw: flags.raw === true,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'goal') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    let goal = optStr(flags.goal) || '';
    if (!goal && typeof flags.file === 'string') {
      goal = fs.readFileSync(path.resolve(flags.file), 'utf8');
    }
    const out = await req('POST', `/api/collab/tasks/${encodeURIComponent(id)}/goal`, {
      goal,
      syncToDev: flags.sync === true,
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === 'delete') {
    const id = pos[0];
    if (!id) throw new Error('taskId required');
    console.log(JSON.stringify(await req('DELETE', `/api/collab/tasks/${encodeURIComponent(id)}`), null, 2));
    return;
  }
  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
