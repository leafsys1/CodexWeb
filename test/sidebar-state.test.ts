import { dshFolder } from '../web/src/pages/dshFolders';
import { expect,it } from 'vitest';
import { revealProjectPath,stableSessionOrder,runningFirst,projectActivity } from '../web/src/pages/console/sidebarState';
it('keeps manually collapsed ancestors after refresh but opens them on navigation',()=>{
  const initial={a:false,b:true,c:false};expect(revealProjectPath(initial,['b','a'],false)).toBe(initial);
  expect(revealProjectPath(initial,['b','a'],true)).toEqual({a:true,b:true,c:false});
  expect(revealProjectPath(initial,['d','a'],false)).toEqual({a:false,b:true,c:false,d:true});
});
it('preserves previous list order after renames and background activity, only new sessions are inserted first',()=>{
  const incoming=[{id:'2',title:'renamed',updatedAt:55},{id:'3',title:'other',updatedAt:99},{id:'1',title:'first',updatedAt:10}];
  expect(stableSessionOrder(['1','2','gone'],incoming).map(x=>x.id)).toEqual(['3','1','2']);
  expect(stableSessionOrder(['1','2','3'],incoming).map(x=>x.id)).toEqual(['1','2','3']);
});

it('prioritizes running conversations and rolls activity up through nested projects',()=>{
  const first={id:'idle1',running:false},second={id:'active1',running:true},third={id:'idle2',running:false},fourth={id:'active2',running:true};
  expect(runningFirst([first,second,third,fourth]).map(s=>s.id)).toEqual(['active1','active2','idle1','idle2']);
  const groups=new Map([['root',[first]],['child',[second,third]],['grandchild',[fourth]],['default-project',[second]]]);
  const activity=projectActivity([{id:'root'},{id:'child',parentId:'root'},{id:'grandchild',parentId:'child'}],groups);
  expect(activity.get('root')).toEqual({total:4,running:2});expect(activity.get('child')).toEqual({total:3,running:2});expect(activity.get('default-project')).toEqual({total:1,running:1});
});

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
