import json
from uuid import uuid4

import httpx2
import pytest
from openai import AsyncOpenAI

from server import agent, core, worker
from server.api import api
from server.evidence import AccessRevoked, Evidence, slice_text
from test_pipeline import assign_reviewer, auth, decision, report, tenant


def test_offline_unit_suite_tools_budget_git_and_openapi(tmp_path, monkeypatch):
    # 1. FastAPI OpenAPI schema builds cleanly with V2 routes and without old chat/search routes.
    schema = api.openapi()
    paths = set(schema["paths"])
    assert "/api/projects/{id}/write-grant" in paths
    assert "/api/projects/{id}/pins" in paths
    assert "/api/projects/{id}/archive" in paths
    assert "/api/projects/{id}/restore" in paths
    assert "/api/knowledge/manifest" in paths
    assert "/api/knowledge/archive/search" in paths
    assert "/api/knowledge/write" in paths
    assert "/api/knowledge/files" in paths
    assert "/api/runs/{run}/retry-apply" in paths
    assert "/api/runs/{run}/diff" in paths
    assert "/api/projects/{id}/chat" not in paths

    # 2. Both Stage 1 & Stage 2 Skills load cleanly with V2 categories + no secrets.
    skill_body, skill_sha = agent.load_skill_text()
    assert len(skill_sha) == 64
    assert "domain" in skill_body and "runtime" in skill_body and "deprecate" in skill_body
    apply_body, apply_sha = agent.load_skill_text(agent.APPLY_SKILL_FILE, "apply-knowledge")
    assert len(apply_sha) == 64 and "pinned_paths" in apply_body

    # 3. Per-turn budget guard defers excess parallel calls cleanly.
    ctx = agent.Context(evidence=None, skill_body=skill_body, skill_sha256=skill_sha, turn_char_budget=500)
    ctx.reset_turn_budget()
    first = json.loads(ctx.apply_turn_budget({"text": "a" * 400}, ref_hint="first"))
    assert "text" in first
    second = json.loads(ctx.apply_turn_budget({"text": "b" * 300}, ref_hint="second"))
    assert second["deferred"] is True and second["ref"] == "second"
    ctx.reset_turn_budget()
    third = json.loads(ctx.apply_turn_budget({"text": "c" * 200}, ref_hint="third"))
    assert "text" in third

    # 4. Trace tools retain negative character offsets. Knowledge tools need one argument each.
    big = ("pad " * 300) + "TARGET_ONE " + ("mid " * 20) + "TARGET_TWO " + ("end " * 300) + "TAIL_END"
    tail = slice_text(big, offset=-50)
    assert tail["text"].endswith("TAIL_END") and tail["next_offset"] is None
    for tool, argument in ((agent.query_knowledge, "keywords"), (agent.read_knowledge, "path")):
        assert tool.params_json_schema["required"] == [argument]
        assert set(tool.params_json_schema["properties"]) == {argument, "offset"}

    # 5. Structured DSL compiler rejects unknown/injection fields and operators.
    dummy_ev = object.__new__(Evidence)
    clauses, params, keywords = dummy_ev._compile_where(
        [
            {"field": "kind", "op": "in", "value": ["UserPromptSubmit", "Stop"]},
            {"field": "prompt", "op": "contains_all", "value": ["prod", "domain"]},
        ]
    )
    assert len(clauses) == 2 and params == [["UserPromptSubmit", "Stop"], "prod", "domain"]
    assert keywords == ("prod", "domain")
    with pytest.raises(ValueError):
        dummy_ev._compile_where([{"field": "seq; DROP TABLE events", "op": "eq", "value": 1}])

    # 6. Bare Git publish (V2 without index.md), commit diff, and revision history work offline.
    monkeypatch.setattr(core, "DATA", tmp_path)
    proj = uuid4()
    md1 = "---\nname: prod-ops\ndescription: 生产部署必读\n---\n\n# Prod\n\nv1\n"
    md2 = "---\nname: prod-ops\ndescription: 生产部署必读 v2\n---\n\n# Prod\n\nv2\n"
    h1 = core.publish(proj, "", {"runtime/prod-ops.md": md1}, "v1")
    docs1 = core.files_at(proj, h1)
    assert "runtime/prod-ops.md" in docs1 and "index.md" not in docs1
    h2 = core.publish(proj, h1, {"runtime/prod-ops.md": md2}, "v2")
    assert core.revision_in_history(proj, h1, h2)
    assert len(core.file_revision_details(proj, h2, "runtime/prod-ops.md")) == 2
    assert core.file_at(proj, h1, "runtime/prod-ops.md") == md1
    assert core.file_at(proj, h2, "runtime/prod-ops.md") == md2
    diffs = core.commit_diff_files(proj, h2)
    assert len(diffs) == 1 and diffs[0]["change"] == "modified" and diffs[0]["path"] == "runtime/prod-ops.md"


