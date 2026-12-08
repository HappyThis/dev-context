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
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 403
    # Web chat has been removed.
    assert cl.get(endpoint + "/chat", headers=user).status_code == 404

    account = cl.get("/api/me", headers=user).json()["id"]
    access = f"/api/orgs/{org}/projects/{project}/access"

    def set_role(role):
        cl.put(access, headers=admin, json={"roles": {account: role}}).raise_for_status()

    # Removed 'review' tier is rejected.
    assert cl.put(access, headers=admin, json={"roles": {account: "review"}}).status_code == 422

    set_role("approve")
    proj_view = next(p for p in cl.get("/api/projects", headers=user).json() if p["id"] == project)
    assert proj_view["pending_events"] == 1 and proj_view["pending_sessions"] == 1

    make_run = lambda: cl.post(endpoint + "/analyze", headers=user).json()["id"]
    first_run = make_run()
    # Calling analyze again while already queued returns the active run.
    assert make_run() == first_run

    item = dict(
        path="external/compat.md",
        action="add",
        title="Keep order_id",
        reason="Downstream settlement depends on order_id",
        non_code_context="External finance settlement service is outside this repository.",
        markdown="# Keep order_id\n\nDownstream settlement requires `order_id`.",
        quote="Keep order_id",
        evidence_seq=seq,
    )
    assert worker.once(lambda _: report(item))

    run_url = "/api/runs/" + first_run
    assert cl.get(run_url, headers=user).json()["suggestions"] == [item]
    for role in ["none", "read"]:
        set_role(role)
        for suffix in ["", "/events", "/stream"]:
            denied = cl.get(run_url + suffix, headers=user)
            assert denied.status_code == 403 and "Keep order_id" not in denied.text
        assert cl.get(endpoint + "/knowledge", headers=user).status_code == (403 if role == "none" else 200)
        assert cl.get("/api/search", headers=user, params={"repository": remotes[0]}).status_code == (403 if role == "none" else 200)
        entries = [p for p in cl.get("/api/projects", headers=user).json() if p["id"] == project]
        if role == "none":
            assert not entries
        else:
            assert entries[0]["current_run"] is None and entries[0]["active_run"] is None and entries[0]["pending"] == 0

    set_role("approve")
    approve = "/api/runs/" + first_run + "/approve"
    assert cl.post(approve, headers=user, json=decision()).status_code == 422
    result = cl.post(approve, headers=user, json=decision(True))
    assert result.status_code == 200, result.text
    assert cl.post(approve, headers=user, json=decision(True)).json() == result.json()

    assert (
        cl.get("/api/search", headers=user, params={"repository": remotes[0], "q": "Keep order_id"}).json()[0]["text"]
        == item["markdown"]
    )
    library = f"/api/orgs/{org}/libraries/{project}/knowledge"
    assert cl.get(library, headers=admin).json()["files"]["external/compat.md"] == item["markdown"]
    assert cl.get(library, headers=user).status_code == 403
    assert cl.get(f"/api/orgs/{other_org}/libraries/{project}/knowledge", headers=admin).status_code == 404
    assert not cl.get("/api/search", headers=other, params={"repository": remotes[0], "q": "Keep"}).json()
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 409

    # Modify then delete via approval, verifying Git history remains inspectable.
    payload["event_id"] = "2"
    cl.post("/api/traces", headers=user, json=payload).raise_for_status()
    mod_run = make_run()
    modified = dict(item, action="modify", markdown="# Keep order_id\n\nUpdated rule for v2.")
    assert worker.once(lambda _: report(modified))
    mod_res = cl.post(f"/api/runs/{mod_run}/approve", headers=user, json=decision(True))
    assert mod_res.status_code == 200
    history = cl.get(endpoint + "/knowledge/history", headers=user, params={"path": "external/compat.md"}).json()
    assert len(history["revisions"]) == 2
    old_doc = cl.get(
        endpoint + "/knowledge/history",
        headers=user,
        params={"path": "external/compat.md", "revision": result.json()["head"]},
    ).json()
    assert old_doc["text"] == item["markdown"]

    payload["event_id"] = "3"
    cl.post("/api/traces", headers=user, json=payload).raise_for_status()
    del_run = make_run()
    assert worker.once(lambda _: report(dict(item, action="delete", markdown="", non_code_context=None)))
    removed = cl.post(f"/api/runs/{del_run}/approve", headers=user, json=decision(True)).json()
    assert "external/compat.md" not in core.files_at(project, removed["head"])
    assert "external/index.md" not in cl.get(endpoint + "/knowledge", headers=user).json()["files"]
    assert core.file_at(project, mod_res.json()["head"], "external/compat.md") == modified["markdown"]

    env_project = next(p for p in cl.get("/api/projects", headers=user).json() if p["remote"] == "@environment")
    env = env_project["id"]
    assign_reviewer(cl, admin, org, env, user)
    env_after = next(p for p in cl.get("/api/projects", headers=user).json() if p["id"] == env)
    assert env_after["pending_events"] == 0 and env_after["pending_sessions"] == 0
    assert cl.post(f"/api/projects/{env}/analyze", headers=user).status_code == 400
    # @environment still supports manual curation via temporary write grant + global read
    cl.post(f"/api/projects/{env}/write-grant", headers=user, json={"duration_minutes": 15}).raise_for_status()
    cl.post(
        "/api/knowledge/write",
        headers=user,
        json={
            "repository": "@environment",
            "action": "write",
            "path": "operations/shared.md",
            "markdown": "# 全组织共享规范\n\n统一使用内网镜像源。\n",
        },
    ).raise_for_status()
    assert "operations/shared.md" in cl.get(f"/api/projects/{env}/knowledge", headers=user).json()["files"]

    assert cl.put(f"/api/orgs/{org}/accounts/{account}?enabled=false", headers=admin).status_code == 200
    assert cl.get("/api/me", headers=user).status_code == 401


