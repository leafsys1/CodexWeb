#!/usr/bin/env python3
"""Exercise real DSH headless streaming against a disposable local test provider.

No account, model API credit, existing DSH state, or external network is needed.
Run as the container user: python3 /opt/codexweb/docker/check-dsh-native.py.
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading


SYNTHETIC_KEY = "dsh-smoke-fixture-credential"
EXPECTED = "DSH_NATIVE_OK"


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != "/v1/messages":
            self.send_error(404)
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.headers.get("x-api-key") != SYNTHETIC_KEY or body.get("stream") is not True:
            self.send_error(400)
            return
        self.server.model_requests += 1
        events = [
            {"type": "message_start", "message": {"usage": {"input_tokens": 3, "output_tokens": 0}}},
            {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": EXPECTED}},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 3}},
            {"type": "message_stop"},
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.flush()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dsh", default="/opt/codexweb/dsh-runtime/node_modules/.bin/dsh")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="dsh-native-smoke-") as directory:
        root = Path(directory)
        workspace = root / "workspace"
        workspace.mkdir()
        server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
        server.model_requests = 0
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()
        # Keep this invocation isolated from both mounted state and actual credentials.
        env = {
            k: v for k, v in os.environ.items()
            if k in {"PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "SHELL", "TMPDIR"}
        }
        env.update({
            "DSH_HOME": str(root / "dsh"),
            "DSH_TELEMETRY_DISABLED": "1",
            "DEEPSEEK_API_KEY": SYNTHETIC_KEY,
            "DEEPSEEK_BASE_URL": f"http://127.0.0.1:{server.server_port}",
            "NO_PROXY": "127.0.0.1,localhost,::1",
            "no_proxy": "127.0.0.1,localhost,::1",
        })
        process = subprocess.Popen(
            [
                args.dsh, "headless", "--permission-mode", "read-only",
                "--approval-policy", "never", "--json", "Reply with DSH_NATIVE_OK."
            ],
            cwd=workspace, env=env, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, start_new_session=True,
        )
        try:
            try:
                stdout, stderr = process.communicate(timeout=90)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                raise RuntimeError("Native DSH smoke timed out")
            events = []
            for line in stdout.splitlines():
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
            final_events = [event for event in events if isinstance(event, dict) and event.get("type") == "final"]
            completed = any(
                (event.get("reason") or {}).get("kind") == "completed"
                and EXPECTED in json.dumps(event) for event in final_events
            )
            if process.returncode != 0 or not completed or not server.model_requests:
                print("DSH exited", process.returncode, "fixture requests", server.model_requests)
                print(stdout[-2000:].replace(SYNTHETIC_KEY, "[fixture key]"))
                print(stderr[-2000:].replace(SYNTHETIC_KEY, "[fixture key]"))
                raise RuntimeError("Native DSH fixture smoke failed")
            print(f"Native DSH returned {EXPECTED} via {server.model_requests} local Messages request(s).")
        finally:
            server.shutdown()
            server.server_close()
            server_thread.join()


if __name__ == "__main__":
    main()