def add_trace(client, user, remote, event_id, prompt, session_id="dev", kind="UserPromptSubmit", body=None):
    payload = body if body is not None else {"prompt": prompt}
    response = client.post(
        "/api/traces",
        headers=user,
        json={
            "event_id": event_id,
            "session_id": session_id,
            "kind": kind,
            "remotes": [remote],
            "occurred_at": "2026-12-04T12:00:00Z",
            "body": payload,
        },
    )
    response.raise_for_status()
    return response.json()["seq"]


def test_one_time_migration_preserves_batch_decisions(client):
    namespace = "test_migration_" + uuid4().hex
    with core.connect() as db:
        db.execute("CREATE SCHEMA " + namespace)
        db.execute("SET LOCAL search_path=" + namespace)
        db.execute("CREATE TABLE events (org uuid, seq bigint)")
        db.execute("CREATE TABLE accounts (id uuid PRIMARY KEY)")
        db.execute("CREATE TABLE runs (status text, finished timestamptz, accepted jsonb, suggestions jsonb)")
        db.execute(
            """INSERT INTO runs(status,accepted,suggestions) VALUES
               ('approved','[0,2]','[{},{},{}]'), ('ready',NULL,'[{}]')"""
        )
        db.execute((core.ROOT / "server/migrations/001-agent.sql").read_text(encoding="utf-8"))
        approved = db.execute("SELECT decisions FROM runs WHERE status='approved'").fetchone()
        assert approved == decision(True, False, True)
        assert db.execute("SELECT count(*) AS count FROM runs WHERE status='superseded'").fetchone()["count"] == 1
        db.execute("DROP SCHEMA " + namespace + " CASCADE")


