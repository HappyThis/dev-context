import os
from uuid import uuid4
import pytest
from fastapi.testclient import TestClient
from psycopg.conninfo import make_conninfo
from server import core, worker
from server.api import api


@pytest.fixture
def client(tmp_path, monkeypatch):
    namespace = "test_" + uuid4().hex
    dsn = os.environ["DATABASE_URL"]
    with core.connect() as c:
        c.execute("CREATE SCHEMA " + namespace)
    monkeypatch.setenv(
        "DATABASE_URL", make_conninfo(dsn, options="-c search_path=" + namespace)
    )
    monkeypatch.setattr(core, "DATA", tmp_path)
    monkeypatch.setenv("DEVCONTEXT_ADMIN_PASSWORD", "integration-password")
    try:
        with TestClient(api) as cl:
            yield cl
    finally:
        monkeypatch.setenv("DATABASE_URL", dsn)
        with core.connect() as c:
            c.execute("DROP SCHEMA " + namespace + " CASCADE")


def auth(cl, email, password):
    r = cl.post("/api/login", json=dict(email=email, password=password))
    assert r.status_code == 200, r.text
    cl.cookies.clear()
    return {"Authorization": "Bearer " + r.json()["token"]}


def tenant(cl, admin, name):
    org = cl.post("/api/orgs", json={"name": name}, headers=admin).json()["id"]
    email = name + "@example.test"
    r = cl.post(f"/api/orgs/{org}/accounts", json={"email": email}, headers=admin)
    assert r.status_code == 201, r.text
    return org, auth(cl, email, r.json()["initial_password"])


def assign_reviewer(cl, admin, org, project, user):
    account = cl.get("/api/me", headers=user).json()["id"]
    cl.put(
        f"/api/orgs/{org}/projects/{project}/reviewers",
        headers=admin,
        json={"accounts": [account]},
    ).raise_for_status()


