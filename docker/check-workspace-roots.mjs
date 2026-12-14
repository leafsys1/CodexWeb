// Run as the workspace user, before any service can recreate a missing DSH cwd.
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const home = '/home/node';
const mounted = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').some(row => row.split(' ')[4] === home);
if (!mounted) {
  console.warn('CodexWeb: /home/node has no dedicated mount. Back up HOME and bind it before using DSH workspaces there.');
}
const registry = resolve(process.env.DSH_HOME || '/state/dsh', 'storages/workspace.json');
if (existsSync(registry)) {
  try {
    const entries = JSON.parse(readFileSync(registry, 'utf8')).tables.workspaces;
    for (const { path } of Object.values(entries)) {
      if (typeof path !== 'string' || resolve(path) !== path) throw new Error();
      if (path !== home && !path.startsWith(home + '/')) continue;
      if (!mounted || realpathSync(path) !== path || !statSync(path).isDirectory()) throw new Error();
      accessSync(path, constants.R_OK | constants.X_OK);
    }
  } catch {
    console.error('CodexWeb: cannot verify DSH workspaces. Check the registry and restore the original /home/node mount and directories before starting. Do not initialize empty replacements.');
    process.exitCode = 1;
  }
}
