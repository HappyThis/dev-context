"""Analysis-only knowledge discovery, permissions and frozen Git versions."""

import json
from contextlib import closing
from uuid import uuid4

import pytest
from test_agent import add_trace
from test_pipeline import assign_reviewer, auth, skill_doc, tenant

from server import core
from server.analysis_knowledge import PAGE_CHARS, read_page, search_page
from server.evidence import AccessRevoked, Evidence


def test_search_page_ranking_and_serialized_budget():
    docs = [
        (f"external/entry-{n:02d}.md", skill_doc(f"doc-{n}", "支付" + '"' * 140, "内容" * 200), "")
        for n in range(35)
    ]
    docs += [
        ("archive/runtime/old.md", skill_doc("old", "迁移", "旧集群"), "支付已经切换到专线"),
        ("@ops/network.md", skill_doc("network", "专线", "支付" * 4), ""),
    ]
    seen = []
    offset = 0
    while True:
        page = search_page(iter(docs), ["支付", "专线", "支付"], offset)
        assert page["total"] == len(docs)
        assert len(json.dumps(page, ensure_ascii=False)) <= PAGE_CHARS
        assert 0 < len(page["rows"]) <= 20
        seen.extend(page["rows"])
        if "next_offset" not in page:
            break
        offset = page["next_offset"]
        assert offset == len(seen) <= len(docs)
    assert len({row["path"] for row in seen}) == len(seen) == len(docs)
    assert seen[0]["path"] == "@ops/network.md"
    assert seen[0]["hits"] == {"支付": 4, "专线": 1}
    assert seen[1]["path"] == "archive/runtime/old.md"
    assert "切换到专线" in seen[1]["excerpt"]
    assert all(set(row) == {"path", "description", "hits", "excerpt"} for row in seen)
    assert search_page(docs, ["entry-02.md"], 0)["total"] == 1
    assert search_page(docs, ["DOC-10"], 0)["total"] == 1
    assert search_page(docs, ["unmatched"], 0) == {"total": 0, "rows": []}
    with pytest.raises(ValueError):
        search_page(docs, [], 0)
    with pytest.raises(ValueError):
        search_page(docs, [" "], 0)
    with pytest.raises(ValueError):
        search_page(docs, ["专线"], -1)


def test_read_page_round_trips_escaped_markdown():
    path = "@ops/runtime/large.md"
    markdown = skill_doc("large", "规范", "# 标题\n" + '中🚲"\\\t\n' * 5100)
    chunks, offset = [], 0
    while True:
        result = read_page(path, markdown, offset)
        assert 0 < len(json.dumps(result, ensure_ascii=False)) <= PAGE_CHARS
        assert result["path"] == path
        chunks.append(result["content"])
        if "next_offset" not in result:
            break
        assert result["next_offset"] == offset + len(result["content"]) > offset
        offset = result["next_offset"]
    assert "".join(chunks) == markdown
    assert len(chunks) > 1
    for bad in [-1, len(markdown) + 1]:
        with pytest.raises(ValueError):
            read_page(path, markdown, bad)


