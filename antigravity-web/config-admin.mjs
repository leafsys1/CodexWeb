import path from 'node:path';
import os from 'node:os';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { HttpError, workspacePath } from './sessions.mjs';

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,80}$/;

export function defaultGeminiConfigDir() {
  if (process.env.AGY_GEMINI_CONFIG_DIR) return process.env.AGY_GEMINI_CONFIG_DIR;
  return path.join(os.homedir(), '.gemini', 'config');
}

function defaultBuiltinSkillsDir() {
  if (process.env.AGY_BUILTIN_SKILLS_DIR) return process.env.AGY_BUILTIN_SKILLS_DIR;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'builtin', 'skills');
}

async function readJsonFile(file, fallback) {
  try {
    const raw = (await readFile(file, 'utf8')).trim();
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback;
    return fallback;
  }
}

async function writeJsonAtomic(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

function parseSkillFrontmatter(raw, fallbackName) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  let name = fallbackName;
  let description = '';
  if (match) {
    const body = match[1];
    const nameMatch = /^name:\s*(.+)$/m.exec(body);
    if (nameMatch) name = nameMatch[1].trim().replace(/^["']|["']$/g, '');
    const descInline = /^description:\s*(?!>-|\||>)(.+)$/m.exec(body);
    if (descInline) {
      description = descInline[1].trim().replace(/^["']|["']$/g, '');
    } else {
      const descBlock = /^description:\s*(?:>-|>|\|)\r?\n((?:[ \t]+.+\r?\n?)+)/m.exec(body);
      if (descBlock) description = descBlock[1].split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' ');
    }
  }
  return { name: name.slice(0, 120), description: description.slice(0, 500) };
}

async function scanSkillsDir(dir, scope, out, seen) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const skillDir = path.join(dir, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    try {
      const info = await stat(skillFile);
      if (!info.isFile()) continue;
      const raw = await readFile(skillFile, 'utf8');
      const { name, description } = parseSkillFrontmatter(raw, entry.name);
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, description, path: skillFile, scope, enabled: true });
    } catch { /* not a skill folder */ }
  }
}

