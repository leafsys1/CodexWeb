// DSH sessions created before the unified sidebar use the parent of the console workspace.
export function dshFolder(group: string, root: string | null) {
  const workspace = root?.replace(/\/+$/, '');
  const legacy = workspace?.replace(/\/codex-console-workspaces$/, '');
  if (group === 'other' || group === workspace) {
    return { id: 'dsh-folder-root', label: 'projects.otherSessions' } as const;
  }
  if (workspace && group === workspace + '/im') return { id: 'dsh-workspace-im', label: 'dsh.instantMessaging' } as const;
  if (legacy?.endsWith('/global')) {
    if (group === legacy) return { id: 'dsh-folder-global', label: 'projects.otherSessions' } as const;
    if (group === legacy + '/im') return { id: 'dsh-folder-im', label: 'dsh.instantMessaging' } as const;
  }
  return { id: 'dsh-folder:' + group, label: null } as const;
}
