from types import SimpleNamespace

import pytest
from server import agent, core, worker
from server.agent import ApplyResult, FileOperation, Suggestion


def skill_doc(name: str, description: str, body: str) -> str:
    return f"---\nname: {name}\ndescription: {description}\n---\n\n{body.strip()}\n"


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
    (account,) = result.json()
    assert account["email"] == "target-a8c@example.test"
    assert account["org_id"] == org and account["org_name"] == "target-a8c"
    assert account["enabled"] and "password" not in account


def test_v2_two_stage_approval_diff_pins_archive_and_serial_lock(client, monkeypatch):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, user = tenant(cl, admin, "v2flow")
    other_org, other = tenant(cl, admin, "v2other")
    remotes = [
        "git@example.com:demo/a.git",
        "https://example.com/demo/b.git",
        "https://example.com/demo/a",
    ]
    payload = dict(
        remotes=remotes,
        body={"prompt": "Keep order_id for downstream settlement; also old-flag is deprecated"},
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
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 403

    account = cl.get("/api/me", headers=user).json()["id"]
    access = f"/api/orgs/{org}/projects/{project}/access"

    def set_role(role):
        cl.put(access, headers=admin, json={"roles": {account: role}}).raise_for_status()

    set_role("approve")

    # Stage 1: Trigger analysis
    first_run = cl.post(endpoint + "/analyze", headers=user).json()["id"]
    # Serial lock: cannot start second analysis or open write-grant while queued/running/ready
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 409
    assert cl.post(endpoint + "/write-grant", headers=user, json={"duration_minutes": 15}).status_code == 409

    item_create = dict(
        action="create",
        category="external",
        title="保留 order_id 字段",
        summary="下游结算系统强依赖 order_id",
        content="## 结算契约\n- 回调与对账接口必须保留 `order_id`。",
        reason="下游财务结算系统在仓库外依赖该字段",
        non_code_context="下游结算服务不在本仓库，读或运行代码无法获知。",
        quote="Keep order_id",
        evidence_seq=seq,
    )
    item_rejected = dict(
        action="deprecate",
        category="domain",
        title="废弃旧标志 old-flag",
        summary="不再保留 old-flag",
        content="移除 old-flag 约定。",
        reason="测试拒绝条目隔离",
        non_code_context=None,
        quote="old-flag is deprecated",
        evidence_seq=seq,
    )
    assert worker.once(lambda _: report(item_create, item_rejected))

    run_url = "/api/runs/" + first_run
    assert cl.get(run_url, headers=user).json()["status"] == "ready"
    # Serial lock still holds during ready state
    assert cl.post(endpoint + "/write-grant", headers=user, json={"duration_minutes": 15}).status_code == 409

    # Approve ONLY item 0, reject item 1 -> transitions to `applying`
    app_res = cl.post(run_url + "/approve", headers=user, json=decision(True, False))
    assert app_res.status_code == 200, app_res.text
    assert app_res.json()["status"] == "applying"

    # Stage 2 Apply Agent: verify ONLY approved item is passed (rejected item NEVER sent!)
    seen_inputs = []
    doc_v1 = skill_doc(
        "settlement-order-id",
        "修改结算或订单回调接口前必读，包含下游财务系统的 order_id 兼容红线。",
        "# 结算系统 order_id 契约\n\n## 必留字段\n- 下游结算系统强依赖 `order_id`。",
    )

    def stage2_applier(payload_in):
        seen_inputs.append(payload_in)
        assert len(payload_in["approved_items"]) == 1
        assert payload_in["approved_items"][0]["title"] == "保留 order_id 字段"
        assert "old-flag" not in str(payload_in["approved_items"])
        return ApplyResult(
            summary="新增下游结算 order_id 契约文档",
            operations=[FileOperation(action="write", path="external/settlement-order-id.md", markdown=doc_v1)],
        )

    assert worker.once(applier=stage2_applier)
    assert len(seen_inputs) == 1

    pub = cl.get(run_url, headers=user).json()
    assert pub["status"] == "published" and pub["published_head"]
    diff = cl.get(run_url + "/diff", headers=user).json()
    assert len(diff["files"]) == 1 and diff["files"][0]["path"] == "external/settlement-order-id.md"
    assert diff["files"][0]["change"] == "added"

    # Verify manifest (SessionStart) and pure read_knowledge (NO write_grant field!)
    manifest = cl.get("/api/knowledge/manifest", headers=user, params={"repository": remotes[0]}).json()
    assert len(manifest["items"]) == 1
    assert manifest["items"][0]["path"] == "external/settlement-order-id.md"
    assert manifest["items"][0]["name"] == "settlement-order-id"
    assert "order_id" in manifest["formatted"]
    context = cl.get("/api/knowledge/context", headers=user, params={"repository": remotes[0]}).json()
    assert context["hookSpecificOutput"]["hookEventName"] == "SessionStart"
    assert manifest["formatted"] in context["hookSpecificOutput"]["additionalContext"]
    tool = cl.post("/api/mcp/call", headers=user, json={
        "name":"read_knowledge", "arguments":{"project":remotes[0]},
    })
    assert tool.json()["items"][0]["path"] == manifest["items"][0]["path"]

    read_list = cl.get("/api/knowledge/files", headers=user, params={"project": remotes[0]}).json()
    assert "write_grant" not in read_list
    assert len(read_list["items"]) == 1
    read_one = cl.get(
        "/api/knowledge/files",
        headers=user,
        params={"project": remotes[0], "path": "external/settlement-order-id.md"},
    ).json()
    assert "write_grant" not in read_one and read_one["markdown"] == doc_v1

    # Verify Pin + Stage 2 double-insurance protection & auto-retry (<=3) + transparent archive!
    cl.put(
        endpoint + "/pins",
        headers=user,
        json={"path": "external/settlement-order-id.md", "pinned": True},
    ).raise_for_status()

    # Seed an unpinned doc via grant so Stage 2 can archive it when over capacity
    cl.post(endpoint + "/write-grant", headers=user, json={"duration_minutes": 15}).raise_for_status()
    # While write-grant is active, analyze is blocked (409)
    cl.post("/api/traces", headers=user, json=dict(payload, event_id="2")).raise_for_status()
    assert cl.post(endpoint + "/analyze", headers=user).status_code == 409

    old_doc = skill_doc(
        "old-campaign-ops",
        "2025 年老活动发布运维记录，现已结束。",
        "# 老活动运维\n\n" + ("活动历史背景说明。" * 30),
    )
    cl.post(
        "/api/knowledge/write",
        headers=user,
        json={"project": remotes[0], "action": "write", "path": "runtime/old-campaign-ops.md", "markdown": old_doc},
    ).raise_for_status()
    cl.delete(endpoint + "/write-grant", headers=user).raise_for_status()

    # Trigger second analysis -> approve -> Stage 2 attempts to archive pinned doc (attempt 1 fails!),
    # then self-heals on attempt 2 by archiving unpinned doc and fitting within tight byte limit!
    run2 = cl.post(endpoint + "/analyze", headers=user).json()["id"]
    item2 = dict(
        action="create",
        category="runtime",
        title="生产集群发布红线",
        summary="发布前必须检查 Nginx 挂载",
        content="## 发布红线\n- 修改挂载配置需重启容器。",
        reason="线上踩坑经验",
        non_code_context="容器挂载行为取决于运维宿主机配置。",
        quote="Keep order_id",
        evidence_seq=seq,
    )
    assert worker.once(lambda _: report(item2))
    cl.post(f"/api/runs/{run2}/approve", headers=user, json=decision(True)).raise_for_status()

    new_doc = skill_doc(
        "prod-release-rules",
        "部署或重启生产环境前必读，包含容器配置挂载与发布红线。",
        "# 生产发布红线\n\n## 容器挂载\n- 修改单文件挂载必须重启容器。",
    )
    attempts = []

    def retrying_applier(payload_in):
        attempts.append(payload_in)
        assert "external/settlement-order-id.md" in payload_in["pinned_paths"]
        if len(attempts) == 1:
            # Attempt 1: illegally try to archive pinned doc -> server rejects and feeds back error!
            return ApplyResult(
                summary="错误尝试归档锁定文档",
                operations=[
                    FileOperation(action="write", path="runtime/prod-release-rules.md", markdown=new_doc),
                    FileOperation(
                        action="archive",
                        path="external/settlement-order-id.md",
                        reason="空间不足",
                    ),
                ],
            )
        assert "锁定常驻" in (payload_in.get("validation_error_from_previous_attempt") or "")
        # Attempt 2: archive unpinned old-campaign-ops.md instead!
        return ApplyResult(
            summary="新增生产发布红线并归档过期活动文档",
            operations=[
                FileOperation(action="write", path="runtime/prod-release-rules.md", markdown=new_doc),
                FileOperation(
                    action="archive",
                    path="runtime/old-campaign-ops.md",
                    reason="历史活动已收尾，移入归档区备查",
                ),
            ],
        )

    monkeypatch.setenv("DEVCONTEXT_KNOWLEDGE_BYTES", str(len(doc_v1.encode()) + len(new_doc.encode()) + 50))
    assert worker.once(applier=retrying_applier)
    monkeypatch.delenv("DEVCONTEXT_KNOWLEDGE_BYTES", raising=False)
    assert len(attempts) == 2

    pub2 = cl.get(f"/api/runs/{run2}", headers=user).json()
    assert pub2["status"] == "published"

    # Verify archive search works and pinned doc is still active; active manifest excludes archive!
    arch_res = cl.get(
        "/api/knowledge/archive/search",
        headers=user,
        params={"project": remotes[0], "query": "老活动", "category": "runtime"},
    ).json()
    assert len(arch_res["results"]) == 1
    assert arch_res["results"][0]["path"] == "archive/runtime/old-campaign-ops.md"
    assert "历史活动已收尾" in arch_res["results"][0]["reason"]
    # Can read archived full text via read_knowledge
    arch_read = cl.get(
        "/api/knowledge/files",
        headers=user,
        params={"project": remotes[0], "path": "archive/runtime/old-campaign-ops.md"},
    ).json()
    assert arch_read["archived"] is True and arch_read["markdown"] == old_doc

    # Active manifest MUST NOT include archive docs
    m2 = cl.get("/api/knowledge/manifest", headers=user, params={"project": remotes[0]}).json()
    assert all(not item["path"].startswith("archive/") for item in m2["items"])

    # Manual restore works and removes from archive
    cl.post(endpoint + "/restore", headers=user, json={"path": "archive/runtime/old-campaign-ops.md"}).raise_for_status()
    assert not cl.get("/api/knowledge/archive/search", headers=user, params={"project": remotes[0], "query": "老活动"}).json()["results"]

    # Manual archive on a pinned doc automatically unpins and archives it
    cl.post(endpoint + "/archive", headers=user, json={"path": "external/settlement-order-id.md", "reason": "人工降冷"}).raise_for_status()
    k_after = cl.get(endpoint + "/knowledge", headers=user).json()
    assert "external/settlement-order-id.md" not in k_after["pinned_paths"]
    assert any(d["path"] == "archive/external/settlement-order-id.md" for d in k_after["archive_docs"])

    # Verify @environment: manual-only, free nested English paths, NO 64KB limit, NO archive, strict Frontmatter!
    env = next(p["id"] for p in cl.get("/api/projects", headers=user).json() if p["remote"] == "@environment")
    assign_reviewer(cl, admin, org, env, user)
    assert cl.post(f"/api/projects/{env}/analyze", headers=user).status_code == 400
    assert cl.get("/api/knowledge/archive/search", headers=user, params={"project": "@environment", "query": "x"}).status_code == 400
    cl.post(f"/api/projects/{env}/write-grant", headers=user, json={"duration_minutes": 15}).raise_for_status()
    # Reject missing Frontmatter on @environment too!
    assert cl.post(
        "/api/knowledge/write",
        headers=user,
        json={"project": "@environment", "action": "write", "path": "infra/network/proxy.md", "markdown": "# No Frontmatter\nbody"},
    ).status_code == 422
    # Accept nested English slug path + large doc (>64KB limit) on @environment!
    monkeypatch.setenv("DEVCONTEXT_KNOWLEDGE_BYTES", "200")
    global_doc = skill_doc("corp-proxy", "访问内网镜像源与代理前必读。", "# 代理规范\n\n" + ("内网代理说明。" * 40))
    cl.post(
        "/api/knowledge/write",
        headers=user,
        json={"project": "@environment", "action": "write", "path": "infra/network/proxy.md", "markdown": global_doc},
    ).raise_for_status()
    monkeypatch.delenv("DEVCONTEXT_KNOWLEDGE_BYTES", raising=False)
    env_manifest = cl.get("/api/knowledge/manifest", headers=user, params={"project": "@environment"}).json()
    assert env_manifest["items"][0]["path"] == "infra/network/proxy.md"
    assert cl.post(
        "/api/knowledge/write",
        headers=user,
        json={"project": "@environment", "action": "archive", "path": "infra/network/proxy.md"},
    ).status_code == 400

    assert cl.put(f"/api/orgs/{org}/accounts/{account}?enabled=false", headers=admin).status_code == 200
    assert cl.get("/api/me", headers=user).status_code == 401


def test_apply_failed_preserves_decisions_and_supports_retry_and_cancel(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org, u = tenant(cl, admin, "applyfail")
    repo = "https://example.test/team/failflow.git"
    seq = cl.post(
        "/api/traces",
        headers=u,
        json={
            "remotes": [repo],
            "kind": "UserPromptSubmit",
            "session_id": "sf",
            "event_id": "ef1",
            "occurred_at": "2026-12-07T12:00:00Z",
            "body": {"prompt": "Always use canary-1 before prod"},
        },
    ).json()["seq"]
    project = next(p["id"] for p in cl.get("/api/projects", headers=u).json() if p["remote"] != "@environment")
    assign_reviewer(cl, admin, org, project, u)

    run_id = cl.post(f"/api/projects/{project}/analyze", headers=u).json()["id"]
    item = dict(
        action="create",
        category="runtime",
        title="灰度集群约束",
        summary="发布前必须先走 canary-1",
        content="先发 canary-1 观察 10 分钟。",
        reason="避免全量故障",
        non_code_context="灰度步骤在发布平台而非代码仓中。",
        evidence_seq=seq,
        quote="canary-1",
    )
    assert worker.once(lambda _: report(item))
    cl.post(f"/api/runs/{run_id}/approve", headers=u, json=decision(True)).raise_for_status()

    # Always return invalid markdown -> exhausts 3 retries -> status='apply_failed'
    bad_applier = lambda _: ApplyResult(
        summary="bad",
        operations=[FileOperation(action="write", path="runtime/canary.md", markdown="# missing frontmatter")],
    )
    assert worker.once(applier=bad_applier)
    failed = cl.get(f"/api/runs/{run_id}", headers=u).json()
    assert failed["status"] == "apply_failed"
    assert failed["decisions"] == [{"item": 0, "approved": True}]
    assert "Frontmatter" in (failed["apply_error"] or "")
    # Lock still holds while apply_failed
    assert cl.post(f"/api/projects/{project}/write-grant", headers=u, json={"duration_minutes": 15}).status_code == 409

    # Retry apply succeeds!
    cl.post(f"/api/runs/{run_id}/retry-apply", headers=u).raise_for_status()
    good_doc = skill_doc("canary-release", "发布生产前必读灰度集群约束。", "# 灰度发布\n\n必须先发 `canary-1`。")
    assert worker.once(
        applier=lambda _: ApplyResult(
            summary="记录 canary-1 灰度规则",
            operations=[FileOperation(action="write", path="runtime/canary.md", markdown=good_doc)],
        )
    )
    assert cl.get(f"/api/runs/{run_id}", headers=u).json()["status"] == "published"

    # Also test cancel from ready state releases lock
    cl.post(
        "/api/traces",
        headers=u,
        json={
            "remotes": [repo],
            "kind": "UserPromptSubmit",
            "session_id": "sf2",
            "event_id": "ef2",
            "occurred_at": "2026-12-07T12:10:00Z",
            "body": {"prompt": "canary-1 rule 2"},
        },
    ).raise_for_status()
    run2 = cl.post(f"/api/projects/{project}/analyze", headers=u).json()["id"]
    assert worker.once(lambda _: report(item))
    cl.post(f"/api/runs/{run2}/cancel", headers=u).raise_for_status()
    assert cl.get(f"/api/runs/{run2}", headers=u).json()["status"] == "cancelled"
    # Lock released: can now open write-grant
    assert cl.post(f"/api/projects/{project}/write-grant", headers=u, json={"duration_minutes": 15}).status_code == 201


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

    valid_md = skill_doc(
        "prod-orders",
        "部署或排查订单服务线上环境前必读，包含生产域名与入口信息。",
        "# 生产部署\n\n域名：`prod.orders.internal`",
    )
    write_payload = {
        "project": repo,
        "action": "write",
        "path": "runtime/prod-orders.md",
        "markdown": valid_md,
    }
    # No active grant -> 403 with clear workspace path guidance
    unauth = cl.post("/api/knowledge/write", headers=dev, json=write_payload)
    assert unauth.status_code == 403 and f"/#project/{project}/knowledge" in unauth.text

    # Approver grants temporary 30m write access to dev; duplicate grant while active is blocked (409)
    granted = cl.post(
        f"/api/projects/{project}/write-grant",
        headers=approver,
        json={"account_id": dev_id, "duration_minutes": 30, "note": "整理部署信息"},
    )
    assert granted.status_code == 201
    assert cl.post(
        f"/api/projects/{project}/write-grant",
        headers=approver,
        json={"account_id": dev_id, "duration_minutes": 15},
    ).status_code == 409

    # Reject old category, missing Frontmatter, uppercase name, and plaintext secret
    assert cl.post("/api/knowledge/write", headers=dev, json=dict(write_payload, path="deployment/prod.md")).status_code == 422
    assert cl.post("/api/knowledge/write", headers=dev, json=dict(write_payload, markdown="# Missing FM\nbody")).status_code == 422
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(write_payload, markdown=skill_doc("BadName", "desc", "# Body")),
    ).status_code == 422
    assert cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(
            write_payload,
            markdown=skill_doc("secret-test", "desc", "# Secret\n\nsk-live-1234567890abcdefghij123456"),
        ),
    ).status_code == 422

    # Valid direct write succeeds
    written = cl.post("/api/knowledge/write", headers=dev, json=write_payload)
    assert written.status_code == 200, written.text
    head1 = written.json()["head"]

    # Over 64KB capacity returns 409 with file list + two clear options
    monkeypatch.setenv("DEVCONTEXT_KNOWLEDGE_BYTES", "260")
    over = cl.post(
        "/api/knowledge/write",
        headers=dev,
        json=dict(
            write_payload,
            path="domain/huge.md",
            baseline=head1,
            markdown=skill_doc("huge-doc", "超大文档", "# Big\n\n" + "x" * 300),
        ),
    )
    assert over.status_code == 409
    detail = over.json()["detail"]
    assert len(detail["options"]) == 2 and any("archive" in opt for opt in detail["options"])
    assert detail["files"][0]["path"] == "runtime/prod-orders.md"
    monkeypatch.delenv("DEVCONTEXT_KNOWLEDGE_BYTES", raising=False)

    # Archive & restore via write_knowledge MCP action
    cl.post(
        "/api/knowledge/write",
        headers=dev,
        json={"project": repo, "action": "archive", "path": "runtime/prod-orders.md", "reason": "低频归档"},
    ).raise_for_status()
    assert len(cl.get("/api/knowledge/archive/search", headers=dev, params={"project": repo, "query": "prod.orders"}).json()["results"]) == 1
    cl.post(
        "/api/knowledge/write",
        headers=dev,
        json={"project": repo, "action": "restore", "path": "archive/runtime/prod-orders.md"},
    ).raise_for_status()

    # Delete via grant works and revoking immediately blocks further writes
    cl.post(
        "/api/knowledge/write",
        headers=dev,
        json={"project": repo, "action": "delete", "path": "runtime/prod-orders.md"},
    ).raise_for_status()
    assert cl.delete(f"/api/projects/{project}/write-grant", headers=approver).status_code == 200
    assert cl.post("/api/knowledge/write", headers=dev, json=write_payload).status_code == 403