def test_temporary_write_grant_and_direct_agent_edit(client, monkeypatch):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, approver = tenant(cl, admin, "grant-org")
    dev_created = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "dev@example.test"},
        headers=admin,
    ).json()
    dev = auth(cl, dev_created["email"], dev_created["initial_password"])
    dev_id = cl.get("/api/me", headers=dev).json()["id"]

    repo = "https://example.test/team/orders.git"
    cl.post(
        "/api/traces",
        headers=dev,
        json={
            "remotes": [repo],
            "kind": "UserPromptSubmit",
            "session_id": "s1",
            "event_id": "e1",
            "occurred_at": "2026-12-04T12:00:00Z",
            "body": {"prompt": "Deployed at prod.orders.internal"},
        },
    ).raise_for_status()
    project = next(
        p["id"] for p in cl.get("/api/projects", headers=approver).json() if p["remote"].endswith("/orders")
    )
    assign_reviewer(cl, admin, org, project, approver)

    write_payload = {
        "repository": repo,
        "action": "write",
        "path": "deployment/prod.md",
        "markdown": "# 生产部署\n\n域名：`prod.orders.internal`",
    }
    # Default: even approver cannot write via Agent MCP without an active temporary grant.
    assert cl.post("/api/knowledge/write", headers=approver, json=write_payload).status_code == 403
    assert cl.post("/api/knowledge/write", headers=dev, json=write_payload).status_code == 403
    # Non-approver cannot grant temporary write access.
    assert cl.post(f"/api/projects/{project}/write-grant", headers=dev, json={"duration_minutes": 15}).status_code == 403

    # Approver grants temporary 30m write access to dev.
    granted = cl.post(
        f"/api/projects/{project}/write-grant",
        headers=approver,
        json={"account_id": dev_id, "duration_minutes": 30, "note": "整理部署信息"},
    )
    assert granted.status_code == 201, granted.text
    assert granted.json()["active_grant"]["account_id"] == dev_id

    # Dev inspects files & grant via gateway endpoint, then writes directly to bare Git.
    info = cl.get("/api/knowledge/files", headers=dev, params={"repository": repo}).json()
    assert info["write_grant"]["account_id"] == dev_id

    # Reject invalid custom category folder and plaintext secret.
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(write_payload, path="custom/prod.md"),
    ).status_code == 422
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(write_payload, markdown="# Secret\n\nsk-live-1234567890abcdefghij123456"),
    ).status_code == 422

    # Valid direct write succeeds.
    written = cl.post("/api/knowledge/write", headers=dev, json=write_payload)
    assert written.status_code == 200, written.text
    head1 = written.json()["head"]
    assert cl.get(f"/api/projects/{project}/knowledge", headers=dev).json()["files"]["deployment/prod.md"] == write_payload["markdown"]

    # Stale baseline check prevents silent overwrite.
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(write_payload, baseline="", markdown="# Updated"),
    ).status_code == 409

    # Capacity limit enforced on direct write.
    monkeypatch.setenv("DEVCONTEXT_KNOWLEDGE_BYTES", "200")
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(write_payload, baseline=head1, markdown="# Big\n\n" + "x" * 300),
    ).status_code == 409
    monkeypatch.delenv("DEVCONTEXT_KNOWLEDGE_BYTES", raising=False)

    # Delete via grant works and records audit commit.
    deleted = cl.post(
        "/api/knowledge/write",
        headers=dev,
        json={"repository": repo, "action": "delete", "path": "deployment/prod.md", "baseline": head1},
    )
    assert deleted.status_code == 200
    assert "deployment/prod.md" not in cl.get(f"/api/projects/{project}/knowledge", headers=dev).json()["files"]

    # Revoking grant immediately blocks further writes.
    assert cl.delete(f"/api/projects/{project}/write-grant", headers=approver).status_code == 200
    assert cl.post("/api/knowledge/write", headers=dev, json=write_payload).status_code == 403

    # Re-grant, then test automatic expiration & cascade revocation when role downgraded to none.
    cl.post(
        f"/api/projects/{project}/write-grant",
        headers=approver,
        json={"account_id": dev_id, "duration_minutes": 15},
    ).raise_for_status()
    with core.connect() as db:
        db.execute("UPDATE knowledge_write_grants SET expires_at=now()-interval '1 second' WHERE project=%s", (project,))
    assert cl.post("/api/knowledge/write", headers=dev, json=write_payload).status_code == 403

    cl.post(
        f"/api/projects/{project}/write-grant",
        headers=approver,
        json={"account_id": dev_id, "duration_minutes": 15},
    ).raise_for_status()
    cl.put(
        f"/api/orgs/{org}/projects/{project}/access",
        headers=admin,
        json={"roles": {dev_id: "none"}},
    ).raise_for_status()
    assert cl.post("/api/knowledge/write", headers=dev, json=write_payload).status_code == 403