def test_migration_003_simplifies_roles_and_supersedes_chat(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "mig003")
    project = client.get("/api/projects", headers=user).json()[0]["id"]
    account = client.get("/api/me", headers=user).json()["id"]
    chat_run = uuid4()
    with core.connect() as db:
        db.execute("ALTER TABLE reviewers DROP CONSTRAINT IF EXISTS reviewers_role_check")
        db.execute("INSERT INTO reviewers(project, account, role) VALUES(%s,%s,'review')", (project, account))
        db.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status,kind)
               VALUES(%s,%s,0,'',0,1,'ready','chat')""",
            (chat_run, project),
        )
        db.execute((core.ROOT / "server/migrations/003-strict-knowledge-and-grants.sql").read_text(encoding="utf-8"))
        assert db.execute("SELECT 1 FROM reviewers WHERE project=%s AND account=%s", (project, account)).fetchone() is None
        assert db.execute("SELECT status FROM runs WHERE id=%s", (chat_run,)).fetchone()["status"] == "superseded"


def test_layer0_brief_structured_dsl_verbatim_reader_and_knowledge_snapshot(client, request):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "dsl-test")
    repo = "https://example.test/team/orders.git"
    other_repo = "https://example.test/team/secret.git"

    s1 = add_trace(client, user, repo, "e1", "Production domain is prod.orders.example.com", session_id="sess-1")
    long_log = "HEADER " + ("noise " * 600) + "CRITICAL: timeout at gateway-eu-1 " + ("tail " * 400) + "FINAL_ERROR_LINE"
    s2 = add_trace(
        client,
        user,
        repo,
        "e2",
        "",
        session_id="sess-1",
        kind="PostToolUse",
        body={"tool_name": "shell", "tool_input": "curl prod", "tool_response": long_log},
    )
    s3 = add_trace(client, user, repo, "e3", "All checks passed", session_id="sess-1", kind="Stop", body={"last_assistant_message": "Done deploying to prod.orders.example.com"})
    s_other = add_trace(client, user, other_repo, "e4", "Other project secret", session_id="sess-other")

    projects = client.get("/api/projects", headers=user).json()
    project = next(p["id"] for p in projects if p["remote"].endswith("/orders"))
    company = next(p["id"] for p in projects if p["remote"] == "@environment")

    # Seed two Git revisions on target project and one on company @environment.
    v1_md = "---\nname: prod-ops\ndescription: 生产部署域名\n---\n\n# Prod\n\n## Domain\nold.example.com\n\n## Cluster\nus-east-1\n"
    v2_md = "---\nname: prod-ops\ndescription: 生产部署最新域名\n---\n\n# Prod\n\n## Domain\nprod.orders.example.com\n\n## Cluster\neu-west-1\n"
    co_md = "---\nname: corp-proxy\ndescription: 公司代理说明\n---\n\n# Proxy\n\nUse corp proxy.\n"
    rev1 = core.publish(project, "", {"runtime/prod-ops.md": v1_md}, "Initial")
    rev2 = core.publish(project, rev1, {"runtime/prod-ops.md": v2_md}, "Update domain")
    company_head = core.publish(company, "", {"infra/proxy.md": co_md}, "Seed company")
    with core.connect() as db:
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (rev2, project))
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (company_head, company))

    assign_reviewer(client, admin, org, project, user)
    run_id = client.post(f"/api/projects/{project}/analyze", headers=user).json()["id"]

    with core.connect() as db:
        run_row = db.execute("SELECT * FROM runs WHERE id=%s", (run_id,)).fetchone()
    ev = Evidence(run_row)
    request.addfinalizer(ev.close)
    page = ev.query_traces(select=["seq"])
    assert page["rows"] == [{"seq": s1}, {"seq": s2}, {"seq": s3}]

    # 1. Layer 0 Bootstrap Brief
    brief = ev.bootstrap_brief()
    assert brief["window"]["total_events"] == 3
    assert brief["window"]["total_sessions"] == 1
    assert brief["sessions"][0]["session_id"] == "sess-1"
    assert brief["sessions"][0]["prompt_seqs"] == [s1]
    assert brief["capacity"]["used_bytes"] > 0 and brief["capacity"]["limit_bytes"] == 65536
    assert brief["knowledge_outline"]["target_active"][0]["path"] == "runtime/prod-ops.md"
    assert brief["knowledge_outline"]["target_active"][0]["name"] == "prod-ops"
    assert brief["knowledge_outline"]["shared"][0]["path"] == "@environment/infra/proxy.md"
    assert "recent_rejections" not in brief

    # 2. Structured Query DSL (query_traces): filtering, grouping, anti-injection, strict scope lock
    grouped = ev.query_traces(source="window_events", group_by="session_id")
    assert len(grouped["rows"]) == 1 and grouped["rows"][0]["group_value"] == "sess-1"
    assert grouped["rows"][0]["event_count"] == 3

    matched = ev.query_traces(
        source="window_events",
        select=["seq", "tool_name", "excerpt"],
        where=[
            {"field": "kind", "op": "eq", "value": "PostToolUse"},
            {"field": "tool_response", "op": "contains_all", "value": ["CRITICAL", "gateway-eu-1"]},
        ],
    )
    assert [row["seq"] for row in matched["rows"]] == [s2]
    assert "gateway-eu-1" in matched["rows"][0]["excerpt"]
    assert "…[+" in matched["rows"][0]["excerpt"]
    assert matched["rows"][0]["hits"] == {"CRITICAL": 1, "gateway-eu-1": 1}

    # Reject unknown / SQL-injection fields
    with pytest.raises(ValueError):
        ev.query_traces(where=[{"field": "seq; DROP TABLE events", "op": "eq", "value": 1}])

    # Ensure OR inside DSL cannot escape project scope to s_other
    or_test = ev.query_traces(
        source="history_events",
        where=[{"field": "text", "op": "contains_any", "value": ["Other project secret", "prod.orders.example.com"]}],
    )
    assert s_other not in [row["seq"] for row in or_test["rows"]]

    # 3. Verbatim Event Reader (read_trace_event): field projection, in-field query, negative tail offset
    with pytest.raises(ValueError):
        ev.read_trace_event(s_other)

    queried = ev.read_trace_event(s2, field="tool_response", keywords=["gateway-eu-1"])
    assert queried["hits"] == {"gateway-eu-1": 1}
    assert "CRITICAL: timeout at gateway-eu-1" in queried["excerpt"]

    tail = ev.read_trace_event(s2, field="tool_response", offset=-200)
    assert tail["text"].endswith("FINAL_ERROR_LINE")

    # 4. Only the pinned revision participates. Every returned path is directly readable.
    assert ev.read_knowledge("runtime/prod-ops.md")["content"] == v2_md
    assert ev.query_knowledge(["old.example.com"])["total"] == 0
    company_search = ev.query_knowledge(["corp", "proxy"])
    shared_path = company_search["rows"][0]["path"]
    assert shared_path == "@environment/infra/proxy.md"
    assert ev.read_knowledge(shared_path) == {"path": shared_path, "content": co_md}
    # Revoking access to company library immediately blocks company reads.
    account = client.get("/api/me", headers=user).json()["id"]
    client.put(f"/api/orgs/{org}/projects/{company}/access", headers=admin, json={"roles": {account: "none"}}).raise_for_status()
    with pytest.raises(AccessRevoked):
        ev.read_knowledge(shared_path)
    assert ev.query_knowledge(["corp", "proxy"])["total"] == 0
    assert ev.bootstrap_brief()["knowledge_outline"]["shared"] == []


def response_stream(turn, output):
    response = {
        "id": f"resp_test_{turn}",
        "object": "response",
        "created_at": 1,
        "status": "completed",
        "model": "gpt-6.2-sol",
        "output": output,
        "parallel_tool_calls": True,
        "tool_choice": "auto",
        "tools": [],
        "usage": {
            "input_tokens": 120,
            "output_tokens": 30,
            "total_tokens": 150,
            "input_tokens_details": {"cached_tokens": 0},
            "output_tokens_details": {"reasoning_tokens": 0},
        },
    }
    events = [
        {"type": "response.output_item.done", "sequence_number": index, "output_index": index, "item": item}
        for index, item in enumerate(output)
    ]
    events.append({"type": "response.completed", "sequence_number": len(events), "response": response})
    return httpx2.Response(
        200,
        headers={"content-type": "text/event-stream"},
        content="".join(f"data: {json.dumps(item)}\n\n" for item in events),
    )


def call(number, tool, arguments):
    return {
        "type": "function_call",
        "name": tool,
        "id": f"fc_{number}",
        "call_id": f"call_{number}",
        "arguments": json.dumps(arguments),
        "status": "completed",
    }


def test_sdk_parallel_tools_and_compaction(client, monkeypatch):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "agent-sdk")
    repo = "https://example.test/team/agent.git"
    quote = "Production domain is prod.agent.example.com"
    seq = add_trace(client, user, repo, "e1", quote)
    project = next(p["id"] for p in client.get("/api/projects", headers=user).json() if p["remote"].endswith("/agent"))
    assign_reviewer(client, admin, org, project, user)
    doc_path = "runtime/entry.md"
    md = "---\nname: entry\ndescription: 入口规范\n---\n\n# 入口\n对外域名均由网关配置。\n"
    head = core.publish(project, "", {doc_path: md}, "Seed knowledge")
    with core.connect() as db:
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (head, project))
    run = client.post(f"/api/projects/{project}/analyze", headers=user).json()["id"]

    request_bodies = []
    proposal = dict(
        action="create",
        category="runtime",
        title="生产域名与部署地址",
        summary="记录生产环境对外域名 prod.agent.example.com",
        content="## 生产入口\n- 生产环境域名：`prod.agent.example.com`",
        reason="记录生产环境对外域名",
        non_code_context="生产域名部署在仓库外的 DNS 与网关配置中，读或运行本地代码都无法得知。",
        evidence_seq=seq,
        quote=quote,
    )
    final = {
        "type": "message",
        "id": "msg_final",
        "role": "assistant",
        "status": "completed",
        "content": [
            {
                "type": "output_text",
                "annotations": [],
                "logprobs": [],
                "text": json.dumps(report(proposal, message="Ready")),
            }
        ],
    }
    def respond(request):
        body = json.loads(request.content)
        request_bodies.append(body)
        assert request.url.path == "/v1/responses"
        assert body["model"] == "gpt-6.2-sol" and body["reasoning"]["effort"] == "high"
        assert body["parallel_tool_calls"] is True
        assert body["context_management"] == [{"type": "compaction", "compact_threshold": 100_000}]
        tool_names = {tool["name"] for tool in body["tools"]}
        assert tool_names == {"query_traces", "read_trace_event", "query_knowledge", "read_knowledge"}
        turn = len(request_bodies)
        if turn == 1:
            assert "# Skill: analyze-traces" in body["instructions"]
            assert "runtime" in body["instructions"]
            where = [{"field": "prompt", "op": "contains_any", "value": ["absent", "domain"]}]
            return response_stream(turn, [
                call(1, "query_traces", {"source": "window_events", "where": where}),
                call(2, "read_trace_event", {"seq": seq, "field": "prompt"}),
                call(5, "query_knowledge", {"keywords": ["网关", "域名"]}),
            ])
        results = {
            item["call_id"]: json.loads(item["output"])
            for item in body["input"] if item.get("type") == "function_call_output"
        }
        if turn == 2:
            page = results["call_1"]
            assert page["total"] == 1 and page["rows"][0]["hits"] == {"domain": 1}
            assert results["call_2"]["text"] == quote
            hit = results["call_5"]["rows"][0]
            assert hit["path"] == doc_path and hit["hits"] == {"网关": 1, "域名": 1}
            return response_stream(turn, [
                call(3, "query_traces", {"cursor": page["cursor"], "offset": 0, "select": ["seq"]}),
                call(4, "read_trace_event", {"seq": seq, "keywords": ["domain"], "occurrences": [-1]}),
                call(6, "read_knowledge", {"path": hit["path"]}),
            ])
        assert turn == 3
        assert results["call_3"]["rows"] == [{"seq": seq}]
        assert results["call_4"]["hits"] == {"domain": 1}
        assert results["call_6"] == {"path": doc_path, "content": md}
        return response_stream(turn, [
            {"type": "compaction", "id": "cmp_test", "encrypted_content": "fixture"}, final,
        ])

    monkeypatch.setattr(
        agent,
        "AsyncOpenAI",
        lambda **kwargs: AsyncOpenAI(
            api_key="fixture-only",
            base_url="https://model.example.test/v1",
            http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(respond)),
            **kwargs,
        ),
    )
    assert worker.once()
    assert len(request_bodies) == 3
    saved = client.get(f"/api/runs/{run}", headers=user).json()
    assert saved["status"] == "ready" and saved["suggestions"] == [proposal]
    events = client.get(f"/api/runs/{run}/events", headers=user).json()
    event_types = {row["body"]["type"] for row in events}
    assert {"stage.changed", "context.compacted", "agent.usage", "agent.ready"}.issubset(event_types)
