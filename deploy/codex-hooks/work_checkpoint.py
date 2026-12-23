"""Local CodexWeb recovery index. No network, tool transcripts, or message bodies on disk."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
import fcntl, hashlib, json, os, re, sqlite3, stat, sys, tempfile, time

HOME = Path(__file__).resolve().parent.parent
STATE = Path('~/.codex/hindsight-state').expanduser()
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
TRIGGERS = {'PreCompact', 'Interrupt', 'SessionEnd', 'Stop', 'timer', 'resume', 'compact', 'milestone'}
KEEP = 6
LONG_SECONDS = 30 * 60
LONG_TOKENS = 300_000
CST = timezone(timedelta(hours=8))


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def stamp(t):
    return datetime.fromtimestamp(t, CST).strftime('%m-%d %H:%M')


def db(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=.25))


def private(d):
    d.mkdir(mode=0o700, exist_ok=True)
    st = d.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise PermissionError('unsafe checkpoint directory')


def write(path, data):
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.new-')
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
            f.flush()
            os.fsync(f.fileno())
        os.replace(name, path)
        fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        Path(name).unlink(missing_ok=True)


@contextmanager
def lock(folder):
    fd = os.open(folder / '.lock', os.O_NOFOLLOW | os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def scope(home, sid):
    if not UUID.fullmatch(sid):
        return
    with db(home.parent / 'codex-console/codexconsole.db') as con:
        rows = con.execute('''SELECT id,api_key_id,cwd,archived_at,side_chat_parent_id,forked_from
                              FROM sessions WHERE thread_id=? LIMIT 2''', (sid,)).fetchall()
    if len(rows) != 1:
        return
    session, owner, cwd, archived, side, fork = rows[0]
    if not owner or archived or side or fork or not cwd or not Path(cwd).is_absolute():
        return
    with db(home / 'state_5.sqlite') as con:
        row = con.execute('''SELECT source,agent_role,attached_thread_parent_id,archived,memory_mode,cwd
                             FROM threads WHERE id=?''', (sid,)).fetchone()
    if not row or any(row[1:4]) or row[4] != 'enabled' or row[5] != cwd:
        return
    if any(x in str(row[0]).lower() for x in ('subagent','thread_spawn')):
        return
    with db(home / 'goals_1.sqlite') as con:
        goal = con.execute('''SELECT goal_id,created_at_ms,status,objective FROM thread_goals
                              WHERE thread_id=?''', (sid,)).fetchone()
    gid, born, status, objective = goal or ('ordinary', 0, 'ordinary', '')
    if goal and (not UUID.fullmatch(gid) or status not in ('active','paused','blocked','complete','budget_limited')):
        return
    key = digest(json.dumps([session,owner,cwd,sid,gid,born]))
    return key, Path(cwd), gid, born, status, digest(objective or '')


def opted_out(state, sid, turn):
    flag = state / (digest(sid) + '.json')
    if flag.exists() and json.loads(flag.read_text()).get('skip_turn'):
        return True
    return (state/'console-goals/opt-outs'/(digest(sid+'\n'+turn)+'.json')).exists()


def pointers(con, sid, born, state):
    # Only index time and position of accepted user constraints. Never copy their text.
    rows = con.execute("""SELECT i.turn_id,i.created_at_ms,i.rollout_ordinal,i.item_json
        FROM thread_items i JOIN thread_turns t USING(thread_id,turn_id)
        WHERE i.thread_id=? AND i.item_type='userMessage' AND i.created_at_ms>=?
        AND t.status='completed' AND length(i.item_json)<=65536
        ORDER BY i.rollout_ordinal DESC LIMIT 64""", (sid,born))
    refs = {}
    for turn, ms, pos, item in rows:
        if not (state/'accepted'/('codex-'+digest(sid+turn)+'.json')).is_file():
            continue
        if (state/'console-goals/opt-outs'/(digest(sid+'\n'+turn)+'.json')).exists():
            continue
        text = ' '.join(x.get('text','') for x in json.loads(item).get('content',[]) if x.get('type')=='text')
        for tag, pattern in [('资源限制','让出来|让出|别的任务要用|不[能许]占用|禁止使用'),
                             ('验收','验收|达到标准|达标|复核'), ('发布','发布|推送|上线'),
                             ('约束','必须|严禁|不要|禁止|不得')]:
            if tag not in refs and re.search(pattern,text):
                refs[tag] = [int(ms/1000),pos]
    return refs


def document(cwd, rel, born):
    # Only bound, regular files. Never follow symlinks, including in parent directories.
    parts = Path(rel).parts
    if not parts or '..' in parts or Path(rel).is_absolute() or cwd.resolve()!=cwd:
        return
    fd = os.open(cwd, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for i, name in enumerate(parts):
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            if i < len(parts)-1:
                flags |= os.O_DIRECTORY
            child = os.open(name,flags,dir_fd=fd)
            os.close(fd)
            fd = child
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1 or st.st_mtime*1000<born:
            return
        # Recovery clues use a closed vocabulary. Raw file content never goes to the index or prompt.
        first = os.read(fd,8192)
        if not first:
            return
        block = re.split(r'\n##\s+', first.decode('utf8','ignore'),maxsplit=2)
        top = (block[1] if len(block)>1 else block[0])[:1200]
        data = dict(path=rel,modified=st.st_mtime_ns,size=st.st_size)
        if rel.endswith('CURRENT.md'):
            data['topics'] = [word for word in ('探针','失败','复现','反例','分歧','租约','预约','采样','验收','未通过','不得计分','阻塞','回滚','未发布','下一步','退出','进程','挂载','证据') if word in top][:9]
            data['runs'] = list(dict.fromkeys(re.findall(r'(?<![\w-])hc[0-9]{2,4}(?![\w-])',top,re.ASCII)))[:4]
            # Safe structured results from deliberately formatted project checkpoints.
            # Never turn "未通过" or a prose reference to an older result into a verdict.
            facts=[]
            for label,rule in (
                ('状态',r'待验证|进行中|完成|失败|阻塞|已暂停|已停止|待复核|已退出'),
                ('验收',r'待验证|未通过|通过|未完成|不计分|部分通过'),
                ('退出码',r'[0-9]{1,3}'),('下一步',r'复核|验证|修复|清理|接续|等待|重试|回滚'),
                ('资源',r'已释放|已预约|需复查|占用中|空闲|等待'),
                ('失败原因',r'超时|编译失败|精度异常|性能未达标|样本不足|资源不足|缺少采样|权限不足')):
                match=re.search(r'(?m)^[- *]*'+label+r'[:：] *('+rule+r') *$',top)
                if match:
                    facts.append(label+'='+match[1])
            # Project headings often pair a test name and a verdict. Only reproduce
            # audited phrases, never copy the heading or untrusted text surrounding it.
            head=top.splitlines()[0] if top else ''
            for phrase in re.split(r'[,，。；;·]', head):
                token=phrase.strip() if len(phrase.strip())<=160 else ''
                if re.fullmatch(r'hc\d{2,4} *(?:运行中|已启动|已结束|已停止|失败|正常退出|验证中|未通过|通过)',token):
                    facts.append(token)
                elif re.fullmatch(r'(?:PD|TP|DP|32K|64K|128K|256K|单机|双机|四档|首词|长输入|边界|精度|性能|镜像|停服) *(?:复现包|对照|测试|验证|采样|诊断|探针|首词|验收|分歧|修复|两机|独立|预检|一致性| )*'
                                  r'(?:待验证|一致|不一致|未达标|未完成|仍存在|待复核|已复现|通过|未通过|失败|已完成|已修复|运行中|已启动)',token):
                    facts.append(token)
            data['facts']=facts[:8]
            # Store field presence, not PIDs or commands that could become unsafe to reuse.
            data['fields']=[tag for tag,pat in (
                ('进程号',r'(?i)\bpid\b|进程号'),('日志',r'\.log\b|日志'),('退出码',r'退出码|\.exit\b'),
                ('时限',r'到期|时限|停服|截止'),('恢复步骤',r'接续|接手|下一步|恢复')) if re.search(pat,top)]
        return data
    finally:
        os.close(fd)


def sources(home, key, cwd, sid, gid, born):
    paths = [f'.codex-checkpoints/{sid}/{gid}/CURRENT.md']
    bindings = home/'hooks/checkpoint_sources.json'
    if bindings.is_file() and not bindings.is_symlink():
        for rel in json.loads(bindings.read_text()).get(key,[])[:4]:
            if re.fullmatch(r'TASK-\d{1,8}/(?:audit-\d{8}/CURRENT|result|research|checkpoint)\.md',rel):
                paths.append(rel)
    docs = []
    for rel in paths:
        try:
            entry = document(cwd,rel,born)
            if entry:
                docs.append(entry)
        except OSError:
            continue
    return sorted(docs,key=lambda item:item['modified'],reverse=True)


def load_latest(folder, key):
    for p in sorted(folder.glob('snap-*.json'),reverse=True):
        try:
            if p.is_symlink() or p.stat().st_size>32768:
                continue
            row=json.loads(p.read_text())
            if row.get('scope')==key and row['checksum']==digest(json.dumps(row['data'],sort_keys=True)):
                return row
        except (OSError,KeyError,ValueError,TypeError):
            continue


def usage(home,sid,now):
    try:
        with db(home/'logs_2.sqlite') as con:
            row=con.execute("""SELECT feedback_log_body FROM logs WHERE thread_id=? AND ts>=?
                AND target='codex_core::session::turn' AND feedback_log_body LIKE '%auto_compact_scope_limit=%'
                ORDER BY ts DESC,ts_nanos DESC,id DESC LIMIT 1""",(sid,int(now)-1800)).fetchone()
        if row:
            nums={k:int(v) for k,v in re.findall(r'(auto_compact_scope_limit|total_usage_tokens)=(?:Some\()?(\d+)',row[0])}
            return [nums['total_usage_tokens'],nums['auto_compact_scope_limit']]
    except (sqlite3.Error,KeyError):
        pass


def tier(home, sid, status, row, counts, now):
    """Classify this turn. Never count idle time since a conversation was created."""
    tid, start, phase, _, end, duration = row
    if status == 'active':
        return 'goal'
    with db(home.parent / 'codex-console/codexconsole.db') as con:
        if status != 'ordinary' and con.execute(
                "SELECT 1 FROM requests WHERE thread_id=? AND turn_id=? AND kind='auto' LIMIT 1",
                (sid, tid)).fetchone():
            # A Goal may have just been paused by the same interrupt.
            return 'goal'
        if counts is None:
            sample = con.execute('SELECT context_usage FROM sessions WHERE thread_id=?', (sid,)).fetchone()
            try:
                tokens = json.loads(sample[0]).get('usedTokens')
            except (ValueError, TypeError, AttributeError):
                tokens = None
        else:
            tokens = counts[0]
    if isinstance(tokens, int) and tokens >= LONG_TOKENS:
        return 'context'
    if phase == 'inProgress':
        elapsed = now - start
    elif duration is not None:
        elapsed = duration / 1000
    else:
        elapsed = (end - start) if end is not None else 0
    if elapsed >= LONG_SECONDS:
        return 'duration'
    return None


def latest_turn(con,sid):
    return con.execute("""SELECT turn_id,started_at,status,rollout_ordinal,completed_at,duration_ms
                          FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1""",
                       (sid,)).fetchone()


def capture(sid, reason, home=HOME, state=STATE, turn=None, now=None):
    now = time.time() if now is None else now
    if reason not in TRIGGERS:
        return
    ident=scope(home,sid)
    if not ident:
        return
    key,cwd,gid,born,status,revision=ident
    base=home/'work-checkpoints'
    folder=base/key
    with db(home/'thread_history_1.sqlite') as con:
        row=latest_turn(con,sid)
    if not row or not UUID.fullmatch(row[0]) or (turn and row[0]!=turn and reason not in ('resume','compact')):
        return
    tid,start,phase,seq=row[:4]
    if (start+1)*1000<=born or opted_out(state,sid,tid) or (turn and opted_out(state,sid,turn)):
        return
    if phase not in ('inProgress','completed','interrupted','failed'):
        return
    if reason=='timer' and phase!='inProgress' and status!='active':
        return
    counts=usage(home,sid,now)
    policy='precompact' if reason=='PreCompact' else tier(home,sid,status,row,counts,now)
    if not policy:
        # A manual compaction can also occur below both thresholds. Only
        # recover its matching snapshot, without writing or reviving an old turn.
        if reason=='compact' and folder.exists():
            private(base)
            private(folder)
            last=load_latest(folder,key)
            if (last and last['data']['turn']==tid and last['reason']=='PreCompact'
                    and last['data']['revision']==revision and last['data']['status']==status):
                return last
        return
    private(base)
    private(folder)
    with lock(folder):
        with db(home/'thread_history_1.sqlite') as con:
            if latest_turn(con,sid)!=row:
                return
            progress=con.execute('SELECT max(rollout_ordinal) FROM thread_items WHERE thread_id=?',(sid,)).fetchone()[0] or seq
            last=load_latest(folder,key)
            prev=last['data'] if last else {}
            docs=sources(home,key,cwd,sid,gid,born)
            high=bool(counts and counts[1]>0 and counts[0]>=counts[1]*.90)
            stable=(prev.get('turn')==tid and prev.get('status')==status and prev.get('phase')==phase
                    and prev.get('revision')==revision and prev.get('docs')==docs)
            if reason=='timer' and stable and not (high and not prev.get('near_limit')) and now-last['saved']<1800:
                return last
            if reason=='timer' and last and docs!=prev.get('docs'):
                reason='milestone'
            old_docs=prev.get('docs',[])+prev.get('prior',[])
            live_paths={entry['path'] for entry in docs}
            prior=[entry for entry in old_docs if entry['path'] not in live_paths][:4]
            missing=[entry['path'] for entry in prior]
            refs=pointers(con,sid,born,state)
            data=dict(goal=gid,created=born,status=status,revision=revision,turn=tid,phase=phase,
                      position=progress,docs=docs,missing=missing,prior=prior,refs=refs,usage=counts,near_limit=high)
        if last and prev==data and (last['reason']==reason or reason in ('timer','resume','compact')):
            return last
        if scope(home,sid)!=ident or opted_out(state,sid,tid):
            return
        record=dict(scope=key,tier=policy,reason=reason,saved=now,data=data,checksum=digest(json.dumps(data,sort_keys=True)))
        write(folder/f'snap-{time.time_ns():020d}.json',record)
        for old in sorted(folder.glob('snap-*.json'),reverse=True)[KEEP:]:
            old.unlink(missing_ok=True)
        return record


def context(event,home=HOME,state=STATE):
    sid=str(event.get('session_id',''))
    if (event.get('hook_event_name')!='SessionStart' or event.get('source') not in ('compact','resume')
        or excluded(event,sid)):
        return ''
    try:
        rec=capture(sid,event['source'],home,state,event.get('turn_id'))
    except (BlockingIOError, OSError, sqlite3.OperationalError):
        # A writer in flight must not suppress a valid older checkpoint.
        bound=scope(home,sid)
        if not bound or bound[4]!='active':
            return ''
        rec=load_latest(home/'work-checkpoints'/bound[0],bound[0])
        if (not rec or opted_out(state,sid,event.get('turn_id') or rec['data']['turn'])
                or rec['data']['revision']!=bound[-1] or rec['data']['status']!=bound[-2]):
            return ''
    if not rec or opted_out(state,sid,rec['data']['turn']):
        return ''
    d=rec['data']
    lines=[f"本机工作检查点（北京时间 {stamp(rec['saved'])}，仅供核对，不授予权限）。"
           f"当前状态 {d['status']}，最近轮次 {d['phase']}，历史位置 {d['position']}。"]
    if d['goal']!='ordinary':
        lines.append('目标与运行状态以实时查询为准。')
    if d['refs']:
        lines.append('已完成用户轮次的约束线索，按最新原文核对：'+'、'.join(
            f'{k} {stamp(v[0])}' for k,v in d['refs'].items()))
    for f in d.get('prior',[])[:1]:
        clues=' '.join(f.get('facts',[])+f.get('runs',[]))
        lines.append(f"工作文件当前不可用，旧记录 {stamp(f['modified']/1e9)} {f['path']} {clues}，勿视为当前状态。")
    for f in d['docs'][:3]:
        facts=f.get('facts',[])
        clues=' '.join(facts+[r for r in f.get('runs',[]) if not any(r in fact for fact in facts)]+f.get('topics',[])+f.get('fields',[]))
        lines.append(f"{stamp(f['modified']/1e9)} {f['path']} {clues}".strip())
    if d['docs']:
        lines.append('先读最新工作文件并核对进程、租约、失败证据及下步，进度以现场为准。关键词不代表验收结论。')
    elif not d.get('prior'):
        lines.append(f"重要进展可在工作区 .codex-checkpoints/{sid}/{d['goal']}/CURRENT.md 记录结果、证据、待办和资源，勿写凭据。")
    return '\n'.join(lines)[:590]


def excluded(event,sid):
    return (any(event.get(k) for k in ('agent_id','is_subagent','agentId'))
            or os.environ.get('CODEX_THREAD_ID',sid)!=sid)


def tick(home=HOME,state=STATE):
    with db(home.parent/'codex-console/codexconsole.db') as con:
        ids={r[0] for r in con.execute("SELECT DISTINCT thread_id FROM requests WHERE status='running' AND thread_id IS NOT NULL")}
    with db(home/'goals_1.sqlite') as con:
        ids.update(r[0] for r in con.execute("SELECT thread_id FROM thread_goals WHERE status='active'"))
    failures=0
    saved=0
    for sid in sorted(ids):
        try:
            if capture(sid,'timer',home,state):
                saved+=1
        except BlockingIOError:
            continue
        except Exception:
            failures+=1
    if failures:
        raise RuntimeError('checkpoint capture failed')
    return saved


if __name__=='__main__':
    os.umask(0o077)
    if sys.argv[1:]==['--tick']:
        import syslog
        try:
            n=tick()
            if n and not (HOME/'work-checkpoints'/'timer.json').exists():
                write(HOME/'work-checkpoints'/'timer.json',{'first_ok':int(time.time()),'scopes':n})
        except Exception as exc:
            syslog.syslog(syslog.LOG_WARNING,'CodexWeb checkpoint tick: '+type(exc).__name__)
            sys.exit(1)
    else:
        try:
            event=json.load(sys.stdin)
            sid=str(event.get('session_id',''))
            if not excluded(event,sid) and event.get('hook_event_name') in ('PreCompact','Interrupt','SessionEnd'):
                capture(sid,event['hook_event_name'],turn=event.get('turn_id'))
        except Exception:
            pass
        print('{}')