def test_trace_review_publish_and_isolation(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "first")
    other_org, other = tenant(cl, admin, "second")
    remotes = [
        "git@example.com:demo/a.git",
        "https://example.com/demo/b.git",
        "https://example.com/demo/a",
    ]
    payload = dict(
        remotes=remotes,
        body={"prompt": "Keep order_id for downstream settlement"},
        kind="UserPromptSubmit",
        event_id="1",
        session_id="s",
    )
    seq = cl.post("/api/traces", headers=user, json=payload).json()["seq"]
    assert cl.post("/api/traces", headers=user, json=payload).json()["duplicate"]
    projects = cl.get("/api/projects", headers=user).json()
    assert len(projects) == 3
    project = next(p["id"] for p in projects if p["remote"].endswith("/a"))
    endpoint = f"/api/projects/{project}"
    assert cl.get(endpoint + "/knowledge", headers=other).status_code == 404
    assert cl.post("/api/orgs", headers=user, json={"name": "no"}).status_code == 403
    make_run = lambda: cl.post(endpoint + "/analyze", headers=user).json()["id"]
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 403
    account = cl.get("/api/me", headers=user).json()["id"]
    access = f"/api/orgs/{org}/projects/{project}/access"
    def set_role(role):
        cl.put(access, headers=admin, json={"roles": {account: role}}).raise_for_status()
    set_role("review")
    old = make_run()
    new = make_run()
    item = dict(
        path="api/compat.md",
        action="add",
        title="Keep order_id",
        reason="Downstream uses it",
        markdown="# Keep order_id",
        quote="Keep order_id",
        evidence_seq=seq,
    )
    for _ in (old, new):
        assert worker.once(lambda r: [item])
    assert cl.post("/api/runs/" + new + "/approve", headers=user, json={"accepted": [0]}).status_code == 403
    run_url = "/api/runs/" + new
    assert cl.get(run_url, headers=user).json()["suggestions"] == [item]
    for role in ["none", "read"]:
        set_role(role)
        for suffix in ["", "/events", "/stream"]:
            denied = cl.get(run_url + suffix, headers=user)
            assert denied.status_code == 403 and "Keep order_id" not in denied.text
        assert cl.get(endpoint + "/chat", headers=user).status_code == 403
        assert cl.get(endpoint + "/knowledge", headers=user).status_code == (403 if role == "none" else 200)
        assert cl.get("/api/search", headers=user, params={"repository": remotes[0]}).status_code == (403 if role == "none" else 200)
        entries = [p for p in cl.get("/api/projects", headers=user).json() if p["id"] == project]
        if role == "none":
            assert not entries
        else:
            assert entries[0]["current_run"] is None and entries[0]["active_run"] is None and entries[0]["pending"] == 0
    set_role("approve")
    assert cl.get("/api/runs/" + old, headers=user).json()["status"] == "superseded"
    assert (
        cl.post(
            "/api/runs/" + old + "/approve", headers=user, json={"accepted": [0]}
        ).status_code
        == 409
    )
    approve = "/api/runs/" + new + "/approve"
    assert cl.post(approve, headers=user, json={"accepted": [1]}).status_code == 422
    result = cl.post(approve, headers=user, json={"accepted": [0]})
    assert result.status_code == 200, result.text
    assert cl.post(approve, headers=user, json={"accepted": [0]}).status_code == 200
    assert (
        cl.get(
            "/api/search", headers=user, params={"repository": remotes[0], "q": "Keep"}
        ).json()[0]["text"]
        == item["markdown"]
    )
    library = f"/api/orgs/{org}/libraries/{project}/knowledge"
    assert cl.get(library, headers=admin).json()["files"]["api/compat.md"] == item["markdown"]
    assert cl.get(library, headers=user).status_code == 403
    assert cl.get(f"/api/orgs/{other_org}/libraries/{project}/knowledge", headers=admin).status_code == 404
    assert not cl.get(
        "/api/search", headers=other, params={"repository": remotes[0], "q": "Keep"}
    ).json()
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 409
    payload["event_id"] = "2"
    cl.post("/api/traces", headers=user, json=payload)
    delete = make_run()
    worker.once(lambda r: [dict(item, action="archive", markdown="")])
    reply = cl.post(
        "/api/runs/" + delete + "/approve", headers=user, json={"accepted": [0]}
    )
    assert reply.status_code == 200, reply.text
    assert (
        "api/compat.md"
        not in cl.get(endpoint + "/knowledge", headers=user).json()["files"]
    )
    assert (
        core.files_at(project, result.json()["head"])["api/compat.md"]
        == item["markdown"]
    )
    env = next(p["id"] for p in projects if p["remote"] == "@environment")
    assign_reviewer(cl, admin, org, env, user)
    assert cl.post(f"/api/projects/{env}/analyze", headers=user).status_code == 202
    account = cl.get("/api/me", headers=user).json()["id"]
    assert (
        cl.put(
            f"/api/orgs/{org}/accounts/{account}?enabled=false", headers=admin
        ).status_code
        == 200
    )
    assert cl.get("/api/me", headers=user).status_code == 401


def test_draft_chat_and_baseline_conflict(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "chat")
    project = cl.get("/api/projects", headers=user).json()[0]["id"]
    path = f"/api/projects/{project}"
    assign_reviewer(cl, admin, org, project, user)
    draft = {"path": "network/vpn.md", "baseline": "", "markdown": "# draft"}
    run = cl.post(
        path + "/chat", headers=user, json=dict(draft, message="rename")
    ).json()["id"]
    assert (
        cl.post(
            path + "/chat", headers=user, json=dict(draft, message="retry")
        ).status_code
        == 409
    )
    assert worker.once(lambda r: {"message": "renamed", "markdown": "# VPN"})
    assert not cl.get(path + "/knowledge", headers=user).json()["files"]
    assert (
        cl.get(path + "/chat", headers=user).json()[0]["reply"]["markdown"] == "# VPN"
    )
    assert "event: end" in cl.get("/api/runs/" + run + "/stream", headers=user).text
    assert (
        cl.put(
            path + "/file", headers=user, json=dict(draft, markdown="# VPN")
        ).status_code
        == 200
    )
    assert cl.put(path + "/file", headers=user, json=draft).status_code == 409
    assert (
        cl.put(
            path + "/file", headers=user, json=dict(draft, path="../outside.md")
        ).status_code
        == 422
    )


