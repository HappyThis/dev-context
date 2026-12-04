from types import SimpleNamespace

import pytest
from server import core, worker
from server.agent import Suggestion


def report(*items, message=""):
    return {"suggestions": list(items), "report_summary": "analysis", "message": message}


def decision(*approved):
    return {"decisions": [{"item": i, "approved": value} for i, value in enumerate(approved)]}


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


def test_trace_ingest_preserves_text_around_nuls(client):
    admin = auth(client, "admin@localhost", "integration-password")
    _, user = tenant(client, admin, "trace-nul")
    event = {
        "remotes": ["https://example.test/trace-nul.git"],
        "kind": "SessionEnd",
        "session_id": "nul-test",
        "event_id": "one",
        "occurred_at": "2026-12-04T12:00:00Z",
        "body": {"output": ["前\0后", {"key\0": r"\u0000", "key␀": "existing"}]},
    }
    first = client.post("/api/traces", headers=user, json=event)
    first.raise_for_status()
    assert client.post("/api/traces", headers=user, json=event).json() == {"duplicate": True}
    with core.connect() as db:
        row = db.execute("SELECT body FROM events WHERE seq=%s", (first.json()["seq"],)).fetchone()
    assert row["body"] == {"output": ["前␀后", {"key␀␀": r"\u0000", "key␀": "existing"}]}


