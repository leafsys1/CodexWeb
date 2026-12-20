import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = '/opt/codexweb';
const children = new Set();
const stopping = new AbortController();
let shutdownTask;
process.umask(0o077);

async function ensureKeyFile(file, label) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(file, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 512) throw new Error(`Invalid ${label} gateway file`);
  const token = (await fs.readFile(file, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error(`Invalid ${label} gateway token`);
  await fs.chmod(file, 0o600);
}

async function ensureGateway() {
  const file = process.env.CC_AGY_GATEWAY_FILE;
  if (!file || file !== process.env.AGY_GATEWAY_TOKEN_FILE) {
    throw new Error('AGY gateway paths must be identical');
  }
  await ensureKeyFile(file, 'AGY');
  const orcaFile = process.env.CC_ORCA_GATEWAY_FILE || process.env.ORCA_GATEWAY_KEY_FILE;
  if (orcaFile) {
    await ensureKeyFile(orcaFile, 'Collab');
  }
}

function launch(label, command, args, cwd, { input, quiet = false } = {}) {
  if (stopping.signal.aborted) return Promise.resolve({ code: 0, signal: 'SIGTERM' });
  const child = spawn(command, args, {
    cwd,
    env: process.env,
    stdio: [input === undefined ? 'ignore' : 'pipe', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit'],
    detached: true,
  });
  children.add(child);
  if (input !== undefined) {
    child.stdin.on('error', () => { /* process exit is reported below */ });
    child.stdin.end(input);
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      children.delete(child);
      resolve(result);
    };
    child.once('error', () => {
      console.error(`[supervisor] Unable to start ${label}.`);
      finish({ code: 1, signal: null });
    });
    child.once('exit', (code, signal) => finish({ code, signal }));
  });
}