def test_git_identities_and_evidence():
    assert core.normalize_remote(
        "ssh://git@example.com/team/a.git"
    ) == core.normalize_remote("https://user:password@EXAMPLE.com/team/a.git")
    assert (
        core.normalize_remote("ssh://git@example.com:2222/team/a")
        != "example.com/team/a"
    )
    suggestion = dict(
        path="api/item.md",
        action="add",
        title="test",
        reason="test",
        markdown="ok",
        evidence_seq=1,
        quote="missing",
    )
    with pytest.raises(ValueError):
        worker.check([suggestion], [{"seq": 1, "body": {"prompt": "unrelated"}}], {})


def test_device_code_and_reviewer_permissions(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "device")
    device = cl.post("/api/devices/start").json()
    poll = lambda: cl.post(
        "/api/devices/poll", json={"device_code": device["device_code"]}
    )
    assert poll().json()["status"] == "pending"
    assert (
        cl.post(
            "/api/devices/authorize",
            json={"user_code": device["user_code"]},
            headers=user,
        ).status_code
        == 200
    )
    result = poll().json()
    assert result["org"] == org and result["email"] == "device@example.test"
    assert poll().status_code == 410
    project = cl.get("/api/projects", headers=user).json()[0]["id"]
    new = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "reviewer@example.test"},
        headers=admin,
    ).json()
    reviewer = auth(cl, new["email"], new["initial_password"])
    reviewer_id = cl.get("/api/me", headers=reviewer).json()["id"]
    cl.put(
        f"/api/orgs/{org}/projects/{project}/reviewers",
        json={"accounts": [reviewer_id]},
        headers=admin,
    ).raise_for_status()
    doc = {"baseline": "", "path": "network/test.md", "markdown": "# test"}
    assert (
        cl.put(f"/api/projects/{project}/file", headers=user, json=doc).status_code
        == 403
    )
    assert (
        cl.put(f"/api/projects/{project}/file", headers=reviewer, json=doc).status_code
        == 200
    )

    cl.put(f"/api/orgs/{org}/projects/{project}/reviewers", headers=admin, json={"accounts": []}).raise_for_status()
    assert not cl.get("/api/projects", headers=reviewer).json()[0]["can_approve"]
    assert cl.put(f"/api/projects/{project}/file", headers=reviewer, json=doc).status_code == 403


def test_approve_while_new_evidence_is_being_analyzed(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, u = tenant(cl, admin, "race")
    payload = {
        "remotes": ["git@example.test:demo/service.git"],
        "kind": "Stop",
        "session_id": "s",
        "body": {"prompt": "fact"},
        "event_id": "1",
    }
    post = lambda path, body: cl.post(path, headers=u, json=body)
    first = post("/api/traces", payload).json()["seq"]
    project = next(
        p["id"]
        for p in cl.get("/api/projects", headers=u).json()
        if p["remote"] != "@environment"
    )
    assign_reviewer(cl, admin, org, project, u)
    path = f"/api/projects/{project}/analyze"
    r = post(path, {}).json()["id"]
    worker.once(lambda _: [])
    last = post("/api/traces", dict(payload, event_id="2")).json()["seq"]
    stale = post(path, {}).json()["id"]
    post("/api/runs/" + r + "/approve", {"accepted": []}).raise_for_status()
    assert cl.get("/api/runs/" + stale, headers=u).json()["status"] == "superseded"
    with core.connect() as c:
        run = c.execute(
            "SELECT * FROM runs WHERE project=%s AND status='queued'", (project,)
        ).fetchone()
        assert run["start_seq"] == first and run["end_seq"] == last
