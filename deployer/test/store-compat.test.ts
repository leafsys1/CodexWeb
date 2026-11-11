import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configDir, Store } from '../src/store.js';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexweb-deployer-'));
  vi.stubEnv('CODEXWEB_DEPLOY_HOME', ''); vi.stubEnv('CODEX_CONSOLE_DEPLOY_HOME', '');
  vi.stubEnv('APPDATA', root); vi.stubEnv('XDG_CONFIG_HOME', root);
  vi.spyOn(os, 'homedir').mockReturnValue(root);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
function dirs() {
  const base = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support') : root;
  return { current: path.join(base, process.platform === 'linux' ? 'codexweb-deploy' : 'CodexWebDeploy'), legacy: path.join(base, process.platform === 'linux' ? 'codex-console-deploy' : 'CodexConsoleDeploy') };
}
describe('deployer branding preserves existing profiles', () => {
  it('uses the new profile location for a fresh installation', () => { expect(configDir()).toBe(dirs().current); });
  it('keeps legacy SSH fingerprints until a new profile exists', () => {
    const { current, legacy } = dirs(); fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'state.json'), JSON.stringify({ knownHosts: { 'demo.test:22': 'SHA256:fixture' } }));
    expect(configDir()).toBe(legacy); expect(new Store().get('demo.test:22')).toBe('SHA256:fixture');
    fs.mkdirSync(current, { recursive: true }); fs.writeFileSync(path.join(current, 'state.json'), '{}');
    expect(configDir()).toBe(current);
  });
  it('prefers the explicit new environment setting', () => { vi.stubEnv('CODEXWEB_DEPLOY_HOME', path.join(root, 'new')); vi.stubEnv('CODEX_CONSOLE_DEPLOY_HOME', path.join(root, 'old')); expect(configDir()).toBe(path.join(root, 'new')); });
  it('continues accepting the historical environment setting', () => { vi.stubEnv('CODEX_CONSOLE_DEPLOY_HOME', path.join(root, 'old')); expect(configDir()).toBe(path.join(root, 'old')); });
});
