#!/usr/bin/env python3
"""Fresh-container acceptance test. Uses only generated test credentials and official login starts."""
import argparse
import http.cookiejar
import json
import os
import re
import secrets
import subprocess
import tempfile
import time
from pathlib import Path
from urllib import error, request
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument('--image', default='leafsys1/codexweb:latest')
parser.add_argument('--port', type=int, default=18787)
parser.add_argument('--proxy-env-file', type=Path)
args = parser.parse_args()
origin = f'http://127.0.0.1:{args.port}'
name = 'codexweb-smoke-' + secrets.token_hex(4)
opener = request.build_opener(request.ProxyHandler({}), request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def docker(*argv, timeout=60):
    return subprocess.check_output(['docker', *argv], text=True, stderr=subprocess.STDOUT, timeout=timeout)

def call(path, body=None, timeout=35, method=None):
    headers = {'Origin': origin, 'x-codex-console': '1', 'x-codexweb-agy': '1'}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers['Content-Type'] = 'application/json'
    try:
        with opener.open(request.Request(origin + path, headers=headers, data=data, method=method), timeout=timeout) as response:
            raw = response.read()
            if response.headers.get('Content-Type', '').startswith('application/json'):
                return response.status, json.loads(raw)
            return response.status, raw
    except error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except (ValueError, OSError):
            return e.code, None

def expect(path, body=None, status=200, method=None):
    got, value = call(path, body, method=method)
    if got != status:
        code = value.get('error', {}).get('code') if isinstance(value, dict) and isinstance(value.get('error'), dict) else None
        raise RuntimeError(f'{path}: expected HTTP {status}, received {got}; error code {code}')
    return value

def wait_until(label, action, seconds=180):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            value = action()
            if value:
                return value
        except (OSError, error.URLError, RuntimeError, subprocess.SubprocessError):
            pass
        if docker('inspect', '--format', '{{.State.Running}}', name).strip() != 'true':
            raise RuntimeError('Test container stopped before readiness: ' + label)
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for {label}')

def ready(path, state):
    status, value = call(path)
    return status == 200 and isinstance(value, dict) and value.get('state') == state

def setup_token():
    logs = docker('logs', name)
    match = re.search(r'/setup#token=([A-Za-z0-9_-]+)', logs)
    return match.group(1) if match else None

with tempfile.TemporaryDirectory(prefix='codexweb-fresh-image-') as directory:
    root = Path(directory)
    state = root / 'state'
    workspace = root / 'workspace'
    state.mkdir()
    workspace.mkdir()
    home = root / 'node-home'
    home.mkdir(mode=0o700)
    (home / 'agent').mkdir()
    (home / 'agent' / '.marker').write_text('original-home')
    (workspace / 'mounted.txt').write_text('fresh-container-workspace\n')
    password = secrets.token_urlsafe(30)
    uid, gid = os.getuid() or 1000, os.getgid() or 1000
    argv = ['run', '-d', '--name', name,
            '--add-host', 'host.docker.internal:host-gateway',
            '-p', f'127.0.0.1:{args.port}:8787',
            '--mount', f'type=bind,source={home},target=/home/node',
            '-v', f'{workspace}:/workspace', '-v', f'{state}:/state',
            '-e', f'PUID={uid}', '-e', f'PGID={gid}',
            '-e', f'CC_PUBLIC_ORIGIN={origin}']
    if args.proxy_env_file:
        argv += ['--env-file', str(args.proxy_env_file)]
    argv.append(args.image)
    try:
        docker(*argv, timeout=60)
        wait_until('CodexWeb HTTP health', lambda: expect('/api/health').get('ok'))
        assert expect('/api/setup/state')['needed'] is True
        for path in ('/integrations/agy/', '/integrations/dsh/'):
            assert call(path)[0] in (401, 503), 'Uninitialized container exposed a protected integration'
        token = wait_until('one-time setup link', setup_token)
        auth = expect('/api/setup/finish', {'token': token, 'password': password, 'keyLabel': 'Fresh container test'})
        assert auth['auth']['admin']
        anonymous = request.build_opener(request.ProxyHandler({}))
        for path in ('/integrations/agy/', '/integrations/dsh/'):
            try:
                anonymous.open(origin + path, timeout=5)
                raise RuntimeError('Unauthenticated integration unexpectedly exposed')
            except error.HTTPError as exc:
                assert exc.code == 401
        print('Fresh owner setup and integration access guards passed', flush=True)
        # Exercise the actual compiled UI and the new persistent workspace APIs.
        html = expect('/')
        assert b'<html' in html and b'/assets/' in html
        for route in ('/agy/s/session-fixture', '/dsh/s/session-fixture'):
            assert expect(route) == html, f'Missing SPA route for {route}'
        for asset in re.findall(rb'(?:src|href)="(/assets/[^" ]+)"', html):
            assert expect(asset.decode())
        listing = expect('/api/files')
        assert listing['supportsTextEdit'] and listing['supportsHtmlPreview']
        expect('/api/files/create', {'path':'editor-fixture.txt','text':'initial'})
        doc=expect('/api/files/text?path=editor-fixture.txt')
        expect('/api/files/text', {'path':'editor-fixture.txt','text':'updated','revision':doc['revision']}, method='PUT')
        assert expect('/api/files/text?path=editor-fixture.txt')['text']=='updated'
        expect('/api/files/rename', {'path':'editor-fixture.txt','name':'renamed-fixture.txt'})
        assert expect('/api/files/text?path=renamed-fixture.txt')['text']=='updated'
        expect('/api/files/create', {'path':'preview-fixture.html','text':'<div>PREVIEW_FIXTURE</div>'})
        assert b'PREVIEW_FIXTURE' in expect('/api/files/html-preview?path=preview-fixture.html')
        root_project=expect('/api/projects', {'name':'Test project','path':'test-project','mode':'new'})['project']
        child_project=expect('/api/projects', {'name':'Subproject','path':'test-project/sub','mode':'new','parentId':root_project['id']})['project']
        assert child_project['parentId']==root_project['id']
        default_session=expect('/api/sessions', {'title':'Default fixture'})['session']
        child_session=expect('/api/sessions', {'title':'Project fixture','projectId':child_project['id']})['session']
        assert default_session['workspacePath'] != child_session['workspacePath']
        assert child_session['workspacePath']=='test-project/sub'
        assert expect('/api/sessions/'+child_session['id']+'/subagents')['agents']==[]
        print('Built Web assets, text edit/rename, HTML preview, nested projects and session selection passed', flush=True)

        wait_until('Codex bridge ready', lambda: ready('/api/codex/status', 'ready'))
        account = expect('/api/admin/codex/account')
        assert account['signedIn'] is False
        code = expect('/api/admin/codex/login', {'mode': 'deviceCode'})
        assert code['loginId'] and code['userCode'] and urlsplit(code['url']).scheme == 'https'
        assert urlsplit(code['url']).hostname in ('auth.openai.com','login.openai.com','openai.com','chatgpt.com')
        expect('/api/admin/codex/login/cancel', {'loginId': code['loginId']})
        version = expect('/api/codex/status')['version']
        assert version == '0.177.1'
        print(f'Fresh Codex {version} official device-code start/cancel passed', flush=True)
        wait_until('DSH native web sign-in', lambda: ready('/api/integrations/dsh/status', 'ready'))
        assert b'codexweb-dsh-session-navigation' in expect('/integrations/dsh/')
        search = expect('/integrations/dsh/api/session/search', {
            'type': 'client-request', 'rpcId': secrets.token_hex(16), 'method': 'session/search',
            'payload': {'args': {'request': {'query': 'codexweb-fresh-index-fixture'}}},
        })
        assert search['result']['ok'] is True
        print('DSH native WebUI authentication, session extension and full-text index passed', flush=True)
        print(docker('exec', '--user', 'node', name, 'python3', '/opt/codexweb/docker/check-dsh-native.py', timeout=125).strip(), flush=True)
        wait_until('official AGY bootstrap and gateway', lambda: ready('/api/integrations/agy/status', 'ready'), seconds=300)
        agy_page = expect('/integrations/agy/')
        assert b'Antigravity' in agy_page and b'./app.js' in agy_page
        for asset in ('app.js','app.css','logo.svg'):
            assert expect('/integrations/agy/'+asset), 'AGY static asset unavailable'
        print('AGY WebUI HTML and all static resources loaded through the authenticated gateway', flush=True)
        status = expect('/integrations/agy/api/status')
        assert status['authenticated'] is False and status['version']
        try:
            expect('/integrations/agy/api/login/start', {})
            def oauth():
                check = expect('/integrations/agy/api/login')
                if check['state'] == 'awaiting_code':
                    return check
                return None
            check = wait_until('Google official OAuth URL', oauth, seconds=45)
            assert urlsplit(check['authorizationUrl']).scheme == 'https'
            assert urlsplit(check['authorizationUrl']).hostname == 'accounts.google.com'
        finally:
            expect('/integrations/agy/api/login/cancel', {})
        print(f"Fresh AGY {status['version']} official Web login start/cancel passed", flush=True)
        assert docker('exec', '--user', 'node', name, 'cat', '/workspace/mounted.txt').strip() == 'fresh-container-workspace'
        docker('exec', '--user', 'node', name, 'sh', '-c', 'printf container-write > /workspace/created-in-container.txt')
        assert (workspace / 'created-in-container.txt').read_text() == 'container-write'
        assert docker('exec', '--user', 'node', name, 'cat', '/home/node/agent/.marker') == 'original-home'
        docker('exec', '--user', 'node', name, 'sh', '-ec', 'printf persistent > /home/node/agent/note')
        assert (home / 'agent' / 'note').read_text() == 'persistent'
        print('Host workspace read/write passed under non-root container user', flush=True)
        fixture_secret = secrets.token_urlsafe(24)
        subprocess.run(['docker','exec','-i','--user','node',name,'secret-tool','store','--label=CodexWeb container smoke fixture','codexweb-fixture','smoke'],
                       input=fixture_secret,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True,timeout=25)
        assert docker('exec','--user','node',name,'secret-tool','lookup','codexweb-fixture','smoke').strip() == fixture_secret
        print('Native Secret Service keyring accepted a synthetic local credential', flush=True)
        docker('stop', '-t', '15', name, timeout=40)
        docker('rm', name)
        docker(*argv, timeout=60)
        wait_until('CodexWeb recreation', lambda: expect('/api/health').get('ok'))
        assert expect('/api/setup/state')['needed'] is False
        assert docker('exec', '--user', 'node', name, 'realpath', '/home/node/agent').strip() == '/home/node/agent'
        assert docker('exec', '--user', 'node', name, 'cat', '/home/node/agent/note') == 'persistent'
        assert docker('exec', '--user', 'node', name, 'cat', '/home/node/agent/.marker') == 'original-home'
        assert docker('exec', '--user', 'node', name, 'cat', '/workspace/created-in-container.txt') == 'container-write'
        assert expect('/api/sessions/' + child_session['id'])['session']['workspacePath'] == 'test-project/sub'
        wait_until('DSH after restart', lambda: ready('/api/integrations/dsh/status', 'ready'))
        wait_until('AGY after restart', lambda: ready('/api/integrations/agy/status', 'ready'))
        assert expect('/integrations/agy/api/status')['version'] == status['version']
        assert docker('exec','--user','node',name,'secret-tool','lookup','codexweb-fixture','smoke').strip() == fixture_secret
        docker('exec','--user','node',name,'secret-tool','clear','codexweb-fixture','smoke')
        print('Persistent runtime state, keyring and both integrations after container recreation passed', flush=True)
        print('All fresh-container acceptance checks passed. Real account inference requires user authorization.', flush=True)
    except Exception:
        try:
            lines = docker('logs', name).splitlines()
            for line in lines[-80:]:
                if '[supervisor]' in line or '[AGY]' in line:
                    # These are application-owned generic diagnostics; strip any URL userinfo defensively.
                    print(re.sub(r'(https?://)[^/\s@]+@', r'\1[redacted]@', line), flush=True)
        except Exception:
            pass
        raise
    finally:
        # Only the uniquely named test container and its private temporary directories.
        subprocess.run(['docker','rm','-f',name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=40)
