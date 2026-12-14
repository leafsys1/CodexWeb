import { dshFolder } from '../web/src/pages/dshFolders';
import { expect,it } from 'vitest';
it('labels only the legacy DSH workspace and its direct IM directory', () => {
  const base = '/workspace/global';
  const root = base + '/codex-console-workspaces';
  expect(dshFolder(base, root).label).toBe('projects.otherSessions');
  expect(dshFolder(base + '/im', root + '/').label).toBe('dsh.instantMessaging');
  expect(dshFolder(base + '/im', base).label).toBe('dsh.instantMessaging');
  expect(dshFolder(root, root).label).toBe('projects.otherSessions');
  expect(dshFolder(root, root).id).not.toBe(dshFolder(base, root).id);
  expect(dshFolder('/another/global/im', root).label).toBeNull();
  expect(dshFolder(root + '/projects/test/im', root).label).toBeNull();
  expect(dshFolder(base + '/im', null).label).toBeNull();
});