def test_git_identities_strict_paths_secrets_and_capacity(monkeypatch):
    assert core.normalize_remote("ssh://git@example.com/team/a.git") == core.normalize_remote(
        "https://user:password@EXAMPLE.com/team/a.git"
    )
    assert core.normalize_remote("ssh://git@example.com:2222/team/a") != "example.com/team/a"

    assert core.valid_knowledge_path("deployment/prod-domain.md")
    assert core.valid_knowledge_path("external/finance_contract.md")
    assert not core.valid_knowledge_path("custom/anything.md")
    assert not core.valid_knowledge_path("deployment/sub/nested.md")
    assert not core.valid_knowledge_path("deployment/index.md")
    assert not core.valid_knowledge_path("index.md")
    assert not core.valid_knowledge_path("deployment/BadCase.md")

    assert core.detect_secret("Use Vault path prod/orders for API keys") is None
    assert core.detect_secret("sk-proj-1234567890abcdefghij12345") is not None
    assert core.detect_secret("-----BEGIN RSA PRIVATE KEY-----\nabc") is not None
    assert core.detect_secret("postgres://admin:supersecret@db.internal/app") is not None

    suggestion = dict(
        path="deployment/prod.md",
        action="add",
        title="Production host",
        reason="Production domain is external",
        non_code_context="Deployment domain cannot be learned from reading or running the repo.",
        markdown="# Prod\n\nDomain: prod.example.com",
        evidence_seq=1,
        quote="missing",
    )
    fake_ev = SimpleNamespace(
        remote="example.test/app",
        documents={},
        trace=lambda seq: {"seq": seq, "body": {"prompt": "unrelated"}},
    )
    with pytest.raises(ValueError, match="核对"):
        worker.check([Suggestion.model_validate(suggestion)], fake_ev)

    fake_ev_ok = SimpleNamespace(
        remote="example.test/app",
        documents={},
        trace=lambda seq: {"seq": seq, "body": {"prompt": "prod.example.com"}},
    )
    with pytest.raises(ValueError, match="固定 4 个分类"):
        worker.check([Suggestion.model_validate(dict(suggestion, path="api/custom.md", quote="prod.example.com"))], fake_ev_ok)

    with pytest.raises(ValueError, match="明文密钥"):
        worker.check(
            [
                Suggestion.model_validate(
                    dict(
                        suggestion,
                        quote="prod.example.com",
                        markdown="# Prod\n\nToken: ghp_1234567890abcdefghijklmnop",
                    )
                )
            ],
            fake_ev_ok,
        )

    monkeypatch.setenv("DEVCONTEXT_KNOWLEDGE_BYTES", "120")
    with pytest.raises(ValueError, match="总容量"):
        worker.check(
            [
                Suggestion.model_validate(
                    dict(suggestion, quote="prod.example.com", markdown="# Prod\n\n" + "a" * 200)
                )
            ],
            fake_ev_ok,
        )