def test_git_identities_strict_paths_frontmatter_and_secrets():
    assert core.normalize_remote("ssh://git@example.com/team/a.git") == core.normalize_remote(
        "https://user:password@EXAMPLE.com/team/a.git"
    )
    assert core.valid_project_active_path("domain/order-rules.md")
    assert core.valid_project_active_path("decisions/no-kafka.md")
    assert core.valid_project_active_path("external/finance_contract.md")
    assert core.valid_project_active_path("runtime/prod-deploy.md")
    assert not core.valid_project_active_path("deployment/prod.md")
    assert not core.valid_project_active_path("domain/sub/nested.md")
    assert not core.valid_project_active_path("domain/index.md")
    assert core.valid_global_path("team/infra/corp-proxy.md")
    assert not core.valid_global_path("team/中文目录/proxy.md")

    meta = core.validate_skill_markdown(
        skill_doc("trial-ops", "部署试用机前必读。", "# 标题\n\n正文内容")
    )
    assert meta["name"] == "trial-ops" and meta["title"] == "标题"
    with pytest.raises(ValueError, match="description"):
        core.validate_skill_markdown(skill_doc("trial-ops", "a" * 501, "# 标题\n\n正文"))
    with pytest.raises(ValueError, match="明文"):
        core.validate_skill_markdown(skill_doc("trial-ops", "desc", "sk-proj-1234567890abcdefghij12345"))

    suggestion = dict(
        action="create",
        category="runtime",
        title="Production host",
        summary="Production domain is external",
        content="Use prod.example.com",
        reason="Production domain is external",
        non_code_context="Cannot be learned from repo.",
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
    assert rep["status"] == "approved" and rep["suggestions"] == [] and rep["decisions"] == []
    proj = next(p for p in cl.get("/api/projects", headers=u).json() if p["id"] == project)
    assert proj["pending"] == 0 and proj["pending_events"] == 0 and proj["pending_sessions"] == 0
    with core.connect() as c:
        assert c.execute("SELECT cursor FROM projects WHERE id=%s", (project,)).fetchone()["cursor"] == second


def test_device_session_sliding_renewal_and_bearer_logout(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org = cl.post("/api/orgs", json={"name": "sliding"}, headers=admin).json()["id"]
    email = "sliding@example.test"
    acc = cl.post(f"/api/orgs/{org}/accounts", json={"email": email}, headers=admin)
    assert acc.status_code == 201, acc.text
    pwd = acc.json()["initial_password"]
    u = auth(cl, email, pwd)

    web_tok = cl.post("/api/login", json={"email": email, "password": pwd}).json()["token"]
    cl.cookies.clear()
    pwd_dev_tok = cl.post(
        "/api/login",
        json={"email": email, "password": pwd, "client": "device"},
    ).json()["token"]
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

    with core.connect() as c:
        c.execute(
            "UPDATE sessions SET expires = now() + interval '10 days' WHERE token=%s",
            (core.token_hash(pair_dev_tok),),
        )
        aged_dev = c.execute(
            "SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)
        ).fetchone()["expires"]

    cl.get("/api/me", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    with core.connect() as c:
        assert c.execute("SELECT expires FROM sessions WHERE token=%s", (core.token_hash(pair_dev_tok),)).fetchone()["expires"] == aged_dev

    cl.get("/api/projects", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    with core.connect() as c:
        renewed_dev = c.execute(
            "SELECT EXTRACT(EPOCH FROM (expires - now())) AS rem FROM sessions WHERE token=%s",
            (core.token_hash(pair_dev_tok),),
        ).fetchone()["rem"]
    assert renewed_dev > 29.5 * 86400

    cl.post("/api/logout", headers={"Authorization": f"Bearer {pair_dev_tok}"}).raise_for_status()
    assert cl.get("/api/me", headers={"Authorization": f"Bearer {pair_dev_tok}"}).status_code == 401
    assert cl.get("/api/me", headers={"Authorization": f"Bearer {pwd_dev_tok}"}).status_code == 200


def test_org_admin_delegation_anti_coup_and_member_governance(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org = cl.post("/api/orgs", json={"name": "gov-org"}, headers=admin).json()["id"]
    other_org = cl.post("/api/orgs", json={"name": "gov-other"}, headers=admin).json()["id"]

    r_alice = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "alice-gov@example.test", "org_role": "org_admin"},
        headers=admin,
    )
    assert r_alice.status_code == 201
    alice_id = r_alice.json()["id"]
    alice = auth(cl, "alice-gov@example.test", r_alice.json()["initial_password"])

    r_bob = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "bob-gov@example.test"},
        headers=admin,
    )
    bob_id = r_bob.json()["id"]
    bob = auth(cl, "bob-gov@example.test", r_bob.json()["initial_password"])

    r_mallory = cl.post(
        f"/api/orgs/{other_org}/accounts",
        json={"email": "mallory-gov@example.test", "org_role": "org_admin"},
        headers=admin,
    )
    mallory = auth(cl, "mallory-gov@example.test", r_mallory.json()["initial_password"])

    # Role visibility + automatic @environment approve for org_admin
    assert cl.get("/api/me", headers=alice).json()["org_role"] == "org_admin"
    assert cl.get("/api/me", headers=bob).json()["org_role"] == "member"
    assert cl.get("/api/org/overview", headers=bob).status_code == 403
    alice_projs = {p["remote"]: p for p in cl.get("/api/projects", headers=alice).json()}
    assert alice_projs["@environment"]["can_approve"] is True

    # Member lifecycle by org_admin: create, reset password, disable/enable
    r_charlie = cl.post(
        "/api/org/accounts",
        json={"email": "charlie-gov@example.test"},
        headers=alice,
    )
    assert r_charlie.status_code == 201
    charlie_id = r_charlie.json()["id"]
    charlie_old = auth(cl, "charlie-gov@example.test", r_charlie.json()["initial_password"])

    r_reset = cl.post(f"/api/org/accounts/{charlie_id}/reset-password", headers=alice)
    assert r_reset.status_code == 200
    assert cl.get("/api/me", headers=charlie_old).status_code == 401
    charlie_new = auth(cl, "charlie-gov@example.test", r_reset.json()["initial_password"])
    assert cl.get("/api/me", headers=charlie_new).status_code == 200

    cl.put(
        f"/api/org/accounts/{charlie_id}/enabled",
        json={"enabled": False},
        headers=alice,
    ).raise_for_status()
    assert cl.get("/api/me", headers=charlie_new).status_code == 401
    cl.put(
        f"/api/org/accounts/{charlie_id}/enabled",
        json={"enabled": True},
        headers=alice,
    ).raise_for_status()

    # Cross-org isolation: mallory cannot touch charlie or bob
    assert (
        cl.put(
            f"/api/org/accounts/{charlie_id}/enabled",
            json={"enabled": False},
            headers=mallory,
        ).status_code
        == 404
    )

    # Sole org_admin cannot self-resign
    assert (
        cl.put(
            f"/api/org/accounts/{alice_id}/org-role",
            json={"org_role": "member"},
            headers=alice,
        ).status_code
        == 409
    )

    # Promote bob -> org_admin
    cl.put(
        f"/api/org/accounts/{bob_id}/org-role",
        json={"org_role": "org_admin"},
        headers=alice,
    ).raise_for_status()
    assert cl.get("/api/org/overview", headers=bob).status_code == 200

    # Anti-coup: bob cannot demote, disable, or reset password of alice
    assert (
        cl.put(
            f"/api/org/accounts/{alice_id}/org-role",
            json={"org_role": "member"},
            headers=bob,
        ).status_code
        == 403
    )
    assert (
        cl.put(
            f"/api/org/accounts/{alice_id}/enabled",
            json={"enabled": False},
            headers=bob,
        ).status_code
        == 403
    )
    assert (
        cl.post(f"/api/org/accounts/{alice_id}/reset-password", headers=bob).status_code == 403
    )

    # Self-resign succeeds when >= 2 enabled org_admins exist; inherited full-library approve drops cleanly
    cl.put(
        f"/api/org/accounts/{alice_id}/org-role",
        json={"org_role": "member"},
        headers=alice,
    ).raise_for_status()
    assert cl.get("/api/me", headers=alice).json()["org_role"] == "member"
    assert cl.get("/api/org/overview", headers=alice).status_code == 403
    alice_after = {p["remote"]: p for p in cl.get("/api/projects", headers=alice).json()}
    assert alice_after["@environment"]["can_approve"] is False

    # Platform admin fallback can revoke bob and re-appoint alice
    cl.put(
        f"/api/orgs/{org}/accounts/{bob_id}/org-role",
        json={"org_role": "member"},
        headers=admin,
    ).raise_for_status()
    assert cl.get("/api/org/overview", headers=bob).status_code == 403
    cl.put(
        f"/api/orgs/{org}/accounts/{alice_id}/org-role",
        json={"org_role": "org_admin"},
        headers=admin,
    ).raise_for_status()
    assert cl.get("/api/org/overview", headers=alice).status_code == 200


def test_org_admin_multi_library_default_access_and_batch_manifests(client):
    cl = client
    admin = auth(cl, "admin@localhost", "integration-password")
    org = cl.post("/api/orgs", json={"name": "multi-lib-org"}, headers=admin).json()["id"]

    r_oa = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "oa-ml@example.test", "org_role": "org_admin"},
        headers=admin,
    )
    oa = auth(cl, "oa-ml@example.test", r_oa.json()["initial_password"])

    r_mem = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "mem-ml@example.test"},
        headers=admin,
    )
    mem_id = r_mem.json()["id"]
    mem = auth(cl, "mem-ml@example.test", r_mem.json()["initial_password"])

    # Cannot duplicate built-in @environment
    assert (
        cl.post(
            "/api/org/libraries/shared",
            json={"slug": "environment", "display_name": "重复环境", "default_access": "read"},
            headers=oa,
        ).status_code
        == 409
    )

    # Create 2 non-repo libraries: one org-readable, one restricted (default_access='none')
    ops = cl.post(
        "/api/org/libraries/shared",
        json={"slug": "ops-guide", "display_name": "运维手册", "default_access": "read"},
        headers=oa,
    )
    assert ops.status_code == 201, ops.text
    ops_id = ops.json()["id"]
    assert ops.json()["remote"] == "@ops-guide"

    sec = cl.post(
        "/api/org/libraries/shared",
        json={"slug": "@sec-internal", "display_name": "安全内部库", "default_access": "none"},
        headers=oa,
    )
    assert sec.status_code == 201, sec.text
    sec_id = sec.json()["id"]

    # Non-repo libraries reject trace analysis
    assert cl.post(f"/api/projects/{ops_id}/analyze", headers=oa).status_code == 400

    # Regular member sees @environment & @ops-guide, NOT @sec-internal
    mem_remotes = {p["remote"] for p in cl.get("/api/projects", headers=mem).json()}
    assert "@environment" in mem_remotes
    assert "@ops-guide" in mem_remotes
    assert "@sec-internal" not in mem_remotes

    # Write one doc to @ops-guide and one to @sec-internal via temporary write grants
    for lib_id, remote, name, desc in [
        (ops_id, "@ops-guide", "release-checklist", "发布前检查清单与灰度规则"),
        (sec_id, "@sec-internal", "incident-runbook", "安全事件应急响应手册"),
    ]:
        cl.post(
            f"/api/projects/{lib_id}/write-grant",
            json={"duration_minutes": 30},
            headers=oa,
        ).raise_for_status()
        cl.post(
            "/api/knowledge/write",
            json={
                "project": remote,
                "action": "write",
                "path": f"guides/{name}.md",
                "markdown": skill_doc(name, desc, f"# {desc}\n\n关键步骤"),
            },
            headers=oa,
        ).raise_for_status()

    # Batch manifests: member only gets @ops-guide before explicit read grant on @sec-internal
    m1 = cl.get("/api/knowledge/manifests", headers=mem).json()["libraries"]
    m1_repos = {item["repository"]: item for item in m1}
    assert "@ops-guide" in m1_repos and "release-checklist" in m1_repos["@ops-guide"]["formatted"]
    assert "@sec-internal" not in m1_repos

    # Grant member explicit 'read' on @sec-internal -> now visible in both /api/projects & /api/knowledge/manifests
    cl.put(
        f"/api/org/libraries/{sec_id}/access",
        json={"roles": {mem_id: "read"}},
        headers=oa,
    ).raise_for_status()
    m2_repos = {
        item["repository"]: item
        for item in cl.get("/api/knowledge/manifests", headers=mem).json()["libraries"]
    }
    assert "@sec-internal" in m2_repos and "incident-runbook" in m2_repos["@sec-internal"]["formatted"]

    # Emergency write-grant revoke by org_admin
    cl.delete(f"/api/org/libraries/{ops_id}/write-grant", headers=oa).raise_for_status()
    blocked_write = cl.post(
        "/api/knowledge/write",
        json={
            "project": "@ops-guide",
            "action": "write",
            "path": "guides/after-revoke.md",
            "markdown": skill_doc("after-revoke", "测试收回锁", "# 测试"),
        },
        headers=oa,
    )
    assert blocked_write.status_code == 403

    # Built-in @environment cannot be deleted; custom @sec-internal CAN be deleted
    env_id = next(
        lib["id"]
        for lib in cl.get("/api/org/overview", headers=oa).json()["libraries"]
        if lib["remote"] == "@environment"
    )
    assert cl.delete(f"/api/org/libraries/{env_id}", headers=oa).status_code == 400
    assert cl.delete(f"/api/org/libraries/{sec_id}", headers=oa).status_code == 200
    remaining = {p["remote"] for p in cl.get("/api/projects", headers=mem).json()}
    assert "@sec-internal" not in remaining