export async function listAgySkills({ root, cwd, configDir = defaultGeminiConfigDir(), builtinDir = defaultBuiltinSkillsDir() }) {
  const skills = [];
  const seen = new Set();
  if (cwd && root) {
    let cursor = await workspacePath(root, cwd);
    const resolvedRoot = path.resolve(root);
    while (true) {
      for (const folder of ['.agents/skills', '.agent/skills']) {
        await scanSkillsDir(path.join(cursor, folder), 'workspace', skills, seen);
      }
      if (cursor === resolvedRoot || !cursor.startsWith(resolvedRoot + path.sep)) break;
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  await scanSkillsDir(path.join(configDir, 'skills'), 'global', skills, seen);
  await scanSkillsDir(builtinDir, 'builtin', skills, seen);
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills };
}

function sanitizeMcpServers(raw) {
  const servers = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : {};
  return Object.entries(servers).map(([name, cfg]) => {
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const url = typeof c.url === 'string' ? c.url : typeof c.serverUrl === 'string' ? c.serverUrl : null;
    return {
      name,
      type: url ? 'http' : 'stdio',
      enabled: c.disabled !== true,
      url,
      command: typeof c.command === 'string' ? c.command : null,
      args: Array.isArray(c.args) ? c.args.map(String) : [],
      headerKeys: c.headers && typeof c.headers === 'object' ? Object.keys(c.headers) : [],
      envKeys: c.env && typeof c.env === 'object' ? Object.keys(c.env) : [],
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function listPlugins(configDir) {
  const cfg = await readJsonFile(path.join(configDir, 'config.json'), {});
  const configured = cfg?.plugins && typeof cfg.plugins === 'object' ? cfg.plugins : {};
  const map = new Map();
  for (const [name, value] of Object.entries(configured)) {
    map.set(name, {
      name,
      enabled: value?.enabled !== false,
      source: 'config',
    });
  }
  try {
    for (const entry of await readdir(path.join(configDir, 'plugins'), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (!map.has(entry.name)) {
        map.set(entry.name, { name: entry.name, enabled: true, source: 'local' });
      }
    }
  } catch { /* no local plugins dir */ }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function getAgyAdminConfig({ configDir = defaultGeminiConfigDir(), builtinDir = defaultBuiltinSkillsDir() } = {}) {
  const mcpRaw = await readJsonFile(path.join(configDir, 'mcp_config.json'), { mcpServers: {} });
  const { skills } = await listAgySkills({ root: null, cwd: null, configDir, builtinDir });
  const plugins = await listPlugins(configDir);
  return {
    configDir,
    mcpServers: sanitizeMcpServers(mcpRaw),
    skills,
    plugins,
  };
}

export async function mutateAgyMcp(body, { configDir = defaultGeminiConfigDir() } = {}) {
  const action = body?.action;
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!SAFE_NAME.test(name)) throw new HttpError(400, 'Invalid MCP server name');
  const file = path.join(configDir, 'mcp_config.json');
  const data = await readJsonFile(file, { mcpServers: {} });
  const servers = data.mcpServers && typeof data.mcpServers === 'object' ? { ...data.mcpServers } : {};

  if (action === 'remove') {
    if (!Object.hasOwn(servers, name)) throw new HttpError(404, 'MCP server not found');
    delete servers[name];
  } else if (action === 'toggle') {
    if (!Object.hasOwn(servers, name)) throw new HttpError(404, 'MCP server not found');
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Invalid enabled value');
    const next = { ...servers[name] };
    if (body.enabled) delete next.disabled;
    else next.disabled = true;
    servers[name] = next;
  } else if (action === 'upsert') {
    const type = body.type === 'http' ? 'http' : 'stdio';
    if (type === 'http') {
      let parsed;
      try { parsed = new URL(String(body.url || '').trim()); } catch { throw new HttpError(400, 'Invalid MCP URL'); }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new HttpError(400, 'Invalid MCP URL protocol');
      const entry = { url: parsed.toString() };
      if (body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)) {
        const headers = {};
        for (const [k, v] of Object.entries(body.headers)) {
          const key = String(k).trim();
          const val = String(v ?? '').trim();
          if (key && key.length <= 120 && val.length <= 4000) headers[key] = val;
        }
        if (Object.keys(headers).length) entry.headers = headers;
      }
      if (body.enabled === false) entry.disabled = true;
      servers[name] = entry;
    } else {
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!command || command.length > 500) throw new HttpError(400, 'Invalid MCP command');
      const entry = { command };
      if (Array.isArray(body.args)) {
        entry.args = body.args.slice(0, 64).map(v => String(v)).filter(Boolean);
      }
      if (body.env && typeof body.env === 'object' && !Array.isArray(body.env)) {
        const env = {};
        for (const [k, v] of Object.entries(body.env)) {
          const key = String(k).trim();
          if (/^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(key)) env[key] = String(v ?? '').slice(0, 4000);
        }
        if (Object.keys(env).length) entry.env = env;
      }
      if (body.enabled === false) entry.disabled = true;
      servers[name] = entry;
    }
  } else {
    throw new HttpError(400, 'Unknown MCP action');
  }

  await writeJsonAtomic(file, { ...data, mcpServers: servers });
  return { mcpServers: sanitizeMcpServers({ mcpServers: servers }) };
}

export async function mutateAgyPlugin(body, { configDir = defaultGeminiConfigDir() } = {}) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!SAFE_NAME.test(name) || typeof body?.enabled !== 'boolean') {
    throw new HttpError(400, 'Invalid plugin update');
  }
  const file = path.join(configDir, 'config.json');
  const data = await readJsonFile(file, {});
  const plugins = data.plugins && typeof data.plugins === 'object' ? { ...data.plugins } : {};
  plugins[name] = { ...(plugins[name] && typeof plugins[name] === 'object' ? plugins[name] : {}), enabled: body.enabled };
  await writeJsonAtomic(file, { ...data, plugins });
  return { plugins: await listPlugins(configDir) };
}
