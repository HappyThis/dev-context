"""Exercise durable hook delivery using isolated Codex metadata and Git repos."""

import json
import os
import socket
import sqlite3
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import httpx
import pytest


def available_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(predicate):
    for _ in range(100):
        try:
            if predicate():
                return
        except httpx.TransportError:
            pass
        time.sleep(0.15)
    pytest.fail("Gateway did not reach the expected state")


@pytest.fixture
def binary():
    binary = Path(os.environ.get("CARGO_TARGET_DIR", "apps/gateway/target")) / "debug" / (
        "devcontext-gateway.exe" if os.name == "nt" else "devcontext-gateway"
    )
    if not binary.exists():
        pytest.skip("Build the Rust Gateway before testing IPC")
    return binary


def test_plugin_mcp_tools(binary, tmp_path):
    result = subprocess.run(
        [str(binary), "mcp"],
        env={**os.environ, "DEVCONTEXT_GATEWAY_HOME": str(tmp_path)},
        input='{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
        capture_output=True,
        encoding="utf-8",
        timeout=15,
        check=True,
    )
    schemas = {t["name"]: t["inputSchema"] for t in json.loads(result.stdout)["result"]["tools"]}
    assert set(schemas) == {"read_knowledge", "write_knowledge", "search_archive"}
    assert all("project" in schema["required"] for schema in schemas.values())
    assert set(schemas["write_knowledge"]["properties"]["action"]["enum"]) == {
        "write", "delete", "archive", "restore"
    }


def test_offline_replay_and_multiroot(binary, tmp_path):
    captures = []
    online = threading.Event()
    revoked = threading.Event()

    class Backend(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            assert self.path == "/api/me"
            assert self.headers["Authorization"] == "Bearer test-token"
            self.send_response(401 if revoked.is_set() else 200 if online.is_set() else 503)
            self.end_headers()

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/login":
                response = {
                    "email": "local@example.test",
                    "org": "org1",
                    "token": "test-token",
                }
                code = 200
            elif online.is_set():
                assert self.headers["Authorization"] == "Bearer test-token"
                captures.append(data)
                response = {"ok": True}
                code = 200
            else:
                response = {}
                code = 503
            self.send_response(code)
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())

    backend = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    codex = tmp_path / "codex"
    codex.mkdir()
    with sqlite3.connect(codex / "state_5.sqlite") as db:
        db.executescript(
            "CREATE TABLE threads(id,project_id); CREATE TABLE project_roots(project_id,path,position); INSERT INTO threads VALUES('session','proj');"
        )
        for i, name in enumerate(["orders", "billing", "notes"]):
            root = tmp_path / name
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            if name != "notes":
                subprocess.run(
                    [
                        "git",
                        "-C",
                        str(root),
                        "remote",
                        "add",
                        "origin",
                        f"git@example.test:group/{name}.git",
                    ],
                    check=True,
                )
            db.execute("INSERT INTO project_roots VALUES('proj',?,?)", (str(root), i))
    port = available_port()
    env = dict(
        os.environ,
        CODEX_HOME=str(codex),
        DEVCONTEXT_GATEWAY_HOME=str(tmp_path / "data"),
        DEVCONTEXT_PORT=str(port),
        DEVCONTEXT_API=f"http://127.0.0.1:{backend.server_port}",
    )
    endpoint = f"http://127.0.0.1:{port}"

    def start():
        p = subprocess.Popen([str(binary), "serve"], env=env)
        wait_for(lambda: httpx.get(endpoint + "/status").is_success)
        return p

    def hook(session="session", cwd=None):
        subprocess.run(
            [str(binary), "hook"],
            env=env,
            text=True,
            input=json.dumps(
                {
                    "session_id": session,
                    "cwd": str(cwd or tmp_path / "notes"),
                    "turn_id": "turn",
                    "hook_event_name": "UserPromptSubmit",
                    "prompt": "synthetic",
                }
            ),
            check=True,
        )

    p = start()
    try:
        httpx.post(
            endpoint + "/login",
            json={"email": "local@example.test", "password": "example"},
        ).raise_for_status()
        hook()
        hook()
        assert httpx.get(endpoint + "/status").json()["queued"] == 1
        with sqlite3.connect(tmp_path / "data" / "gateway.sqlite") as db:
            payload, captured = db.execute("SELECT q.payload,a.captured FROM queue q JOIN activity a USING(backend,org,event_key)").fetchone()
            assert json.loads(payload)["occurred_at"] == captured
        subprocess.run([str(binary), "stop"], env=env, check=True)
        p.wait(timeout=5)
        online.set()
        p = start()
        wait_for(lambda: httpx.get(endpoint + "/status").json()["queued"] == 0)
        assert len(captures) == 1 and len(captures[0]["remotes"]) == 2
        assert captures[0]["occurred_at"] == captured
        assert len(httpx.get(endpoint + "/status").json()["repositories"]) == 2
        assert httpx.post(endpoint + "/capture", json={}).status_code == 403
        hook("unmapped-thread", tmp_path / "orders")
        wait_for(lambda: len(captures) == 2)
        assert len(captures[1]["remotes"]) == 1 and "orders" in captures[1]["remotes"][0]
        hook("unmapped-no-git", tmp_path / "notes")
        assert len(httpx.get(endpoint + "/status").json()["activity"]) == 2
        online.clear()
        wait_for(lambda: httpx.get(endpoint + "/status").json()["backend_unavailable"])
        assert httpx.get(endpoint + "/status").json()["email"] == "local@example.test"
        revoked.set()
        wait_for(lambda: httpx.get(endpoint + "/status").json()["email"] is None)
    finally:
        p.terminate()
        p.wait(timeout=5)
        backend.shutdown()
        backend.server_close()