def test_org_admin_precreate_project_and_custom_capacity_limits(client, monkeypatch):
    cl = client
    monkeypatch.delenv("DEVCONTEXT_KNOWLEDGE_BYTES", raising=False)
    admin = auth(cl, "admin@localhost", "integration-password")
    org = cl.post("/api/orgs", json={"name": "cap-org"}, headers=admin).json()["id"]

    r_oa = cl.post(
        f"/api/orgs/{org}/accounts",
        json={"email": "oa-cap@example.test", "org_role": "org_admin"},
        headers=admin,
    )
    oa_id = r_oa.json()["id"]
    oa = auth(cl, "oa-cap@example.test", r_oa.json()["initial_password"])

    # Out-of-range org default limits rejected; 32 KB accepted
    assert (
        cl.put("/api/org/settings", json={"default_knowledge_bytes": 16384}, headers=oa).status_code
        == 422
    )
    assert (
        cl.put(
            "/api/org/settings", json={"default_knowledge_bytes": 512 * 1024}, headers=oa
        ).status_code
        == 422
    )
    cl.put(
        "/api/org/settings", json={"default_knowledge_bytes": 32768}, headers=oa
    ).raise_for_status()

    # Pre-create two Git-bound libraries: one custom 128 KB, one inheriting org default (32 KB)
    pay = cl.post(
        "/api/org/libraries/project",
        json={"remote": "git@example.com:team/payments.git", "byte_limit": 131072},
        headers=oa,
    )
    assert pay.status_code == 201, pay.text
    pay_id = pay.json()["id"]

    bill = cl.post(
        "/api/org/libraries/project",
        json={"remote": "https://example.com/team/billing.git"},
        headers=oa,
    )
    assert bill.status_code == 201, bill.text
    bill_id = bill.json()["id"]

    libs = {lib["id"]: lib for lib in cl.get("/api/org/overview", headers=oa).json()["libraries"]}
    assert libs[pay_id]["effective_limit"] == 131072
    assert libs[bill_id]["effective_limit"] == 32768

    # Trace ingestion binds to pre-created project without creating a duplicate row
    cl.post(
        "/api/traces",
        headers=oa,
        json={
            "remotes": ["https://example.com/team/payments.git"],
            "kind": "UserPromptSubmit",
            "session_id": "precreate-s1",
            "event_id": "precreate-e1",
            "occurred_at": "2026-12-09T10:00:00Z",
            "body": {"prompt": "check payment settlement"},
        },
    ).raise_for_status()
    with core.connect() as c:
        rows = c.execute(
            "SELECT id FROM projects WHERE org=%s AND remote='example.com/team/payments'",
            (org,),
        ).fetchall()
    assert len(rows) == 1 and str(rows[0]["id"]) == pay_id

    # Clear custom byte_limit -> falls back to org default 32 KB;
    # org_admin dynamically inherits full 'approve' access without explicit reviewers entry!
    cl.put(
        f"/api/org/libraries/{pay_id}",
        json={"clear_byte_limit": True},
        headers=oa,
    ).raise_for_status()
    # Explicitly trying to override an org_admin's per-library role is rejected (422)
    assert (
        cl.put(
            f"/api/org/libraries/{pay_id}/access",
            json={"roles": {oa_id: "none"}},
            headers=oa,
        ).status_code
        == 422
    )
    # org_admin sees pending traces and can create write grants / analyze directly
    oa_projs = {p["id"]: p for p in cl.get("/api/projects", headers=oa).json()}
    assert oa_projs[pay_id]["can_approve"] is True
    assert oa_projs[pay_id]["pending_events"] == 1
    cl.post(
        f"/api/projects/{pay_id}/write-grant",
        json={"duration_minutes": 30},
        headers=oa,
    ).raise_for_status()

    body_33kb = skill_doc("big-doc", "容量测试文档", "# Big\n\n" + ("a" * 34000))
    over = cl.post(
        "/api/knowledge/write",
        json={"project": "https://example.com/team/payments.git", "action": "write", "path": "runtime/big-doc.md", "markdown": body_33kb},
        headers=oa,
    )
    assert over.status_code == 409
    assert over.json()["detail"]["limit_bytes"] == 32768

    # Raise per-project limit to 64 KB -> same 33 KB write now succeeds
    cl.put(
        f"/api/org/libraries/{pay_id}",
        json={"byte_limit": 65536},
        headers=oa,
    ).raise_for_status()
    ok = cl.post(
        "/api/knowledge/write",
        json={"project": "https://example.com/team/payments.git", "action": "write", "path": "runtime/big-doc.md", "markdown": body_33kb},
        headers=oa,
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["limit"] == 65536


def test_analysis_failure_is_safe_and_counts_only_project_events(client):
    assert client.get("/api/session?console=customer").json() is None
    assert client.get("/api/me?console=customer").status_code == 401
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "count-scope")
    for name in ("other", "target"):
        client.post("/api/traces", headers=user, json=dict(
            remotes=[f"https://example.test/demo/{name}.git"], body={"prompt": "one"},
            kind="UserPromptSubmit", event_id=name, session_id=name, occurred_at="2026-12-04T12:00:00Z",
        )).raise_for_status()
    project = next(row["id"] for row in client.get("/api/projects", headers=user).json()
                   if row["remote"].endswith("/target"))
    assign_reviewer(client, admin, org, project, user)
    endpoint = f"/api/projects/{project}"
    assert client.get(endpoint + "/runs", headers=user).json() == []
    run = client.post(endpoint + "/analyze", headers=user).json()["id"]

    def unavailable(_):
        raise RuntimeError("You have no credits remaining. private-provider-details")

    assert worker.once(unavailable)
    result = client.get("/api/runs/" + run, headers=user).json()
    assert result["status"] == "failed" and result["event_count"] == 1
    assert "额度不足" in result["failure_message"]
    with core.connect() as db:
        records = db.execute("SELECT body FROM run_events WHERE run=%s", (run,)).fetchall()
    assert records and "private-provider-details" not in str(records)
    with core.connect() as db:
        db.execute(
            "UPDATE run_events SET body=body || jsonb_build_object('message', %s::text) WHERE run=%s AND body->>'type'='agent.failed'",
            ("You have no credits remaining. legacy-upstream-details", run),
        )
    for suffix in ("/events", "/stream"):
        events = client.get("/api/runs/" + run + suffix, headers=user)
        events.raise_for_status()
        assert "agent.failed" in events.text and "legacy-upstream-details" not in events.text


