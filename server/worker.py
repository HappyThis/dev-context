import argparse
import asyncio
import signal
import time
from pathlib import PurePosixPath

from agents import MaxTurnsExceeded
from psycopg.types.json import Jsonb

from .agent import AgentResult, record, run_agent
from .core import connect, valid_path
from .evidence import AccessRevoked, Evidence


def evidence_values(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from evidence_values(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from evidence_values(item)


def check(items, evidence):
    known = evidence.documents
    used = set()
    for item in items:
        path = item.path
        if not valid_path(path) or PurePosixPath(path).name == "index.md" or path in used:
            raise ValueError("无效或重复的建议路径")
        if (item.action == "add") == (path in known):
            raise ValueError("建议与知识基线不符")
        if not item.title.strip() or not item.reason.strip() or not item.quote.strip():
            raise ValueError("建议缺少标题、原因或引用")
        if item.action in ("add", "modify"):
            if not (item.non_code_context or "").strip():
                raise ValueError("建议缺少代码以外的知识背景")
            if not item.markdown.strip():
                raise ValueError("建议缺少完整文档")
        if item.action == "modify" and item.markdown == known[path]:
            raise ValueError("建议未修改文档")
        if item.evidence_seq is None:
            request = evidence.run["request"] or {}
            values = [request.get("message", "")] if evidence.run["kind"] == "chat" else []
        else:
            values = evidence_values(evidence.trace(item.evidence_seq)["body"])
        if not any(item.quote in value for value in values):
            raise ValueError("引文无法在授权原文中核对")
        used.add(path)


def analyze(evidence):
    return asyncio.run(run_agent(evidence))


def once(analyzer=analyze):
    with connect() as db:
        db.execute(
            "UPDATE runs SET status='failed',finished=now() WHERE status='running' AND started<now()-interval '10 minutes'"
        )
        run = db.execute(
            """UPDATE runs SET status='running',started=now() WHERE id=(
               SELECT id FROM runs WHERE status='queued' ORDER BY created,id
               FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *"""
        ).fetchone()
    if not run:
        return False
    try:
        evidence = Evidence(run)
        with connect() as db:
            evidence.require_access(db)
        record(run["id"], {"type": "agent.started", "kind": run["kind"]})
        result = AgentResult.model_validate(analyzer(evidence))
        if result.suggestions and not result.report_summary.strip():
            raise ValueError("审批报告缺少摘要")
        check(result.suggestions, evidence)
        suggestions = [item.model_dump() for item in result.suggestions]
        reply = Jsonb({"message": result.message}) if run["kind"] == "chat" else None
        with connect() as db:
            evidence.require_access(db)
            project = db.execute(
                "SELECT * FROM projects WHERE id=%s FOR UPDATE", (run["project"],)
            ).fetchone()
            running = db.execute("SELECT 1 FROM runs WHERE id=%s AND status='running' FOR UPDATE",
                                 (run["id"],)).fetchone()
            if not running:
                return True
            if run["kind"] == "chat" and not suggestions:
                status = "completed"
            elif run["generation"] == project["generation"] and run["baseline"] == project["head"]:
                status = "ready"
                if project["current_run"] and project["current_run"] != run["id"]:
                    db.execute("UPDATE runs SET status='superseded' WHERE id=%s AND status='ready'",
                               (project["current_run"],))
                db.execute("UPDATE projects SET current_run=%s WHERE id=%s", (run["id"], project["id"]))
            else:
                status = "superseded"
            db.execute(
                """UPDATE runs SET status=%s,reply=%s,report_summary=%s,suggestions=%s,finished=now()
                   WHERE id=%s AND status='running'""",
                (status, reply, result.report_summary, Jsonb(suggestions), run["id"]),
            )
            db.execute("INSERT INTO run_events(run,body) VALUES(%s,%s)",
                       (run["id"], Jsonb({"type": "agent." + status, "suggestions": len(suggestions)})))
    except (KeyboardInterrupt, SystemExit):
        with connect() as db:
            db.execute(
                "UPDATE runs SET status='queued',started=NULL WHERE id=%s AND status='running'",
                (run["id"],),
            )
        raise
    except Exception as error:
        status = "incomplete" if isinstance(error, (TimeoutError, MaxTurnsExceeded)) else "failed"
        detail = {"type": "agent." + status, "error": type(error).__name__}
        if getattr(error, "status_code", None) is not None:
            detail["http_status"] = error.status_code
        with connect() as db:
            db.execute("UPDATE runs SET status=%s,finished=now() WHERE id=%s AND status='running'",
                       (status, run["id"]))
            db.execute("INSERT INTO run_events(run,body) VALUES(%s,%s)", (run["id"], Jsonb(detail)))
    return True


def stop_worker(_signum, _frame):
    raise SystemExit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_worker)
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    next_check = time.monotonic() + 60
    while True:
        if not args.once and time.monotonic() >= next_check:
            from .schedule import schedule

            schedule()
            next_check = time.monotonic() + 60
        worked = once()
        if args.once:
            break
        if not worked:
            time.sleep(1)