def test_device_code_and_approver_permissions(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "device")
    device = cl.post("/api/devices/start").json()
    poll = lambda: cl.post("/api/devices/poll", json={"device_code": device["device_code"]})
    assert poll().json()["status"] == "pending"
    assert cl.post("/api/devices/authorize", json={"user_code": device["user_code"]}, headers=user).status_code == 200
    result = poll().json()
    assert result["org"] == org and result["email"] == "device@example.test"
    assert poll().status_code == 410

    cl.post(
        "/api/traces",
        headers=user,
        json={
            "remotes": ["https://example.test/team/app.git"],
            "kind": "UserPromptSubmit",
            "session_id": "s1",
            "event_id": "e1",
            "occurred_at": "2026-12-04T12:00:00Z",
            "body": {"prompt": "fact"},
        },
    ).raise_for_status()
    project = next(p["id"] for p in cl.get("/api/projects", headers=user).json() if p["remote"] != "@environment")
    new = cl.post(f"/api/orgs/{org}/accounts", json={"email": "reviewer@example.test"}, headers=admin).json()
    reviewer = auth(cl, new["email"], new["initial_password"])
    reviewer_id = cl.get("/api/me", headers=reviewer).json()["id"]
    cl.put(
        f"/api/orgs/{org}/projects/{project}/reviewers",
        json={"accounts": [reviewer_id]},
        headers=admin,
    ).raise_for_status()
    assert cl.post(f"/api/projects/{project}/analyze", headers=user).status_code == 403
    assert cl.post(f"/api/projects/{project}/analyze", headers=reviewer).status_code == 202

    cl.put(f"/api/orgs/{org}/projects/{project}/reviewers", headers=admin, json={"accounts": []}).raise_for_status()
    assert not cl.get("/api/projects", headers=reviewer).json()[0]["can_approve"]
    assert cl.post(f"/api/projects/{project}/analyze", headers=reviewer).status_code == 403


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
    post = lambda path, body=None: cl.post(path, headers=u, json=body)
    first = post("/api/traces", payload).json()["seq"]
    project = next(p["id"] for p in cl.get("/api/projects", headers=u).json() if p["remote"] != "@environment")
    assign_reviewer(cl, admin, org, project, u)
    path = f"/api/projects/{project}/analyze"
    r = post(path).json()["id"]
    worker.once(
        lambda _: report(
            {
                "path": "decisions/fact.md",
                "action": "add",
                "title": "Fact",
                "reason": "External decision",
                "non_code_context": "External constraint not present in code.",
                "markdown": "# Fact\n\nfact\n",
                "evidence_seq": first,
                "quote": "fact",
            }
        )
    )
    last = post("/api/traces", dict(payload, event_id="2")).json()["seq"]
    stale = post(path).json()["id"]
    post("/api/runs/" + r + "/approve", decision(True)).raise_for_status()
    assert cl.get("/api/runs/" + stale, headers=u).json()["status"] == "superseded"
    with core.connect() as c:
        run = c.execute("SELECT * FROM runs WHERE project=%s AND status='queued'", (project,)).fetchone()
        assert run["start_seq"] == first and run["end_seq"] == last