def test_archive_and_restore_never_overwrite_another_document(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "archive-conflict")
    remote = "https://example.test/demo/archive.git"
    client.post("/api/traces", headers=user, json=dict(
        remotes=[remote], body={"prompt": "one"}, kind="UserPromptSubmit",
        event_id="1", session_id="1", occurred_at="2026-12-04T12:00:00Z",
    )).raise_for_status()
    project = next(row["id"] for row in client.get("/api/projects", headers=user).json()
                   if row["remote"].endswith("/archive"))
    assign_reviewer(client, admin, org, project, user)
    endpoint = f"/api/projects/{project}"
    client.post(endpoint + "/write-grant", headers=user, json={"duration_minutes": 15}).raise_for_status()
    path = "runtime/old-campaign-ops.md"
    archived = "archive/" + path

    def change(action, target, **fields):
        return client.post("/api/knowledge/write", headers=user,
                           json=dict(project=remote, action=action, path=target, **fields))

    original = skill_doc("old-campaign-ops", "活动发布运维记录", "# 旧活动运维")
    updated = skill_doc("old-campaign-ops", "新活动发布运维记录", "# 新活动运维")
    change("write", path, markdown=original).raise_for_status()
    change("archive", path, reason="到期").raise_for_status()
    change("write", path, markdown=updated).raise_for_status()
    assert change("archive", path, reason="到期").status_code == 409
    assert change("restore", archived).status_code == 409
    client.delete(endpoint + "/write-grant", headers=user).raise_for_status()
    for action, target in [("archive", path), ("restore", archived)]:
        response = client.post(endpoint + "/" + action, headers=user, json={"path": target})
        assert response.status_code == 409, response.text
    for target, expected in [(path, updated), (archived, original)]:
        result = client.get("/api/knowledge/files", headers=user, params={"project": remote, "path": target})
        assert result.json()["markdown"] == expected
