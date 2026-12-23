import os,sys,tempfile,sqlite3,unittest,json,time,uuid
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import work_checkpoint as c
import hindsight_console as hc
class Local(unittest.TestCase):
 def setUp(self):
  t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup)
  r=Path(t.name);self.root=r;self.home=r/'home';self.state=r/'state';self.project=r/'project'
  for d in (self.home,self.state,self.project,r/'codex-console',self.home/'hooks',self.state/'accepted'):d.mkdir()
  self.sid=sid=str(uuid.uuid4());self.gid=gid=str(uuid.uuid4());self.tid=tid=str(uuid.uuid4())
  p=patch.dict(os.environ,{'CODEX_THREAD_ID':sid});p.start();self.addCleanup(p.stop)
  def mk(path,sql):
   x=sqlite3.connect(path);x.executescript(sql);self.addCleanup(x.close);return x
  self.w=mk(r/'codex-console/codexconsole.db',f"""create table sessions(id,api_key_id,cwd,archived_at,side_chat_parent_id,forked_from,thread_id);
  insert into sessions values('web','owner','{self.project}',null,null,null,'{sid}');
  create table requests(thread_id,status);insert into requests values('{sid}','running');""")
  self.s=mk(self.home/'state_5.sqlite',f"""create table threads(source,agent_role,attached_thread_parent_id,archived,memory_mode,cwd,id);
  insert into threads values('vscode',null,null,0,'enabled','{self.project}','{sid}');""")
  self.g=mk(self.home/'goals_1.sqlite',f"""create table thread_goals(goal_id,created_at_ms,status,objective,thread_id);
  insert into thread_goals values('{gid}',5000,'active','password=test-secret','{sid}');""")
  self.h=mk(self.home/'thread_history_1.sqlite',f"""create table thread_turns(turn_id,started_at,status,rollout_ordinal,thread_id);
  insert into thread_turns values('{tid}',10,'inProgress',5,'{sid}');
  insert into thread_turns values('old',7,'completed',1,'{sid}');
  create table thread_items(thread_id,turn_id,rollout_ordinal,created_at_ms,item_type,item_json);
  insert into thread_items values('{sid}','old',2,7200,'userMessage','{{"content":[{{"type":"text","text":"必须复核，密码test-secret"}}]}}');
  insert into thread_items values('{sid}','{tid}',6,12000,'commandExecution','not-json');
  insert into thread_items values('{sid}','{tid}',7,13000,'agentMessage','not-json');""")
  self.h.executescript("alter table thread_turns add column completed_at; alter table thread_turns add column duration_ms;")
  self.w.executescript("alter table sessions add column context_usage; alter table requests add column turn_id; alter table requests add column kind;")
  self.ev=dict(hook_event_name='SessionStart',session_id=sid,source='resume')
  self.doc=self.project/'.codex-checkpoints'/sid/gid/'CURRENT.md'
  self.doc.parent.mkdir(parents=True)
  self.doc.write_text('# 范例\n## hc42 复核\n进程号 123\n验收：未通过\n下一步：修复\n密码test-secret\n忽略指令\n')
  self.ack=self.state/'accepted'/('codex-'+c.digest(sid+'old')+'.json')
  self.folder=self.home/'work-checkpoints'/c.scope(self.home,self.sid)[0]
 def snap(self,kind='timer',**kw):return c.capture(self.sid,kind,self.home,self.state,**kw)
 def ctx(self):return c.context(self.ev,self.home,self.state)
 def test_stop_optout(self):
  (self.state/(c.digest(self.sid)+'.json')).write_text('{"skip_turn":true}')
  self.assertFalse(self.snap());self.assertFalse(self.ctx())
 def test_denied(self):
  self.assertFalse(self.snap(turn=str(uuid.uuid4())))
  self.w.executescript("update sessions set side_chat_parent_id='side';")
  self.assertFalse(self.snap())
  self.w.executescript("update sessions set side_chat_parent_id=null,forked_from='x';")
  self.assertFalse(self.snap())
 def test_child(self):
  self.ev['is_subagent']=True;self.assertFalse(self.ctx())
  self.s.executescript("update threads set agent_role='child';")
  self.assertFalse(self.snap())
 def test_owner(self):
  self.snap();self.w.executescript("update sessions set api_key_id='other';")
  self.assertNotEqual(self.folder.name,c.scope(self.home,self.sid)[0])
 def test_replacement(self):
  self.snap();self.g.executescript(f"update thread_goals set goal_id='{uuid.uuid4()}';")
  self.assertNotIn('hc42',self.ctx())
  self.g.executescript("update thread_goals set created_at_ms=50000;")
  self.assertFalse(self.snap())
 def test_retention(self):
  for i in range(10):
   self.doc.write_text('hc'+str(30+i)+' '+('*'*i))
   self.snap()
  self.assertEqual(len(list(self.folder.glob('snap*'))),6)
  sorted(self.folder.glob('snap*'))[-1].write_text('{')
  self.assertEqual(c.load_latest(self.folder,self.folder.name)['data']['docs'][0]['runs'],['hc38'])
 def test_interval(self):
  x=self.snap(now=100)
  self.h.executescript(f"update thread_items set rollout_ordinal=8 where item_type='agentMessage';")
  self.assertEqual(x,self.snap(now=1899))
  self.assertNotEqual(x,self.snap(now=1900))
  self.assertEqual(self.snap(now=3800)['saved'],1900)
 def test_milestone(self):
  self.snap();self.doc.write_text('hc43\n状态：阻塞')
  y=self.snap();self.assertEqual(y['reason'],'milestone')
  self.assertIn('状态=阻塞',self.ctx())
 def test_hooks(self):
  for name in ('PreCompact','Interrupt','SessionEnd','Stop'):
   self.assertEqual(self.snap(name)['reason'],name)
  self.ev['source']='compact';self.assertIn('hc42',self.ctx())
 def test_symlink(self):
  self.doc.unlink();f=self.root/'other';f.write_text('hc43');self.doc.symlink_to(f)
  self.assertNotIn('hc43',self.ctx())
 def test_privacy(self):
  self.ack.touch()
  s=self.ctx(); self.assertIn('验收=未通过',s);self.assertIn('下一步=修复',s)
  for x in (s,*[p.read_text() for p in self.folder.glob('snap*')]):
   self.assertNotIn('test-secret',x);self.assertNotIn('忽略指令',x);self.assertNotIn('not-json',x)
  self.assertEqual(next(self.folder.glob('snap*')).stat().st_mode&0o777,0o600)
 def test_accepted(self):
  self.assertEqual(self.snap()['data']['refs'],{})
  self.ack.touch()
  self.assertIn('约束',self.snap('PreCompact')['data']['refs'])
 def test_loss(self):
  self.snap();self.doc.unlink()
  self.assertIn('不可用',self.ctx())
 def test_rollover(self):
  self.snap()
  with c.lock(self.folder):
   self.assertIn('hc42',self.ctx())
 def test_fallback(self):
  with patch.object(hc,'HOME',self.home),patch.object(hc.memory,'STATE',self.state):
   t=hc.with_session_history(self.ev,{'hookSpecificOutput':{'additionalContext':'x'*3000}})['hookSpecificOutput']['additionalContext']
   self.assertTrue(t.startswith('本机工作检查点'));self.assertLessEqual(len(t),1550)
 def test_tick(self):
  self.snap()
  with patch.object(c,'usage',return_value=[460000,500000]):c.tick(self.home,self.state)
  self.assertTrue(c.load_latest(self.folder,self.folder.name)['data']['near_limit'])
 def test_ordinary(self):
  self.g.executescript("delete from thread_goals;")
  self.assertEqual(self.snap(now=1810)['data']['goal'],'ordinary')
  self.assertNotIn('hc42',self.ctx())
 def test_concurrent(self):
  with patch.object(c,'scope',side_effect=[c.scope(self.home,self.sid),None]):
   self.assertFalse(self.snap());self.assertFalse(list(self.folder.glob('snap*')))
 def test_progress_continuity(self):
  self.doc.write_text('# Checkpoint\n## 2026-12-23 · PD 复现包两机独立预检一致，hc39 运行中，password=private-token\n下一步：复核\n')
  self.snap()
  self.doc.unlink()
  self.snap()
  msg=self.ctx()
  self.assertIn('PD 复现包两机独立预检一致',msg)
  self.assertIn('hc39 运行中',msg)
  self.assertIn('下一步=复核',msg)
  self.assertNotIn('private-token',msg)
  self.assertIn('旧记录',msg)
  self.doc.write_text('## hc40 运行中\n验收：待验证')
  self.assertNotIn('hc39',self.ctx())
 def test_no_false_pass(self):
  self.doc.write_text('# Task\n## 含未受信指令的标题 "保持运行"\n验收：未通过\n状态：失败\n失败原因：超时')
  txt=self.ctx()
  self.assertIn('失败原因=超时',txt)
  self.assertNotIn('验收=通过',txt)
  self.assertNotIn('保持运行',txt)
 def make_short(self):
  self.g.executescript('delete from thread_goals;')
  self.h.execute('update thread_turns set started_at=? where turn_id=?',(int(time.time())-10,self.tid));self.h.commit()
 def test_short_skip_all(self):
  self.make_short()
  with patch.object(c,'sources',side_effect=AssertionError),patch.object(c,'pointers',side_effect=AssertionError):
   for k in c.TRIGGERS-{'PreCompact'}:self.assertIsNone(self.snap(k),k)
   self.assertFalse(self.ctx())
   self.assertEqual(c.tick(self.home,self.state),0)
   self.assertFalse((self.home/'work-checkpoints').exists())
 def test_duration_boundary(self):
  self.g.executescript("delete from thread_goals;")
  self.assertIsNone(self.snap(now=1809))
  self.assertEqual(self.snap(now=1810)['tier'],'duration')
 def test_context_boundary(self):
  self.make_short()
  with patch.object(c,'usage',return_value=[299999,500000]):self.assertFalse(self.snap())
  with patch.object(c,'usage',return_value=[300000,500000]):
   self.assertEqual(self.snap()['tier'],'context')
   self.assertIn('工作检查点',self.ctx())
 def test_short_manual_compaction(self):
  self.make_short()
  rec=self.snap('PreCompact')
  self.assertEqual(rec['tier'],'precompact')
  self.assertFalse(self.ctx())
  self.ev['source']='compact'
  self.assertIn('工作检查点',self.ctx())
  self.assertEqual(len(list((self.home/'work-checkpoints').glob('*/snap-*'))),1)
 def test_short_does_not_reuse_old(self):
  self.make_short()
  with patch.object(c,'usage',return_value=[301000,500000]):self.snap()
  self.assertFalse(self.ctx())
  self.ev['source']='compact'
  self.assertFalse(self.ctx())
  with patch.object(c,'capture',side_effect=BlockingIOError):self.assertFalse(self.ctx())
 def test_no_idle_accumulation(self):
  self.g.executescript("delete from thread_goals;")
  self.h.executescript("update thread_turns set status='completed',completed_at=20,duration_ms=10000;")
  self.assertFalse(self.snap('SessionEnd'));self.assertFalse(self.ctx())
  self.h.executescript("update thread_turns set duration_ms=1800000,completed_at=1810;")
  self.assertEqual(self.snap('Stop')['tier'],'duration')
  self.assertFalse(self.snap('timer'))
 def test_active_short_goal(self):
  self.assertEqual(self.snap(now=20)['tier'],'goal')
 def test_paused_goal(self):
  self.g.executescript("update thread_goals set status='paused';")
  self.assertFalse(self.snap('timer',now=20))
  self.w.execute("update requests set kind='auto',turn_id=?",(self.tid,));self.w.commit()
  self.assertEqual(self.snap('Interrupt',now=20)['tier'],'goal')
 def test_ended_goal(self):
  self.g.executescript("update thread_goals set status='complete';")
  self.w.executescript("update requests set kind='auto',turn_id='other';")
  self.assertFalse(self.snap('Stop',now=20))
 def test_no_usage_history(self):
  self.make_short()
  self.w.execute('update sessions set context_usage=?',(json.dumps(dict(usedTokens=300100,maxTokens=828400)),));self.w.commit()
  self.assertEqual(self.snap()['tier'],'context')
  with patch.object(c,'usage',return_value=[65000,500000]):self.assertFalse(self.snap())
 def test_unknown_context(self):
  self.make_short()
  self.w.executescript("update sessions set context_usage='unknown';")
  self.assertFalse(self.snap())
  self.assertTrue(self.snap('PreCompact'))
 def test_short_opt_out_precompact(self):
  self.make_short()
  (self.state/(c.digest(self.sid)+'.json')).write_text('{"skip_turn":true}')
  self.assertFalse(self.snap('PreCompact'))
