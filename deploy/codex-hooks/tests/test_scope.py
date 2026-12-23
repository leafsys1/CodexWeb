import hashlib, json, os, sqlite3, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import hindsight_console as a
import hindsight_memory as base
a.memory=base
class Fake:
    calls=[]
    credentials=['redact-me-123']
    offline=False
    opener=None
    def __init__(self, conf): pass
    def connect(self):
        if self.offline: raise TimeoutError
    def tool(self, name, args):
        self.calls.append((name,args))
        if name=='retain':return {'operation_id':'fixture'}
        if name=='reflect':return {'text':'test inference'}
        scope=(args.get('tags') or ['personal'])[0]
        return {'results':[
          dict(tags=[scope],text='TASK-3 wrong task'),
          dict(tags=['session:attacker'],text='TASK-32 wrong session'),
          dict(tags=[scope],text='TASK-32 older '+scope,mentioned_at='2025-12-16T10:01:00Z'),
          dict(tags=[scope],text='TASK-32 newer '+scope+' redact-me-123',mentioned_at='2026-12-20T09:00:00Z'),
          dict(tags=[scope],text='TASK-32 newer '+scope+' redact-me-123',mentioned_at='2026-12-20T09:00:00Z'),
          dict(tags=['session:side'],text='secret sidechat'),
          dict(tags=[scope],text='preferences',mentioned_at='2025-01-01T09:00:00Z')]}
class Tests(unittest.TestCase):
    def setUp(self):
        Fake.calls=[];Fake.offline=False
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup)
        self.root=r=Path(t.name)
        for p in [patch.object(a,'HOME',r),patch.object(a,'WEB_DB',r/'web'),patch.object(base,'STATE',r),patch.object(base,'Client',Fake),patch.object(base,'config',lambda:{}),patch.dict(os.environ,{'CODEX_HOME':str(r),'CODEX_THREAD_ID':'src'})]:
            p.start();self.addCleanup(p.stop)
        self.w=sqlite3.connect(r/'web');self.addCleanup(self.w.close)
        self.w.execute('CREATE TABLE sessions(thread_id,title,cwd,api_key_id,side_chat_parent_id,forked_from,archived_at,updated_at)')
        for sid,owner,cwd,task,side,fork,arch in [
          ('src',1,'p','32',None,None,None),('peer',1,'p','32',None,None,None),('wrong',2,'p','32',None,None,None),
          ('path',1,'q','32',None,None,None),('prefix',1,'p','320',None,None,None),('side',1,'p','32','src',None,None),
          ('fork',1,'p','32',None,'src',None),('old',1,'p','32',None,None,1)]:
            self.w.execute('insert into sessions values(?,?,?,?,?,?,?,1)',(sid,'[AM·TASK-'+task+'] name',cwd,owner,side,fork,arch))
        self.w.commit()
        self.h=sqlite3.connect(r/'thread_history_1.sqlite');self.addCleanup(self.h.close)
        self.h.execute('CREATE TABLE thread_turns(thread_id,turn_id,completed_at,final_agent_item_id,rollout_ordinal,status)')
        self.h.execute('CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,item_json)')
        for i,status in enumerate(['completed','interrupted']):
            self.h.execute("insert into thread_turns values ('src',?,1797900000,'msg',?,?)",(str(i),i,status))
            self.h.execute("insert into thread_items values ('src',?,'msg','agentMessage',?)",(str(i),json.dumps(dict(phase='final_answer',text=status+' checkpoint redact-me-123'))))
        self.h.commit()
        path=r/'accepted';path.mkdir()
        self.ack=path/('codex-'+hashlib.sha256(b'src0').hexdigest()+'.json');self.ack.write_text('{}')
        self.e=dict(hook_event_name='SessionStart',source='compact',session_id='src')
    def text(self):
        return a.main(self.e).get('hookSpecificOutput',{}).get('additionalContext','')
    def test_scope(self):
        self.assertEqual(a.scope('src'),('TASK-32',['peer']))
        self.assertEqual(a.scope('side'),('',[]))
        self.assertEqual(a.scope('fork'),('',[]))
    def test_precision(self):
        v=self.text()
        self.assertIn('completed checkpoint',v)
        self.assertNotIn('interrupted',v);self.assertNotIn('wrong',v);self.assertNotIn('redact-me-123',v)
        self.assertLess(v.index('completed checkpoint'),v.index('newer session:src'))
        self.assertLess(v.index('newer session:src'),v.index('older session:src'))
        self.assertLess(v.index('older session:src'),v.index('newer session:peer'))
        self.assertEqual(v.count('newer session:src'),1)
        self.assertEqual([x['max_tokens'] for _,x in Fake.calls],[1536,512])
    def test_prompt_and_stop(self):
        self.e.update(hook_event_name='UserPromptSubmit',prompt='test',turn_id='two')
        v=self.text()
        self.assertNotIn('completed checkpoint',v)
        self.assertEqual(sum(x['max_tokens'] for _,x in Fake.calls),512)
        self.e.update(hook_event_name='Stop',last_assistant_message='done')
        self.text();self.text()
        calls=[v for k,v in Fake.calls if k=='retain']
        self.assertEqual(len(calls),1)
        self.assertEqual([x['role'] for x in json.loads(calls[0]['content'])[0]],['user','assistant'])
        self.assertNotIn('newer session',calls[0]['content'])
    def test_missing_ack(self):
        self.ack.unlink();self.assertNotIn('completed checkpoint', self.text())
    def test_offline(self):
        Fake.offline=True
        self.assertIn('completed checkpoint',self.text())
    def test_child(self):
        self.e['is_subagent']=True
        self.assertFalse(self.text());self.assertFalse(Fake.calls)
    def test_skip(self):
        (self.root/(hashlib.sha256(b'src').hexdigest()+'.json')).write_text(json.dumps(dict(skip_turn=True,prompt='testsecret')))
        self.assertNotIn('completed checkpoint', self.text())
        self.assertNotIn('testsecret',str(Fake.calls))
    def test_reflect(self):
        self.assertIn('test inference',a.main(self.e,True)['hookSpecificOutput']['additionalContext'])
        self.assertEqual(Fake.calls[-1][1]['tags'],['session:src'])
        self.assertNotIn('test inference',self.text())
    def test_startup(self):
        self.w.execute("delete from sessions where thread_id!='src'")
        self.w.execute("update sessions set title='personal'");self.w.commit()
        self.e['source']='startup'
        v=self.text(); self.assertIn('preferences',v); self.assertNotIn('secret sidechat',v)
        self.assertNotIn('tags',Fake.calls[0][1])
        self.e['source']='compact';self.text()
        self.assertEqual(Fake.calls[-1][1]['tags'],['session:src'])
    def test_goal_changed(self):
        self.ack.unlink()
        p=self.root/'console-goals'/'accepted';p.mkdir(parents=True)
        (p/(hashlib.sha256(b'src\n0').hexdigest()+'.json')).write_text(json.dumps(dict(session_id='src',turn_id='0',goal_id='a')))
        db=sqlite3.connect(self.root/'goals_1.sqlite');self.addCleanup(db.close)
        db.execute('create table thread_goals(thread_id,goal_id)')
        db.execute("insert into thread_goals values('src','a')");db.commit()
        self.assertIn('completed checkpoint',self.text())
        db.execute("update thread_goals set goal_id='b'");db.commit()
        self.assertNotIn('completed checkpoint',self.text())
if __name__=='__main__':unittest.main(verbosity=2)
