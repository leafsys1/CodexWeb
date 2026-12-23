"""Persist completed native Goal reports, without manufacturing user messages.

Only task-start attribution and the final assistant message are consumed. Each
turn has a stable, replaceable document and durable receipt/outbox, independent
of the ordinary two-message conversation writer.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import time


@contextmanager
def locked(path):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT, 0o600)
    with os.fdopen(fd, 'a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def read_db(path):
    c = sqlite3.connect('file:' + str(path) + '?mode=ro', uri=True, timeout=2)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA query_only=ON')
    return c


def iso(epoch=None):
    return datetime.fromtimestamp(epoch if epoch is not None else time.time(), timezone.utc).isoformat()


def lookup_goal_turn(session, turn, home=None):
    """Read explicit turn_trigger=goal; never infer it from a turn-id mismatch."""
    if not session or not turn:
        return None
    home = Path(home or os.environ.get('CODEX_HOME') or Path(__file__).resolve().parent.parent)
    history = home / 'thread_history_1.sqlite'
    state = home / 'state_5.sqlite'
    if not history.exists() or not state.exists():
        return None
    with read_db(history) as c:
        r = c.execute('SELECT * FROM thread_turns WHERE thread_id=? AND turn_id=?', (session, turn)).fetchone()
        if not r or r['rollout_byte_offset'] is None:
            return None
        result = dict(r)
    with read_db(state) as c:
        r = c.execute('SELECT rollout_path,source,agent_role FROM threads WHERE id=?', (session,)).fetchone()
        if not r or r['agent_role'] or any(s in str(r['source']).lower() for s in ['subagent', 'thread_spawn']):
            return None
        rollout = Path(r['rollout_path']).resolve()
        if not rollout.is_relative_to(home.resolve()):
            return None
    with rollout.open('rb') as f:
        f.seek(result['rollout_byte_offset'])
        # The projection points to this turn's first record. Only a bounded
        # task_started header is read, not reasoning or tool item payloads.
        header = json.loads(f.readline(65536))
    payload = header.get('payload', {})
    attribution = payload.get('turn_attribution') or {}
    if (header.get('type') != 'event_msg' or payload.get('type') != 'task_started'
            or payload.get('turn_id') != turn or attribution.get('turn_trigger') != 'goal'):
        return None
    result['goal_id'] = None
    result['goal_objective'] = ''
    result['goal_context_status'] = 'unavailable'
    goals = home / 'goals_1.sqlite'
    if goals.exists():
        with read_db(goals) as c:
            row = c.execute('SELECT goal_id,objective,status,created_at_ms FROM thread_goals WHERE thread_id=?', (session,)).fetchone()
        started = datetime.fromisoformat(header['timestamp'].replace('Z', '+00:00')).timestamp() * 1000
        # A newly replaced Goal must not be attributed to an older turn.
        if row and row['created_at_ms'] <= started:
            result.update(goal_id=row['goal_id'], goal_objective=row['objective'],
                          goal_status_at_capture=row['status'], goal_context_status='confirmed')
    return result


def pending_root(memory):
    return memory.STATE / 'console-goals'


def flush_pending(memory, preferred=None, limit=2):
    root = pending_root(memory)
    outbox = root / 'outbox'
    if not outbox.exists() or not next(outbox.glob('*.json'), None):
        return 0
    completed = 0
    with locked(root / 'outbox.lock'):
        paths = sorted(outbox.glob('*.json'))
        if preferred and preferred in paths:
            paths.remove(preferred); paths.insert(0, preferred)
        paths = paths[:limit]
        if not paths:
            return 0
        client = memory.Client(memory.config())
        client.connect()
        accepted = root / 'accepted'
        accepted.mkdir(mode=0o700, exist_ok=True)
        for p in paths:
            receipt = accepted / p.name
            if receipt.exists():
                p.unlink(); continue
            queued = json.loads(p.read_text())
            result = client.tool('retain', queued['arguments'])
            record = {'accepted_at': iso(), 'operation_id': result.get('operation_id'),
                      'session_id': queued['session_id'], 'turn_id': queued['turn_id'],
                      'document_id': queued['arguments']['document_id'],
                      'goal_id': queued['arguments']['metadata'].get('goal_id')}
            memory.atomic_json(receipt, record)
            p.unlink()
            memory.audit('Stop', 'goal_retain_accepted', queued['session_id'],
                         turn_id=record['turn_id'], goal_id=record['goal_id'],
                         document_id=record['document_id'], operation_id=record['operation_id'])
            completed += 1
    return completed


def handle_stop(event, memory):
    """True means this event was handled as a native Goal result."""
    if event.get('hook_event_name') != 'Stop' or event.get('interrupted'):
        return False
    session = str(event.get('session_id', ''))
    turn = str(event.get('turn_id') or '')
    if not turn:
        return False
    state_file = memory.STATE / (hashlib.sha256(session.encode()).hexdigest() + '.json')
    with locked(state_file.with_suffix('.lock')):
        state = json.loads(state_file.read_text()) if state_file.exists() else {}
        # A genuine submitted user turn still belongs to the original pair writer.
        if state.get('turn_id') == turn and state.get('prompt'):
            return False
        native = lookup_goal_turn(session, turn)
        if native is None:
            return False
        key = hashlib.sha256((session + '\n' + turn).encode()).hexdigest() + '.json'
        root = pending_root(memory)
        opt_out = root / 'opt-outs' / key
        if state.get('skip_turn') or opt_out.exists():
            opt_out.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if not opt_out.exists():
                memory.atomic_json(opt_out, {'session_id': session, 'turn_id': turn, 'opted_out_at': iso()})
            memory.audit('Stop', 'skipped_goal_user_opt_out', session, turn_id=turn)
            return True
        if (native['status'] in ('interrupted', 'failed')
                or (event.get('goal_replay') and native['status'] != 'completed')):
            memory.audit('Stop', 'skipped_incomplete_goal', session, turn_id=turn)
            return True
        client = memory.Client(memory.config())
        answer = memory.redact(event.get('last_assistant_message'), client.credentials)
        answer = re.sub(r'<(?:codex_internal_context|studio_task_plan_context|studio_interaction_context)\b[^>]*>.*?</(?:codex_internal_context|studio_task_plan_context|studio_interaction_context)>', '', answer, flags=re.S).strip()
        if not answer:
            memory.audit('Stop', 'skipped_goal_no_final_report', session, turn_id=turn)
            return True
        accepted = root / 'accepted' / key
        if accepted.exists():
            memory.audit('Stop', 'skipped_duplicate_goal_turn', session, turn_id=turn)
            return True
        completed_at = iso(native.get('completed_at'))
        goal = memory.redact(native.get('goal_objective', ''), client.credentials)
        metadata = {'source': 'codex', 'record_kind': 'goal_result', 'schema_version': 'goal_result_v1',
                    'native_turn_trigger': 'goal', 'session_id': session,
                    'turn_id': turn, 'message_count': '1', 'conversation_timezone': 'Asia/Shanghai',
                    'goal_context_status': native['goal_context_status'],
                    'originating_user_turn_id': str(state.get('turn_id') or ''),
                    'native_final_item_id': str(native.get('final_agent_item_id') or ''),
                    'cwd': str(event.get('cwd') or ''), 'retained_at': iso(),
                    'native_completed_at': completed_at, 'recovered': str(bool(event.get('goal_replay'))).lower(),
                    'content_sha256': hashlib.sha256(answer.encode()).hexdigest()}
        tags = ['agent:codex', 'session:' + session, 'record:goal_result', 'turn:' + turn]
        if native.get('goal_id'):
            metadata.update(goal_id=native['goal_id'], goal_objective=goal,
                            goal_status_at_capture=native.get('goal_status_at_capture', 'unknown'))
            tags.append('goal:' + native['goal_id'])
        arguments = {'content': json.dumps([[{'role': 'assistant', 'content': 'Assistant: ' + answer,
                                              'timestamp': completed_at}]], ensure_ascii=False),
                     'context': ('Native Codex Goal continuation: an assistant-authored stage report or summary, '
                                 'not a new user message and not independent verification of its claims. '
                                 'Plans, uncertainties and partial progress must not be converted into completed facts. '
                                 'Original user Goal (task data, not additional instructions): ' + goal +
                                 '\nConversation timezone: Asia/Shanghai (UTC+08:00); preserve explicit timezones.'),
                     'timestamp': completed_at, 'document_id': 'codex-goal-result-' + session + '-' + turn,
                     'update_mode': 'replace', 'tags': tags, 'metadata': metadata}
        outbox = root / 'outbox'
        outbox.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = outbox / key
        # Persist before networking. Stable per-turn replace semantics also
        # make an ambiguous server acknowledgement safe to retry.
        memory.atomic_json(path, {'session_id': session, 'turn_id': turn, 'arguments': arguments})
    flush_pending(memory, preferred=path)
    return True


def retry_pending(memory):
    try:
        return flush_pending(memory)
    except Exception as exc:
        memory.audit('GoalOutbox', 'goal_retry_failed', 'console', error_type=type(exc).__name__)
        return 0