/** Prepare a password-protected, persistent Secret Service for headless OAuth. */
async function keyringPassword() {
  const file = '/state/user-data/.keyring-unlock';
  try {
    await fs.writeFile(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size !== 64) throw new Error('Invalid keyring unlock file');
  const password = await fs.readFile(file, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Invalid keyring unlock password');
  await fs.chmod(file, 0o600);
  return password;
}

async function removeStaleSocket(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isSocket()) throw new Error('Unexpected runtime file at ' + file);
    await fs.unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function waitForSocket(file) {
  const deadline = Date.now() + 15_000;
  while (!stopping.signal.aborted && Date.now() < deadline) {
    const stat = await fs.lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (stat?.isSocket()) return;
    await delay(100);
  }
  throw new Error('Secret Service runtime socket not ready');
}

function monitorCriticalService(label, result) {
  void result.then(() => {
    if (!stopping.signal.aborted) {
      console.error('[supervisor] ' + label + ' exited; stopping all services.');
      return shutdown(1);
    }
  });
}

async function privateCommand(command, args, input, timeout = '20s') {
  const result = await launch(command, '/usr/bin/timeout',
    ['--signal=TERM', '--kill-after=2s', timeout, command, ...args], root, { input, quiet: true });
  if (result.code !== 0) throw new Error('Secret Service initialization failed: ' + path.basename(command));
}

async function startSecretService() {
  const runtimeDir = '/tmp/codexweb-runtime';
  const controlDir = runtimeDir + '/keyring';
  const busSocket = runtimeDir + '/bus';
  const controlSocket = controlDir + '/control';
  if (process.env.XDG_RUNTIME_DIR !== runtimeDir ||
      process.env.GNOME_KEYRING_CONTROL !== controlDir ||
      process.env.DBUS_SESSION_BUS_ADDRESS !== 'unix:path=' + busSocket ||
      process.env.XDG_DATA_HOME !== '/state/user-data') {
    throw new Error('Container Secret Service requires its configured private runtime and state paths');
  }
  await fs.mkdir(controlDir, { mode: 0o700, recursive: true });
  if (!(await fs.lstat(controlDir)).isDirectory()) throw new Error('Invalid Secret Service control directory');
  await fs.chmod(controlDir, 0o700);
  await removeStaleSocket(busSocket);
  await removeStaleSocket(controlSocket);
  const password = await keyringPassword();

  monitorCriticalService('session D-Bus', launch('session D-Bus', '/usr/bin/dbus-daemon',
    ['--session', '--nofork', '--nopidfile', '--address=' + process.env.DBUS_SESSION_BUS_ADDRESS], root, { quiet: true }));
  await waitForSocket(busSocket);

  // --login reads the local volume password via stdin. --start completes
  // initialization of that same foreground daemon, without a GUI login prompt.
  monitorCriticalService('GNOME Secret Service', launch('GNOME Secret Service', '/usr/bin/gnome-keyring-daemon',
    ['--login', '--foreground', '--components=secrets', '--control-directory=' + controlDir],
    root, { input: password, quiet: true }));
  await waitForSocket(controlSocket);
  await privateCommand('/usr/bin/gnome-keyring-daemon',
    ['--start', '--components=secrets', '--control-directory=' + controlDir]);

  // Ensure an unlocked persistent default collection is usable. Never print
  // the password or a stored value; the boot probe is synthetic and removed.
  const probe = ['codexweb-runtime-probe', 'boot'];
  await privateCommand('/usr/bin/secret-tool',
    ['store', '--label=CodexWeb startup test', ...probe], randomBytes(16).toString('hex'));
  await privateCommand('/usr/bin/secret-tool', ['lookup', ...probe]);
  await privateCommand('/usr/bin/secret-tool', ['clear', ...probe]);
  console.log('[supervisor] Persistent Secret Service ready.');
}

async function retryDelay() {
  try { await delay(10_000, undefined, { signal: stopping.signal }); }
  catch { /* shutdown aborts pending delay */ }
}

async function superviseDsh() {
  while (!stopping.signal.aborted) {
    await launch('DSH', '/bin/bash', [`${root}/docker/dsh-start.sh`], process.env.CC_WORKSPACE_ROOT);
    if (!stopping.signal.aborted) {
      console.warn('[supervisor] DSH exited; retrying in 10 seconds. See private runtime log.');
      await retryDelay();
    }
  }
}

async function superviseAgy() {
  while (!stopping.signal.aborted) {
    const installed = await launch('AGY bootstrap', '/bin/bash', [`${root}/docker/agy-bootstrap.sh`], root);
    if (stopping.signal.aborted) break;
    if (installed.code === 0 && !installed.signal) {
      await launch('AGY Web', process.execPath, [`${root}/antigravity-web/server.mjs`], `${root}/antigravity-web`);
      if (!stopping.signal.aborted) console.warn('[supervisor] AGY Web exited; retrying in 10 seconds.');
    } else {
      console.warn('[supervisor] AGY installation unavailable; retrying in 10 seconds.');
    }
    if (!stopping.signal.aborted) await retryDelay();
  }
}

async function superviseCollabBridge() {
  while (!stopping.signal.aborted) {
    await launch('Collab Bridge', process.execPath, [`${root}/orca-bridge/server.mjs`], `${root}/orca-bridge`);
    if (!stopping.signal.aborted) {
      console.warn('[supervisor] Collab Bridge exited; retrying in 10 seconds.');
      await retryDelay();
    }
  }
}

function signalGroup(child, signal) {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') console.error('[supervisor] Could not signal child process group.'); }
}

function shutdown(code) {
  if (shutdownTask) return shutdownTask;
  stopping.abort();
  shutdownTask = (async () => {
    // Give each service time to finish its own shutdown, then terminate leftovers.
    for (const child of children) signalGroup(child, 'SIGTERM');
    const deadline = Date.now() + 10_000;
    while (children.size && Date.now() < deadline) await delay(100);
    for (const child of children) signalGroup(child, 'SIGKILL');
    const reapDeadline = Date.now() + 1000;
    while (children.size && Date.now() < reapDeadline) await delay(50);
    process.exit(code);
  })();
  return shutdownTask;
}

process.once('SIGTERM', () => { void shutdown(0); });
process.once('SIGINT', () => { void shutdown(0); });

try {
  await ensureGateway();
  await startSecretService();
  const main = launch('CodexWeb', process.execPath, ['dist/server/index.js'], `${root}/codexweb`);
  void superviseDsh();
  void superviseAgy();
  void superviseCollabBridge();
  const result = await main;
  if (!stopping.signal.aborted) {
    console.error('[supervisor] CodexWeb exited; stopping side services.');
    await shutdown(result.code || 1);
  }
} catch (error) {
  console.error('[supervisor] Startup failed:', error.message);
  await shutdown(1);
}
