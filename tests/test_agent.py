import json
from uuid import uuid4

import httpx2
import pytest
from openai import AsyncOpenAI

from server import agent, core, worker
from server.evidence import AccessRevoked
from test_pipeline import assign_reviewer, auth, decision, report, tenant


def add_trace(client, user, remote, event, when):
    response = client.post("/api/traces", headers=user, json={
        "event_id": event, "session_id": "development", "kind": "UserPromptSubmit",
        "remotes": [remote], "occurred_at": when, "body": {"prompt": event},
    })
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
        db.execute("""INSERT INTO runs(status,accepted,suggestions) VALUES
                   ('approved','[0,2]','[{},{},{}]'), ('ready',NULL,'[{}]')""")
        db.execute((core.ROOT / "server/migrations/001-agent.sql").read_text(encoding="utf-8"))
        approved = db.execute("SELECT decisions FROM runs WHERE status='approved'").fetchone()
        assert approved == decision(True, False, True)
        assert db.execute("SELECT count(*) AS count FROM runs WHERE status='superseded'").fetchone()["count"] == 1
        db.execute("DROP SCHEMA " + namespace + " CASCADE")


def test_review_migration_expires_old_pending_content_only(client):
    _, user = tenant(client, auth(client, "admin@localhost", "integration-password"), "prior-review")
    project = client.get("/api/projects", headers=user).json()[0]["id"]
    old, approved, current = uuid4(), uuid4(), uuid4()
    with core.connect() as db:
        db.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status,suggestions)
               VALUES(%s,%s,0,'',0,1,'ready','[{"action":"add"}]'),
                     (%s,%s,0,'',0,1,'approved','[{"action":"modify"}]'),
                     (%s,%s,0,'',0,1,'ready','[{"action":"add","non_code_context":"Company policy"}]')""",
            (old, project, approved, project, current, project),
        )
        db.execute((core.ROOT / "server/migrations/002-knowledge-review.sql").read_text(encoding="utf-8"))
        states = {row["id"]: row["status"] for row in db.execute("SELECT id,status FROM runs")}
    assert states == {old: "superseded", approved: "approved", current: "ready"}


def test_date_analysis_uses_occurrence_and_can_read_backwards(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "event-time")
    repo = "https://example.test/team/current.git"
    after = add_trace(client, user, repo, "right boundary", "2026-12-05T00:00:00Z")
    inside = add_trace(client, user, repo, "delayed recording", "2026-12-04T00:00:00Z")
    outside = add_trace(client, user, "https://example.test/team/other.git", "other repository", "2026-12-04T10:00:00Z")
    project = next(p["id"] for p in client.get("/api/projects", headers=user).json() if p["remote"].endswith("/current"))
    company = next(p["id"] for p in client.get("/api/projects", headers=user).json() if p["remote"] == "@environment")
    company_head = core.publish(company, "", {"shared.md": "# Company policy"}, "Seed shared policy")
    with core.connect() as db:
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (company_head, company))
    assign_reviewer(client, admin, org, project, user)
    path = f"/api/projects/{project}/analyze"
    assert client.post(path, headers=user, json={"occurred_from": "2026-12-04T00:00:00Z"}).status_code == 422
    run = client.post(path, headers=user, json={
        "occurred_from": "2026-12-04T00:00:00Z", "occurred_to": "2026-12-05T00:00:00Z",
    }).json()["id"]

    def inspect(evidence):
        assert [e["seq"] for e in evidence.find_events()["rows"]] == [inside]
        assert [e["seq"] for e in evidence.find_events(scope="history", before_seq=inside)["rows"]] == [after]
        assert evidence.find_events(scope="history", around_seq=inside)["rows"][-1]["seq"] == inside
        with pytest.raises(ValueError):
            evidence.trace(outside)
        assert evidence.knowledge("shared.md", company_head, "company")[1] == "# Company policy"
        account = client.get("/api/me", headers=user).json()["id"]
        client.put(f"/api/orgs/{org}/projects/{company}/access", headers=admin,
                   json={"roles": {account: "none"}}).raise_for_status()
        with pytest.raises(AccessRevoked):
            evidence.knowledge("shared.md", company_head, "company")
        return report()

    assert worker.once(inspect)
    assert client.post(f"/api/runs/{run}/approve", headers=user, json=decision()).status_code == 200
    with core.connect() as db:
        assert db.execute("SELECT cursor FROM projects WHERE id=%s", (project,)).fetchone()["cursor"] == 0


def test_knowledge_migration_keeps_approved_git_version(client):
    admin = auth(client, "admin@localhost", "integration-password")
    _, user = tenant(client, admin, "legacy-git")
    project = client.get("/api/projects", headers=user).json()[0]["id"]
    run = uuid4()
    intro = "# 公司简介\n\n<!-- devcontext:files -->\n- [old](network/vpn.md)\n"
    old = core.publish(project, "", {"index.md": intro, "network/vpn.md": "# 规则"}, f"Approve {run}")
    with core.connect() as db:
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (old, project))
        db.execute("""INSERT INTO runs (id,project,generation,baseline,start_seq,end_seq,status)
                   VALUES(%s,%s,0,'',0,1,'approved')""", (run, project))
        core.migrate_published_knowledge(db)
        new = db.execute("SELECT head FROM projects WHERE id=%s", (project,)).fetchone()["head"]
        assert old != new
        assert db.execute("SELECT published_head FROM runs WHERE id=%s", (run,)).fetchone()["published_head"] == old
        assert core.files_at(project, old)["index.md"] == intro
        published = core.files_at(project, new)
        assert published["index.md"].startswith("# 公司简介\n") and "(network/index.md)" in published["index.md"]
        assert "(vpn.md)" in published["network/index.md"]
        assert published["network/vpn.md"] == "# 规则"


def test_trace_search_can_return_to_earlier_events_after_forward_paging(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "trace-pagination")
    project = client.get("/api/projects", headers=user).json()[0]["id"]
    with core.connect() as db:
        rows = db.execute(
            """INSERT INTO events(org, session_id, event_id, kind, body, roots, occurred_at)
               SELECT %s,'paging',n::text,'UserPromptSubmit',jsonb_build_object('prompt',n), '[]', now()
               FROM generate_series(1,120) AS n ORDER BY n RETURNING seq""",
            (org,),
        ).fetchall()
    sequences = [row["seq"] for row in rows]
    assign_reviewer(client, admin, org, project, user)
    client.post(f"/api/projects/{project}/analyze", headers=user, json={}).raise_for_status()

    def inspect(evidence):
        first = evidence.find_events(limit=50)
        second = evidence.find_events(after_seq=first["after_seq"], limit=50)
        third = evidence.find_events(after_seq=second["after_seq"], limit=50)
        assert [row["seq"] for row in third["rows"]] == sequences[100:]
        previous = evidence.find_events(before_seq=third["before_seq"], limit=3)
        assert [row["seq"] for row in previous["rows"]] == sequences[97:100]
        assert str(evidence.trace(sequences[98])["body"]["prompt"]) == "99"
        return report()

    assert worker.once(inspect)


def response_stream(turn, output):
    response = {
        "id": f"resp_test_{turn}", "object": "response", "created_at": 1,
        "status": "completed", "model": "gpt-6.2-sol", "output": output,
        "parallel_tool_calls": False, "tool_choice": "auto", "tools": [],
        "usage": {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120,
                  "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}},
    }
    events = [{"type": "response.output_item.done", "sequence_number": index,
               "output_index": index, "item": item} for index, item in enumerate(output)]
    events.append({"type": "response.completed", "sequence_number": len(events), "response": response})
    return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                           content="".join(f"data: {json.dumps(item)}\n\n" for item in events))


def call(number, tool, arguments):
    return {"type": "function_call", "name": tool, "id": f"fc_{number}", "call_id": f"call_{number}",
            "arguments": json.dumps(arguments), "status": "completed"}


def test_sdk_loads_skill_and_continues_after_compaction(client, monkeypatch):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "agent-sdk")
    repo = "https://example.test/team/agent.git"
    quote = "Keep order_id for settlement"
    seq = add_trace(client, user, repo, quote, "2026-12-04T00:00:00Z")
    project = next(p["id"] for p in client.get("/api/projects", headers=user).json() if p["remote"].endswith("/agent"))
    assign_reviewer(client, admin, org, project, user)
    run = client.post(f"/api/projects/{project}/chat", headers=user, json={
        "baseline": "", "path": "index.md", "message": "Analyze the traces and draft a review report",
    }).json()["id"]
    request_bodies = []
    proposal = dict(action="add", path="api/orders.md", title="Keep order_id", reason="Downstream settlement",
                    markdown="# Keep order_id", evidence_seq=seq, quote=quote,
                    non_code_context="The settlement team's requirement is an external contract.")
    final = {"type": "message", "id": "msg_final", "role": "assistant", "status": "completed",
             "content": [{"type": "output_text", "annotations": [], "logprobs": [],
                          "text": json.dumps(report(proposal, message="Ready"))}]}
    emitted = [
        [call(1, "load_skill", {"name": "prepare-knowledge-proposal"})],
        [{"type": "compaction", "id": "cmp_test", "encrypted_content": "fixture"},
         call(2, "read_trace_event", {"seq": seq, "offset": 0})],
        [final],
    ]

    def respond(request):
        body = json.loads(request.content)
        request_bodies.append(body)
        assert request.url.path == "/v1/responses"
        assert body["model"] == "gpt-6.2-sol" and body["reasoning"]["effort"] == "high"
        assert body["context_management"] == [{"type": "compaction", "compact_threshold": 240_000}]
        turn = len(request_bodies)
        if turn == 1:
            assert "# Skill: review-knowledge" in body["instructions"]
            assert "# Skill: analyze-traces" in body["instructions"]
            assert "could not recover the essential fact" in body["instructions"]
        if turn >= 2:
            assert "# Skill: prepare-knowledge-proposal" in body["instructions"]
            assert "non_code_context" in body["instructions"]
        if turn == 3:
            assert any(item.get("type") == "compaction" for item in body["input"])
            assert any(item.get("type") == "function_call_output" and quote in item["output"] for item in body["input"])
        return response_stream(turn, emitted[turn - 1])

    monkeypatch.setattr(agent, "AsyncOpenAI", lambda **kwargs: AsyncOpenAI(
        api_key="fixture-only", base_url="https://model.example.test/v1",
        http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(respond)), **kwargs,
    ))
    assert worker.once()
    assert len(request_bodies) == 3
    saved = client.get(f"/api/runs/{run}", headers=user).json()
    assert saved["status"] == "ready" and saved["suggestions"] == [proposal]
    events = client.get(f"/api/runs/{run}/events", headers=user).json()
    assert any(row["body"]["type"] == "context.compacted" for row in events)
    assert any(row["body"]["type"] == "agent.usage" for row in events)
