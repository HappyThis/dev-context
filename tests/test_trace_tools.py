"""Trace tool contracts with real PostgreSQL cursors and a run-local snapshot."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

import pytest
from test_agent import add_trace
from test_pipeline import assign_reviewer, auth, report, tenant

from server import core, worker
from server.evidence import AccessRevoked, Evidence, event_text
from server.trace_excerpt import generate_excerpt


def test_whole_body_excerpt_counts_all_hits_and_merges_ordered_windows():
    text = "甲" * 100 + "供应商" + "乙" * 30 + "并发" + "丙" * 300 + "API" + "aPi" * 350
    result = generate_excerpt(text, ["api", "不存在", "并发", "供应商", "API"], max_chars=300, radius=50)
    assert result["hits"] == {"api": 351, "并发": 1, "供应商": 1}
    assert result["excerpt"] == f"…[+50]…{text[50:185]}…[+200]…{text[385:488]}…[+1000]…"
    assert result["total_chars"] == len(text)
    assert generate_excerpt("短文本", ["短"], max_chars=300, radius=50)["excerpt"] == "短文本"


def test_head_tail_and_greedy_budget_include_exact_gap_lengths():
    text = "头" + "文" * 998 + "尾"
    for terms in ([], ["不存在"]):
        out = generate_excerpt(text, terms, max_chars=300, radius=50)
        assert out["excerpt"] == text[:146] + "…[+708]…" + text[-146:]
    text = "这" * 500 + "first" + "a" * 200 + "second" + "文" * 300 + "last"
    for budget in (80, 100, 160, 200, 300):
        result = generate_excerpt(text, ["last", "second", "first"], max_chars=budget, radius=50)
        assert len(result["excerpt"]) <= budget
        assert "first" in result["excerpt"] and len(result["hits"]) == 3
        if budget >= 160:
            assert "second" in result["excerpt"]
        pos = 0
        for i, part in enumerate(re.split(r"…\[\+(\d+)\]…", result["excerpt"])):
            if i % 2:
                pos += int(part)
            else:
                assert text[pos : pos + len(part)] == part
                pos += len(part)
        assert pos == len(text)


def test_occurrence_selection_uses_full_counts_and_character_offsets():
    text = "".join("字" * 480 + f"#{i}退款" for i in range(1, 13))
    result = generate_excerpt(
        text, ["退款"], occurrences=[1, 5, -1, 12, 13, -14], max_chars=3500, radius=300
    )
    assert result["hits"] == {"退款": 12}
    assert result["missing_occurrences"] == {"退款": [13, -14]}
    for i in (1, 5, 12):
        assert f"#{i}退款" in result["excerpt"]
    assert result["excerpt"].count("退款") == 3
    text = "İ" * 500 + "a.b" + "c" * 300 + "axb" + "A.B" * 450 + "结尾"
    last = generate_excerpt(text, ["a.b"], occurrences=[-1], max_chars=200, radius=300)
    assert last["hits"] == {"a.b": 451}
    assert last["excerpt"].endswith("A.B结尾")
    first = generate_excerpt(text, ["a.b"], max_chars=200, radius=300)
    assert "a.b" in first["excerpt"] and len(first["excerpt"]) <= 200
    with pytest.raises(ValueError):
        generate_excerpt(text, ["a.b"], occurrences=[0], max_chars=200, radius=300)


@pytest.fixture
def trace_run(client):
    admin = auth(client, "admin@localhost", "integration-password")
    org, user = tenant(client, admin, "trace-tools")
    repo = "https://example.test/repo.git"
    seqs = []
    for i, time in enumerate([4, 1, 4, 2, None, 1, None]):
        body = {
            "turn_id": "turn-1",
            "tool_name": "test",
            "tool_input": {"content": 'A"\\\n供应商'},
            "tool_response": "中" * (470 + i % 3) + "受限于供应商" + "🚲" * 350 + "最后",
        }
        seq = add_trace(client, user, repo, str(i), "", f"s{i % 3}", "PostToolUse", body)
        seqs.append(seq)
        with core.connect() as db:
            db.execute("UPDATE events SET occurred_at=to_timestamp(%s) WHERE seq=%s", (time, seq))
    project = next(
        row["id"]
        for row in client.get("/api/projects", headers=user).json()
        if row["remote"].endswith("/repo")
    )
    assign_reviewer(client, admin, org, project, user)
    run_id = client.post(f"/api/projects/{project}/analyze", headers=user).json()["id"]
    add_trace(client, user, repo, "later", "this event arrived after the run started")
    with core.connect() as db:
        run = db.execute("SELECT * FROM runs WHERE id=%s", (run_id,)).fetchone()
    return run, seqs


def test_cursor_paging_ordering_and_budget(trace_run):
    run, seqs = trace_run
    with closing(Evidence(run)) as ev:
        for order, idxs in {
            "seq asc": [0, 1, 2, 3, 4, 5, 6],
            "seq desc": [6, 5, 4, 3, 2, 1, 0],
            "occurred_at asc": [1, 5, 3, 0, 2, 4, 6],
            "occurred_at desc": [2, 0, 3, 5, 1, 6, 4],
            "body_chars desc": [2, 5, 1, 4, 0, 3, 6],
        }.items():
            page = ev.query_traces(order_by=order, max_chars=500, excerpt_chars=1000)
            assert set(page) == {"cursor", "total", "next_offset", "rows"}
            assert len(page["rows"]) == 1
            assert page["next_offset"] == 1
            assert len(event_text(page)) <= 500
            token = page["cursor"]
            assert page == ev.query_traces(cursor=token, max_chars=500, excerpt_chars=1000)
            seen = []
            while True:
                assert page["total"] == 7
                seen.extend(row["seq"] for row in page["rows"])
                if page["next_offset"] is None:
                    break
                assert page["next_offset"] == len(seen) <= 7
                page = ev.query_traces(cursor=token, offset=len(seen), limit=2)
            assert seen == [seqs[i] for i in idxs]
            assert ev.query_traces(cursor=token, offset=1, limit=1, select=["seq"])["rows"] == [
                {"seq": seen[1]}
            ]
            assert ev.query_traces(cursor=token, offset=7)["rows"] == []
        grouped = ev.query_traces(group_by="session_id", limit=1)
        assert grouped["total"] == 3
        rest = ev.query_traces(cursor=grouped["cursor"], offset=grouped["next_offset"])
        groups = grouped["rows"] + rest["rows"]
        assert [g["group_value"] for g in groups] == ["s0", "s2", "s1"]
        assert [g["event_count"] for g in groups] == [3, 2, 2]
        assert rest["next_offset"] is None


def test_trace_query_and_reader_use_the_same_body(trace_run):
    run, seqs = trace_run
    terms = ["不存在", "受限于", "供应商"]
    with closing(Evidence(run)) as ev:
        result = ev.query_traces(
            where=[{"field": "tool_response", "op": "contains_any", "value": terms}]
        )
        assert result["total"] == 7
        assert all("受限于供应商" in r["excerpt"] for r in result["rows"])
        row = result["rows"][0]
        assert row["hits"] == {"受限于": 1, "供应商": 2}
        full = ev.read_trace_event(seqs[0])
        assert row["total_chars"] == len(full["text"])
        assert json.loads(full["text"]) == ev.trace(seqs[0])["body"]
        read = ev.read_trace_event(seqs[0], keywords=terms, occurrences=[-1], max_chars=200)
        assert read["hits"] == row["hits"]
        assert "受限于供应商" in read["excerpt"] and len(read["excerpt"]) <= 200
        field = ev.read_trace_event(seqs[0], field="tool_response", keywords=["供应商"])
        assert field["hits"] == {"供应商": 1}
        assert "供应商" in field["excerpt"]
        assert ev.read_trace_event(seqs[0], field="tool_response", offset=-2)["text"] == "最后"
        start, chunks = 0, []
        while start is not None:
            part = ev.read_trace_event(seqs[0], offset=start, max_chars=200)
            chunks.append(part["text"])
            start = part["next_offset"]
        assert "".join(chunks) == full["text"]
        assert ev.query_traces(where=[{"field": "text", "op": "contains", "value": "absent"}]) == {
            "cursor": None,
            "total": 0,
            "next_offset": None,
            "rows": [],
        }
        with pytest.raises(ValueError):
            ev.read_trace_event(seqs[-1] + 1)
        with pytest.raises(ValueError):
            ev.read_trace_event(seqs[0], occurrences=[1])


def test_cursor_ownership_parallel_reads_scope_and_revocation(trace_run):
    run, seqs = trace_run
    run = {**run, "start_seq": seqs[1]}
    with closing(Evidence(run)) as ev, closing(Evidence(run)) as other:
        assert ev.query_traces()["total"] == 5
        token = ev.query_traces(source="history_events", select=["seq"])["cursor"]
        with pytest.raises(ValueError):
            other.query_traces(cursor=token)
        with pytest.raises(ValueError):
            ev.query_traces(cursor=token, where=[{"field": "seq", "op": "gt", "value": seqs[3]}])
        with ThreadPoolExecutor(4) as pool:
            positions = [3, 0, 2, 1, 4, 5, 6, 4, 0]
            rows = list(
                pool.map(
                    lambda i: ev.query_traces(cursor=token, offset=i, limit=1)["rows"][0], positions
                )
            )
        assert rows == [{"seq": seqs[i]} for i in positions]
        with core.connect() as db:
            db.execute("DELETE FROM reviewers WHERE project=%s", (run["project"],))
        with pytest.raises(AccessRevoked):
            ev.query_traces(cursor=token)
        with pytest.raises(AccessRevoked):
            ev.read_trace_event(seqs[0])
    with pytest.raises(ValueError):
        ev.query_traces(cursor=token)


@pytest.mark.parametrize("fail", [False, True])
def test_worker_releases_trace_session(trace_run, fail):
    sessions = []

    def analyze(evidence):
        token = evidence.query_traces()["cursor"]
        db = evidence._cursors._db
        sessions.append(db)
        with core.connect() as observer:
            row = observer.execute(
                "SELECT state FROM pg_stat_activity WHERE pid=%s", (db.info.backend_pid,)
            ).fetchone()
        assert row["state"] == "idle"
        held = db.execute("SELECT * FROM pg_cursors WHERE name=%s", (token,)).fetchone()
        assert held["is_holdable"] and held["is_scrollable"]
        if fail:
            raise TimeoutError
        return report()

    assert worker.once(analyze)
    assert len(sessions) == 1 and sessions[0].closed
    with core.connect() as db:
        run, _ = trace_run
        status = db.execute("SELECT status FROM runs WHERE id=%s", (run["id"],)).fetchone()["status"]
    assert status == ("incomplete" if fail else "approved")
