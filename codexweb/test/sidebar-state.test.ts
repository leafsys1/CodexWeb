import { expect,it } from 'vitest';
import { revealProjectPath,recentSessionOrder,runningFirst,projectActivity,splitArchiveVersions } from '../web/src/pages/console/sidebarState';
it('keeps manually collapsed ancestors after refresh but opens them on navigation',()=>{
  const initial={a:false,b:true,c:false};expect(revealProjectPath(initial,['b','a'],false)).toBe(initial);
  expect(revealProjectPath(initial,['b','a'],true)).toEqual({a:true,b:true,c:false});
  expect(revealProjectPath(initial,['d','a'],false)).toEqual({a:false,b:true,c:false,d:true});
});
it('orders existing conversations by recent activity even when their old list order differs',()=>{
  const incoming=[{id:'2',updatedAt:55},{id:'3',updatedAt:99},{id:'1',updatedAt:10}];
  expect(recentSessionOrder(incoming).map(x=>x.id)).toEqual(['3','2','1']);
  expect(recentSessionOrder(incoming.map(row=>row.id==='1'?{...row,updatedAt:100}:row)).map(x=>x.id)).toEqual(['1','3','2']);
});

it('prioritizes running conversations and rolls activity up through nested projects',()=>{
  const first={id:'idle1',running:false},second={id:'active1',running:true},third={id:'idle2',running:false},fourth={id:'active2',running:true};
  expect(runningFirst([first,second,third,fourth]).map(s=>s.id)).toEqual(['active1','active2','idle1','idle2']);
  const groups=new Map([['root',[first]],['child',[second,third]],['grandchild',[fourth]],['default-project',[second]]]);
  const activity=projectActivity([{id:'root'},{id:'child',parentId:'root'},{id:'grandchild',parentId:'child'}],groups);
  expect(activity.get('root')).toEqual({total:4,running:2});expect(activity.get('child')).toEqual({total:3,running:2});expect(activity.get('default-project')).toEqual({total:1,running:1});
});

it('keeps older same-title archives in history when the active conversation is archived', () => {
  const active = { id: 'current', title: 'S01', cwd: '/workspace/project', archivedAt: null };
  const first = { ...active, id: 'first', archivedAt: 10 };
  const second = { ...active, id: 'second', archivedAt: 20 };
  const anotherDirectory = { ...active, id: 'other', cwd: '/workspace/project/elsewhere', archivedAt: 30 };
  const unique = { ...active, id: 'test', title: '算子开发测试', archivedAt: 40 };
  const justArchived = { ...active, archivedAt: 50 };
  const rows = [first, second, anotherDirectory, unique, justArchived];

  expect(splitArchiveVersions(rows, [active])).toEqual({
    current: [anotherDirectory, unique],
    history: [first, second],
  });
  expect(splitArchiveVersions(rows, [])).toEqual({
    current: [anotherDirectory, unique, justArchived],
    history: [first, second],
  });
});
