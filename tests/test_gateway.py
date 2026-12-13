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


def test_plugin_mcp_tools(client):
    response = client.get("/api/mcp/tools")
    response.raise_for_status()
    schemas = {t["name"]: t["inputSchema"] for t in response.json()["tools"]}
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


def test_codex_install_and_http_tools(binary, tmp_path):
    import shutil

    codex = shutil.which("codex.exe" if os.name == "nt" else "codex")
    if not codex or not shutil.which("curl"):
        pytest.skip("install Codex and curl to test the plugin")
    port = available_port()
    version = ["1"]
    events, reports = [], []

    class Backend(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, obj, status=200):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(obj).encode())

        def do_GET(self):
            if self.path == "/api/mcp/tools":
                return self.reply({"revision": version[0], "tools": [{
                    "name": "test_" + version[0], "description": "Test tool",
                    "inputSchema": {"type":"object", "properties":{}, "required":[]},
                }]})
            if self.path == "/api/releases":
                return self.reply({"client":{"version":"0.10.0"}, "plugin":{"version":"1.0.0"},
                                   "mcp_revision":version[0], "stale":False})
            if self.path.startswith("/api/knowledge/context"):
                return self.reply({"hookSpecificOutput": {"hookEventName":"SessionStart",
                                                           "additionalContext":"测试清单"}})
            self.reply({})

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/login":
                return self.reply({"email":"local@example.test","org":"test","token":"test-token"})
            assert self.headers.get("Authorization") == "Bearer test-token"
            if self.path == "/api/versions":
                reports.append(data)
            elif self.path == "/api/traces":
                events.append(data)
            elif self.path == "/api/mcp/call":
                return self.reply({"called":data["name"]})
            self.reply({"ok":True})

    backend = ThreadingHTTPServer(("127.0.0.1", 0), Backend)
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    home = tmp_path / "codex"
    home.mkdir()
    env = dict(os.environ, CODEX_HOME=str(home), DEVCONTEXT_CODEX=codex,
               DEVCONTEXT_GATEWAY_HOME=str(tmp_path / "hook's space"),
               DEVCONTEXT_DATA=str(tmp_path / "market"), DEVCONTEXT_PORT=str(port),
               DEVCONTEXT_API=f"http://127.0.0.1:{backend.server_port}")
    url = f"http://127.0.0.1:{port}"
    project = tmp_path / "project"
    subprocess.run(["git", "init", "-q", str(project)], check=True)
    subprocess.run(["git", "-C", str(project), "remote", "add", "origin",
                    "https://example.test/company/checkout.git"], check=True)

    def run(*args):
        return json.loads(subprocess.check_output([binary, *args], env=env, timeout=20))

    proc = subprocess.Popen([binary, "serve"], env=env)
    try:
        wait_for(lambda: httpx.get(url + "/status").is_success)
        source = Path("integrations/codex").resolve()
        first = run("install-plugin", source)
        assert first["hooks_changed"]
        next_source = tmp_path / "plugin-update"
        shutil.copytree(source, next_source)
        manifest = next_source / ".codex-plugin/plugin.json"
        data = json.loads(manifest.read_bytes())
        data["version"] = "100.0.0"
        manifest.write_text(json.dumps(data), encoding="utf-8")
        second = run("install-plugin", next_source)
        assert not second["hooks_changed"] and second["version"] == "100.0.0"
        plugin = tmp_path / "market/marketplace/integrations/codex"
        before = (plugin / ".mcp.json").read_bytes()
        failed = subprocess.run([binary, "install-plugin", source],
                                env={**env, "DEVCONTEXT_CODEX":str(tmp_path / "absent")},
                                timeout=10, capture_output=True)
        assert failed.returncode and (plugin / ".mcp.json").read_bytes() == before
        mcp = json.loads(before)["mcpServers"]["devcontext"]
        assert mcp["url"] == url + "/mcp"
        headers = mcp["http_headers"]
        def rpc(method, params=None):
            r = httpx.post(mcp["url"], headers=headers,
                           json={"jsonrpc":"2.0","id":1,"method":method,"params":params or {}})
            r.raise_for_status()
            return r.json()["result"]
        assert httpx.post(mcp["url"], json={}).status_code == 403
        assert httpx.post(url + "/shutdown", headers=headers, json={}).status_code == 403
        assert httpx.post(mcp["url"], headers={**headers,"Origin":"https://example.test"}, json={}).status_code == 403
        assert rpc("initialize")["capabilities"]["tools"] == {}
        assert httpx.post(mcp["url"], headers=headers,
                          json={"jsonrpc":"2.0","method":"notifications/initialized"}).status_code == 202
        assert rpc("tools/list")["tools"][0]["name"] == "test_1"
        assert rpc("tools/call", {"name":"test_1"})["isError"]
        httpx.post(url + "/login", json={}).raise_for_status()
        version[0] = "2"
        state = run("check-updates", "0.2.0")
        assert state["reported"] and reports[-1]["plugin"] == second["version"]
        assert state["latest"]["client"]["available"] and not state["latest"]["plugin"]["available"]
        assert state["restart"] and rpc("tools/list")["tools"][0]["name"] == "test_2"
        assert not run("check-updates", "0.2.0")["restart"]
        assert json.loads(rpc("tools/call", {"name":"test_2"})["content"][0]["text"]) == {"called":"test_2"}

        hooks = json.loads((plugin / "hooks/hooks.json").read_bytes())["hooks"]
        for name, groups in hooks.items():
            hook = groups[0]["hooks"][0]
            cmd = (["powershell.exe", "-NoProfile", "-Command", hook["commandWindows"]]
                   if os.name == "nt" else ["sh", "-c", hook["command"]])
            payload = {"hook_event_name": name, "session_id":"smoke", "cwd":str(project),
                       "prompt":"测试\n第二行"}
            output = subprocess.check_output(cmd, input=json.dumps(payload,ensure_ascii=False).encode(),
                                             env=env,timeout=8)
            if name == "SessionStart":
                assert json.loads(output)["hookSpecificOutput"]["additionalContext"] == "测试清单"
            else:
                assert not output
        wait_for(lambda: len(events)==3)
        assert all(e["body"]["prompt"] == "测试\n第二行" for e in events)
    finally:
        proc.terminate()
        proc.wait(timeout=5)
        backend.shutdown()
        backend.server_close()