def test_admin_can_search_customer_email_across_organizations(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "target-a8c")
    tenant(client, admin, "different")
    endpoint = "/api/accounts/search"
    assert client.get(endpoint, params={"q": "A8C"}, headers=user).status_code == 403
    result = client.get(endpoint, params={"q": " A8C "}, headers=admin)
    result.raise_for_status()
    account, = result.json()
    assert account["email"] == "target-a8c@example.test"
    assert account["org_id"] == org and account["org_name"] == "target-a8c"
    assert account["enabled"] and "password" not in account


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
        occurred_at="2026-12-04T12:00:00Z",
    )
    seq = cl.post("/api/traces", headers=user, json=payload).json()["seq"]
    assert cl.post("/api/traces", headers=user, json=payload).json()["duplicate"]
    projects = cl.get("/api/projects", headers=user).json()
    assert len(projects) == 3
    project = next(p["id"] for p in projects if p["remote"].endswith("/a"))
    endpoint = f"/api/projects/{project}"
    assert cl.get(endpoint + "/knowledge", headers=other).status_code == 404
    assert cl.post("/api/orgs", headers=user, json={"name": "no"}).status_code == 403
    make_run = lambda: cl.post(endpoint + "/analyze", headers=user, json={}).json()["id"]
    assert cl.post(endpoint + "/analyze", headers=user, json={}).status_code == 403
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
        non_code_context="The downstream team's settlement requirement comes from their request.",
        markdown="# Keep order_id",
        quote="Keep order_id",
        evidence_seq=seq,
    )
    for _ in (old, new):
        assert worker.once(lambda _: report(item))
    assert cl.post("/api/runs/" + new + "/approve", headers=user, json=decision(True)).status_code == 403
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
            "/api/runs/" + old + "/approve", headers=user, json=decision(True)
        ).status_code
        == 409
    )
    approve = "/api/runs/" + new + "/approve"
    assert cl.post(approve, headers=user, json=decision()).status_code == 422
    assert cl.post(run_url + "/preview", headers=user, json=decision(True)).status_code == 404
    result = cl.post(approve, headers=user, json=decision(True))
    assert result.status_code == 200, result.text
    assert cl.post(approve, headers=user, json=decision(True)).json() == result.json()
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
    assert cl.post(endpoint + "/analyze", headers=user, json={}).status_code == 409
    payload["event_id"] = "2"
    cl.post("/api/traces", headers=user, json=payload)
    delete = make_run()
    worker.once(lambda _: report(dict(item, action="archive", markdown="")))
    reply = cl.post(
        "/api/runs/" + delete + "/approve", headers=user, json=decision(True)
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
    assert "api/index.md" not in cl.get(endpoint + "/knowledge", headers=user).json()["files"]
    assert "api/compat.md" in core.archived_paths(project, reply.json()["head"])
    payload["event_id"] = "3"
    cl.post("/api/traces", headers=user, json=payload).raise_for_status()
    restore = make_run()
    assert worker.once(lambda _: report(item))
    restored = cl.post(f"/api/runs/{restore}/approve", headers=user, json=decision(True)).json()
    assert "api/compat.md" not in core.archived_paths(project, restored["head"])
    payload["event_id"] = "4"
    cl.post("/api/traces", headers=user, json=payload).raise_for_status()
    delete = make_run()
    assert worker.once(lambda _: report(dict(item, action="delete", markdown="", non_code_context=None)))
    removed = cl.post(f"/api/runs/{delete}/approve", headers=user, json=decision(True)).json()
    assert "api/compat.md" not in core.files_at(project, removed["head"])
    assert "api/compat.md" not in core.archived_paths(project, removed["head"])
    assert core.file_at(project, restored["head"], "api/compat.md") == item["markdown"]
    env = next(p["id"] for p in projects if p["remote"] == "@environment")
    assign_reviewer(cl, admin, org, env, user)
    assert cl.post(f"/api/projects/{env}/analyze", headers=user, json={}).status_code == 202
    account = cl.get("/api/me", headers=user).json()["id"]
    assert (
        cl.put(
            f"/api/orgs/{org}/accounts/{account}?enabled=false", headers=admin
        ).status_code
        == 200
    )
    assert cl.get("/api/me", headers=user).status_code == 401


def test_chat_uses_the_same_approval_and_checks_baseline(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "chat")
    project = cl.get("/api/projects", headers=user).json()[0]["id"]
    path = f"/api/projects/{project}"
    assign_reviewer(cl, admin, org, project, user)
    draft = {"path": "index.md", "baseline": "", "message": "Add the VPN rule"}
    run = cl.post(path + "/chat", headers=user, json=draft).json()["id"]
    assert cl.post(path + "/chat", headers=user, json=draft).status_code == 409
    item = dict(path="network/vpn.md", action="add", title="VPN", reason="Requested rule",
                markdown="# VPN", quote="Add the VPN rule", evidence_seq=None,
                non_code_context="Company access rules were given directly by the user.")
    assert worker.once(lambda _: report(item, message="Report ready"))
    assert not cl.get(path + "/knowledge", headers=user).json()["files"]
    turn = cl.get(path + "/chat", headers=user).json()[0]
    assert turn["reply"]["message"] == "Report ready" and turn["has_report"]
    assert "event: end" in cl.get("/api/runs/" + run + "/stream", headers=user).text
    assert cl.post("/api/runs/" + run + "/approve", headers=user, json=decision(True)).status_code == 200
    assert cl.get(path + "/knowledge", headers=user).json()["files"]["network/vpn.md"] == "# VPN"
    assert cl.post(path + "/chat", headers=user, json=draft).status_code == 409
    assert cl.post(path + "/chat", headers=user, json=dict(draft, path="../outside.md")).status_code == 422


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
        non_code_context="An external constraint.",
        markdown="ok",
        evidence_seq=1,
        quote="missing",
    )
    with pytest.raises(ValueError):
        worker.check([Suggestion.model_validate(suggestion)], SimpleNamespace(
            documents={}, trace=lambda seq: {"seq": seq, "body": {"prompt": "unrelated"}},
        ))
    with pytest.raises(ValueError, match="代码以外"):
        worker.check([Suggestion.model_validate(dict(suggestion, non_code_context=None))], SimpleNamespace(
            documents={}, trace=lambda seq: {"seq": seq, "body": {"prompt": "missing"}},
        ))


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
    doc = {"baseline": "", "path": "index.md", "message": "Add a test note"}
    assert (
        cl.post(f"/api/projects/{project}/chat", headers=user, json=doc).status_code
        == 403
    )
    assert (
        cl.post(f"/api/projects/{project}/chat", headers=reviewer, json=doc).status_code
        == 202
    )

    cl.put(f"/api/orgs/{org}/projects/{project}/reviewers", headers=admin, json={"accounts": []}).raise_for_status()
    assert not cl.get("/api/projects", headers=reviewer).json()[0]["can_approve"]
    assert cl.post(f"/api/projects/{project}/chat", headers=reviewer, json=doc).status_code == 403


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
        "occurred_at": "2026-12-04T13:00:00Z",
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
    worker.once(lambda _: report())
    last = post("/api/traces", dict(payload, event_id="2")).json()["seq"]
    stale = post(path, {}).json()["id"]
    post("/api/runs/" + r + "/approve", decision()).raise_for_status()
    assert cl.get("/api/runs/" + stale, headers=u).json()["status"] == "superseded"
    with core.connect() as c:
        run = c.execute(
            "SELECT * FROM runs WHERE project=%s AND status='queued'", (project,)
        ).fetchone()
        assert run["start_seq"] == first and run["end_seq"] == last
