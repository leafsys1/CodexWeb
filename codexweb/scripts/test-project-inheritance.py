#!/usr/bin/env python3
"""Opt-in native Codex smoke test. Uses only temporary files and a loopback model stub."""
import http.server
import json
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import time


CODEX = os.environ.get('CODEX_BIN', 'codex')


def native_skills(working_dir, env):
    with subprocess.Popen([CODEX, 'app-server', '--listen', 'stdio://'], cwd=working_dir,
                          env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, bufsize=1) as proc:
        lines = queue.Queue()

        def read():
            for line in proc.stdout:
                lines.put(line)
            lines.put(None)

        threading.Thread(target=read, daemon=True).start()

        def send(value):
            proc.stdin.write(json.dumps(value) + '\n')
            proc.stdin.flush()

        def receive(request_id):
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                line = lines.get(timeout=max(0.2, deadline - time.monotonic()))
                if line is None:
                    raise RuntimeError('Native app server closed before reply')
                value = json.loads(line)
                if value.get('id') == request_id:
                    if 'error' in value:
                        raise RuntimeError(value['error'])
                    return value['result']
            raise TimeoutError(f'No reply for request {request_id}')

        try:
            send({'id': 1, 'method': 'initialize', 'params': {'clientInfo': {'name': 'project-test', 'version': '1.0.0'}}})
            receive(1)
            send({'method': 'initialized', 'params': {}})
            send({'id': 2, 'method': 'skills/list', 'params': {'cwds': [str(working_dir)], 'forceReload': True}})
            data = receive(2)['data']
            return {s['name'] for item in data for s in item['skills'] if s['name'].startswith('cw-fixture-')}
        finally:
            proc.terminate()
            proc.wait(timeout=5)


def verify_rules(children, env):
    captured = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            captured.append(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
            # The request itself proves which rules were loaded. No model call or
            # generated content is needed, so stop the fixture after capture.
            self.send_response(400)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"error":{"message":"fixture completed request capture","type":"invalid_request_error"}}')

        def log_message(self, *_):
            pass

    with http.server.HTTPServer(('127.0.0.1', 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        config = ['-c', 'model_provider="fixture"', '-c', 'model_providers.fixture.name="fixture"',
                  '-c', f'model_providers.fixture.base_url="http://127.0.0.1:{server.server_port}/v1"',
                  '-c', 'model_providers.fixture.env_key="CW_FIXTURE_KEY"',
                  '-c', 'model_providers.fixture.wire_api="responses"',
                  '-c', 'model_providers.fixture.request_max_retries=0']
        try:
            for child, marker, other in children:
                captured.clear()
                result = subprocess.run([CODEX, 'exec', '--skip-git-repo-check', '--json',
                                         *config, '-m', 'gpt-5.4', 'Local project fixture.'],
                                        cwd=child, env=env, capture_output=True, text=True, timeout=30)
                if not captured:
                    raise RuntimeError(f'No local model request captured: {result.stderr[:800]}')
                request = b' '.join(captured)
                assert b'CW_FIXTURE_SHARED_RULE' in request
                assert marker.encode() in request
                assert other.encode() not in request
                print(f'{child.name}: common and own rules loaded; sibling rules excluded')
        finally:
            server.shutdown()


def main():
    with tempfile.TemporaryDirectory(prefix='cw-project-inheritance-') as directory:
        root = Path(directory) / '算子调优'
        mega = root / 'Mega Kernel 调优'
        flag = root / 'Flag Greams 算子开发'
        mega.mkdir(parents=True)
        flag.mkdir()
        for folder, name, marker in [(root, 'cw-fixture-common', 'CW_FIXTURE_SHARED_RULE'),
                                      (mega, 'cw-fixture-mega', 'CW_FIXTURE_MEGA_RULE'),
                                      (flag, 'cw-fixture-flag', 'CW_FIXTURE_FLAG_RULE')]:
            skill = folder / '.agents/skills' / name
            skill.mkdir(parents=True)
            (skill / 'SKILL.md').write_text(f'---\nname: {name}\ndescription: Local test fixture\n---\nFixture.\n')
            (folder / 'AGENTS.md').write_text(f'# {marker}\n')
        (root / 'knowedge.md').write_text('# Shared knowledge fixture\n')
        home = Path(directory) / 'codex-home'
        home.mkdir()
        env = dict(os.environ, CODEX_HOME=str(home), CW_FIXTURE_KEY='fixture-only')
        assert native_skills(mega, env) == {'cw-fixture-mega'}
        print('Without a shared Git root, only the child Skill is discovered.')
        subprocess.run(['git', 'init', '-q', str(root)], check=True)
        assert native_skills(mega, env) == {'cw-fixture-common', 'cw-fixture-mega'}
        assert native_skills(flag, env) == {'cw-fixture-common', 'cw-fixture-flag'}
        print('Shared Git root: both children discover their own and common Skills only.')
        verify_rules([(mega, 'CW_FIXTURE_MEGA_RULE', 'CW_FIXTURE_FLAG_RULE'),
                      (flag, 'CW_FIXTURE_FLAG_RULE', 'CW_FIXTURE_MEGA_RULE')], env)
        assert (mega / '../knowedge.md').resolve() == (flag / '../knowedge.md').resolve()
        print('Shared knowledge path is identical for both subprojects.')


if __name__ == '__main__':
    main()