def test_knowledge_frozen_scope_round_trip_and_live_permissions(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "knowledge")
    other_org, _ = tenant(client, admin, "other-knowledge")
    account = client.get("/api/me", headers=user).json()["id"]
    add_trace(client, user, "https://example.test/team/shop.git", "initial", "调查订单约束")
    project = next(
        p["id"]
        for p in client.get("/api/projects", headers=user).json()
        if p["remote"].endswith("/shop")
    )
    assign_reviewer(client, admin, org, project, user)
    path = "external/payment.md"
    archive = "archive/external/old.md"
    active = skill_doc("current", "支付服务", "## 结算\n当前约定")
    old = skill_doc("old", "支付服务", "旧约定")
    common = skill_doc("shared", "支付服务", "团队约定")
    private = skill_doc("private", "支付服务", "隐藏数据")
    with core.connect() as db:

        def seed(org_id, remote, md, access="read", kind="shared"):
            identifier = uuid4()
            head = core.publish(identifier, "", {path: md}, "seed")
            db.execute(
                """INSERT INTO projects(id, org, remote, kind, default_access, head)
                          VALUES(%s,%s,%s,%s,%s,%s)""",
                (identifier, org_id, remote, kind, access, head),
            )
            return identifier, head

        head = core.publish(project, "", {path: active, archive: old}, "project")
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (head, project))
        db.execute(
            "INSERT INTO knowledge_archives(project,path,reason) VALUES(%s,%s,%s)",
            (project, archive, "供应商旧接口停用"),
        )
        shared, shared_head = seed(org, "@ops", common)
        hidden, _ = seed(org, "@private", private, "none")
        granted, _ = seed(org, "@standards", common, "none")
        db.execute(
            "INSERT INTO reviewers(project,account,role) VALUES(%s,%s,'read')", (granted, account)
        )
        seed(other_org, "@ops", private)
        seed(org, "example.test/team/other", private, kind="project")

    run_id = client.post(f"/api/projects/{project}/analyze", headers=user).json()["id"]
    visible = client.get(f"/api/runs/{run_id}", headers=user).json()
    assert "shared_baselines" not in visible["agent_config"]
    with core.connect() as db:
        run = db.execute("SELECT * FROM runs WHERE id=%s", (run_id,)).fetchone()
        # The queue delay must not let a later publication or grant change this run.
        latest = core.publish(shared, shared_head, {path: private}, "after enqueue")
        db.execute("UPDATE projects SET head=%s WHERE id=%s", (latest, shared))
        db.execute("UPDATE projects SET default_access='read' WHERE id=%s", (hidden,))

    with closing(Evidence(run)) as ev:
        qualified = "@ops/" + path
        assert ev.read_knowledge(qualified)["content"] == common
        assert ev.read_knowledge(path)["content"] == active
        assert ev.read_knowledge(archive)["content"] == old
        assert ev.query_knowledge(["供应商旧接口"])["rows"][0]["path"] == archive
        assert ev.query_knowledge(["隐藏数据"])["total"] == 0
        assert ev.query_knowledge(["结算"])["rows"][0]["path"] == path
        results = ev.query_knowledge(["支付服务"])
        assert results["total"] == 4
        assert {row["path"] for row in results["rows"]} == {
            path,
            archive,
            qualified,
            "@standards/" + path,
        }
        assert {row["path"] for row in ev.bootstrap_brief()["knowledge_outline"]["shared"]} == {
            qualified,
            "@standards/" + path,
        }
        assert ev.read_knowledge(qualified)["content"] == common
        for invalid in ["@ops/../" + path, "../" + path, "@ops//bad.md", "index.md", "/tmp/bad.md"]:
            with pytest.raises(ValueError):
                ev.read_knowledge(invalid)
        with pytest.raises(AccessRevoked):
            ev.read_knowledge("@private/" + path)
        with core.connect() as db:
            db.execute("UPDATE projects SET default_access='none' WHERE id=%s", (shared,))
            db.execute("DELETE FROM reviewers WHERE project=%s", (granted,))
        # Cached Markdown must not outlive a grant.
        with pytest.raises(AccessRevoked):
            ev.read_knowledge(qualified)
        assert ev.query_knowledge(["团队约定"])["total"] == 0
        assert ev.bootstrap_brief()["knowledge_outline"]["shared"] == []
        with core.connect() as db:
            db.execute("DELETE FROM projects WHERE id=%s", (shared,))
            seed(org, "@ops", private)
            db.execute("UPDATE accounts SET org_role='org_admin' WHERE id=%s", (account,))
        # A new library with the same slug cannot replace the frozen one.
        with pytest.raises(AccessRevoked):
            ev.read_knowledge(qualified)
        assert ev.query_knowledge(["隐藏数据"])["total"] == 0
        assert ev.read_knowledge("@standards/" + path)["content"] == common
        with core.connect() as db:
            db.execute("UPDATE accounts SET org_role='member' WHERE id=%s", (account,))
            db.execute("DELETE FROM reviewers WHERE project=%s", (project,))
        with pytest.raises(AccessRevoked):
            ev.query_knowledge(["支付服务"])
        with pytest.raises(AccessRevoked):
            ev.read_knowledge(path)