def test_zero_suggestion_run_auto_advances_cursor_and_ready_watermark(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, u = tenant(cl, admin, "zero")
    base = {
        "remotes": ["git@example.test:demo/clean.git"],
        "kind": "UserPromptSubmit",
        "session_id": "s-zero",
        "body": {"prompt": "仅本地调试日志，无仓库外事实"},
        "occurred_at": "2026-12-07T12:00:00Z",
    }
    cl.post("/api/traces", headers=u, json=dict(base, event_id="z1")).raise_for_status()
    second = cl.post("/api/traces", headers=u, json=dict(base, event_id="z2")).json()["seq"]
    project = next(p["id"] for p in cl.get("/api/projects", headers=u).json() if p["remote"] != "@environment")
    assign_reviewer(cl, admin, org, project, u)

    run_id = cl.post(f"/api/projects/{project}/analyze", headers=u).json()["id"]
    worker.once(lambda _: {"message": "", "report_summary": "本窗口无符合严格准入的新知识。", "suggestions": []})

    rep = cl.get(f"/api/runs/{run_id}", headers=u).json()
    assert rep["status"] == "approved"
    assert rep["suggestions"] == []
    assert rep["decisions"] == []
    proj = next(p for p in cl.get("/api/projects", headers=u).json() if p["id"] == project)
    assert proj["pending"] == 0
    assert proj["pending_events"] == 0
    assert proj["pending_sessions"] == 0
    with core.connect() as c:
        row = c.execute("SELECT cursor FROM projects WHERE id=%s", (project,)).fetchone()
        assert row["cursor"] == second

    # New trace produces a ready run: already-covered events are no longer counted as pending_events
    third = cl.post(
        "/api/traces",
        headers=u,
        json=dict(base, event_id="z3", body={"prompt": "Production domain is prod.clean.test"}),
    ).json()["seq"]
    run2 = cl.post(f"/api/projects/{project}/analyze", headers=u).json()["id"]
    worker.once(
        lambda _: {
            "message": "",
            "report_summary": "新增生产域名约定。",
            "suggestions": [
                {
                    "path": "deployment/prod.md",
                    "action": "add",
                    "title": "生产域名",
                    "reason": "记录外部生产域名",
                    "non_code_context": "外部部署域名无法从仓库代码获知。",
                    "markdown": "# 生产域名\n\n域名：`prod.clean.test`\n",
                    "evidence_seq": third,
                    "quote": "prod.clean.test",
                }
            ],
        }
    )
    assert cl.get(f"/api/runs/{run2}", headers=u).json()["status"] == "ready"
    proj_ready = next(p for p in cl.get("/api/projects", headers=u).json() if p["id"] == project)
    assert proj_ready["pending"] == 1
    assert proj_ready["pending_events"] == 0

    # A trace arriving AFTER the ready run IS counted as 1 new pending event
    cl.post("/api/traces", headers=u, json=dict(base, event_id="z4", session_id="s-next")).raise_for_status()
    proj_after = next(p for p in cl.get("/api/projects", headers=u).json() if p["id"] == project)
    assert proj_after["pending_events"] == 1
    assert proj_after["pending_sessions"] == 1


def test_device_session_sliding_renewal_and_bearer_logout(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org = cl.post("/api/orgs", json={"name": "sliding"}, headers=admin).json()["id"]
    email = "sliding@example.test"
    acc = cl.post(f"/api/orgs/{org}/accounts", json={"email": email}, headers=admin)
    assert acc.status_code == 201, acc.text
    pwd = acc.json()["initial_password"]
    u = auth(cl, email, pwd)

    # 1. Web login -> kind='web', ~7-day expiry
    web_tok = cl.post("/api/login", json={"email": email, "password": pwd}).json()["token"]
    cl.cookies.clear()
    # 2. Gateway password login -> kind='device', ~30-day expiry
    pwd_dev_tok = cl.post(
        "/api/login",
        json={"email": email, "password": pwd, "client": "device"},
    ).json()["token"]
    # 3. Device pairing -> kind='device', ~30-day expiry
    started = cl.post("/api/devices/start").json()
    cl.post("/api/devices/authorize", headers=u, json={"user_code": started["user_code"]}).raise_for_status()
    pair_dev_tok = cl.post("/api/devices/poll", json={"device_code": started["device_code"]}).json()["token"]

    with core.connect() as c:
        w = c.execute(
            "SELECT kind, EXTRACT(EPOCH FROM (expires - now())) AS rem FROM sessions WHERE token=%s",
            (core.token_hash(web_tok),),
        ).fetchone()
        p = c.execute(
            "SELECT kind, EXTRACT(EPOCH FROM (expires - now())) AS rem FROM sessions WHERE token=%s",
            (core.token_hash(pwd_dev_tok),),
        ).fetchone()
        d = c.execute(
            "SELECT kind, EXTRACT(EPOCH FROM (expires - now())) AS rem FROM sessions WHERE token=%s",
            (core.token_hash(pair_dev_tok),),
        ).fetchone()
    assert w["kind"] == "web" and 6 * 86400 < w["rem"] <= 7 * 86400 + 60
    assert p["kind"] == "device" and 29 * 86400 < p["rem"] <= 30 * 86400 + 60
    assert d["kind"] == "device" and 29 * 86400 < d["rem"] <= 30 * 86400 + 60

    # 4. Write throttle: fresh device session (>= 29 days left) should NOT rewrite expires
    with core.connect() as c:
        before_fresh = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)
        ).fetchone()["expires"]
    cl.get("/api/projects", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    with core.connect() as c:
        after_fresh = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)
        ).fetchone()["expires"]
    assert after_fresh == before_fresh

    # 5. Age both device and web sessions below renewal threshold (e.g. 10 days left for device, 3 days for web)
    with core.connect() as c:
        c.execute(
            "UPDATE sessions SET expires = now() + interval '10 days' WHERE token=%s",
            (core.token_hash(pair_dev_tok),),
        )
        c.execute(
            "UPDATE sessions SET expires = now() + interval '3 days' WHERE token=%s",
            (core.token_hash(web_tok),),
        )
        aged_dev = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)
        ).fetchone()["expires"]
        aged_web = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(web_tok),)
        ).fetchone()["expires"]

    # /api/me heartbeat must NOT renew device session
    cl.get("/api/me", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    with core.connect() as c:
        after_me = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)
        ).fetchone()["expires"]
    assert after_me == aged_dev

    # Real business endpoint DOES renew aged device session back to ~30 days, but NOT web session
    cl.get("/api/projects", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    cl.get("/api/projects", headers={"Authorization": f"Bearer {web_tok}"}).raise_for_status()
    with core.connect() as c:
        renewed_dev = c.execute(
            "SELECT EXTRACT(EPOCH FROM (expires - now())) AS rem FROM sessions WHERE token=%s",
            (core.token_hash(pair_dev_tok),),
        ).fetchone()["rem"]
        unchanged_web = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(web_tok),)
        ).fetchone()["expires"]
    assert renewed_dev > 29.5 * 86400
    assert unchanged_web == aged_web

    # 6. Bearer logout revokes device token immediately
    cl.post("/api/logout", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    assert cl.get("/api/me", headers={"Authorization": f"Bearer {pair_dev_tok}"}).status_code == 401
    # Other device token remains valid
    assert cl.get("/api/me", headers={"Authorization": f"Bearer {pwd_dev_tok}"}).status_code == 200


