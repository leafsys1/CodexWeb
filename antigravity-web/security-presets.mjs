export const defaultSecurityPreset = 'default';

const settings = new Map([
  ['default', { enableTerminalSandbox: true, allowNonWorkspaceAccess: false, toolPermission: 'request-review' }],
  ['full-machine', { enableTerminalSandbox: false, allowNonWorkspaceAccess: true, toolPermission: 'request-review' }],
  ['turbo', { enableTerminalSandbox: false, allowNonWorkspaceAccess: true, toolPermission: 'always-proceed' }],
]);

export function isSecurityPreset(value) {
  return settings.has(value);
}

export function securityPresetArgs(preset, extra = []) {
  const selected = settings.get(preset);
  if (!selected) throw new Error('Unknown Antigravity security preset');
  // agy's root --settings flag is parsed before the acp subcommand.
  const args = ['--settings', JSON.stringify({ ...selected, agentMode: '' }), 'acp',
    selected.enableTerminalSandbox ? '--sandbox' : '--sandbox=false'];
  if (preset === 'turbo') args.push('--dangerously-skip-permissions');
  for (const arg of extra) {
    // The selected preset owns the native security flags.
    if (arg === 'acp' || /^--(?:sandbox|dangerously-skip-permissions)(?:=|$)/.test(arg)) continue;
    args.push(arg);
  }
  return args;
}
