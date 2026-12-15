import argparse
import asyncio
import signal
import time
from contextlib import closing

from agents import MaxTurnsExceeded
from psycopg.types.json import Jsonb

from .agent import AgentResult, MAX_APPLY_ATTEMPTS, record, run_agent, run_apply_agent
from .core import (
    KNOWLEDGE_CATEGORIES,
    analysis_failure_message,
    connect,
    detect_secret,
    files_at,
    project_knowledge_limit,
    publish,
)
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
    """Validate Stage 1 pure atomic business suggestions (decoupled from file paths)."""
    for item in items:
        if item.action not in ("create", "update", "deprecate"):
            raise ValueError(f"不支持的审批类型：{item.action}")
        if item.category not in KNOWLEDGE_CATEGORIES:
            raise ValueError(f"分类必须属于 4 大固定分类之一：{item.category}")
        if (
            not item.title.strip()
            or not item.summary.strip()
            or not item.content.strip()
            or not item.reason.strip()
            or not item.quote.strip()
        ):
            raise ValueError("建议缺少标题、摘要、要点正文、原因或原文引用")
        if item.action in ("create", "update") and not (item.non_code_context or "").strip():
            raise ValueError("新增或变更建议缺少代码与本地运行之外的知识背景说明")
        for text_val in (
            item.title,
            item.summary,
            item.content,
            item.reason,
            item.non_code_context or "",
            item.quote,
        ):
            secret_err = detect_secret(text_val)
            if secret_err:
                raise ValueError(secret_err)
        values = list(evidence_values(evidence.trace(item.evidence_seq)["body"]))
        if not any(item.quote in value for value in values):
            raise ValueError("引文无法在授权原文中核对")


def analyze(evidence):
    return asyncio.run(run_agent(evidence))


def _claim_job():
    with connect() as db:
        db.execute(
            "UPDATE runs SET status='failed',finished=now() WHERE status='running' AND started<now()-interval '10 minutes'"
        )
        db.execute(
            """UPDATE runs SET status='apply_failed',
                               apply_error=COALESCE(apply_error, '应用入库超时，请点击重试入库'),
                               finished=now()
               WHERE status='applying' AND started IS NOT NULL AND started<now()-interval '10 minutes'"""
        )
        # Prioritize Stage 2 applying runs so reviewers get fast commit feedback
        applying = db.execute(
            """UPDATE runs SET started=now() WHERE id=(
               SELECT id FROM runs WHERE status='applying' AND started IS NULL
               ORDER BY approved_at NULLS FIRST, created, id FOR UPDATE SKIP LOCKED LIMIT 1)
               RETURNING *"""
        ).fetchone()
        if applying:
            return "apply", applying

        queued = db.execute(
            """UPDATE runs SET status='running',started=now() WHERE id=(
               SELECT id FROM runs WHERE status='queued' AND kind='analysis'
               ORDER BY created,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *"""
        ).fetchone()
        if queued:
            return "analyze", queued
    return None, None


def _run_stage1(run, analyzer):
    try:
        with closing(Evidence(run)) as evidence:
            with connect() as db:
                evidence.require_access(db)
            record(run["id"], {"type": "agent.started", "kind": run["kind"]})
            result = AgentResult.model_validate(analyzer(evidence))
            if result.suggestions and not result.report_summary.strip():
                raise ValueError("审批报告缺少摘要")
            check(result.suggestions, evidence)
        suggestions = [item.model_dump() for item in result.suggestions]
        with connect() as db:
            evidence.require_access(db)
            project = db.execute(
                "SELECT * FROM projects WHERE id=%s FOR UPDATE", (run["project"],)
            ).fetchone()
            running = db.execute(
                "SELECT 1 FROM runs WHERE id=%s AND status='running' FOR UPDATE",
                (run["id"],),
            ).fetchone()
            if not running:
                return True
            if run["generation"] == project["generation"] and run["baseline"] == project["head"]:
                if project["current_run"] and project["current_run"] != run["id"]:
                    db.execute(
                        "UPDATE runs SET status='superseded' WHERE id=%s AND status='ready'",
                        (project["current_run"],),
                    )
                if not suggestions:
                    status = "approved"
                    next_cursor = max(int(project["cursor"] or 0), int(run["end_seq"] or 0))
                    db.execute(
                        "UPDATE projects SET current_run=%s,cursor=%s WHERE id=%s",
                        (run["id"], next_cursor, project["id"]),
                    )
                    db.execute(
                        """UPDATE runs SET status='approved',report_summary=%s,suggestions=%s,
                                          decisions='[]'::jsonb,published_head=%s,finished=now()
                           WHERE id=%s AND status='running'""",
                        (result.report_summary, Jsonb(suggestions), project["head"], run["id"]),
                    )
                else:
                    status = "ready"
                    db.execute(
                        "UPDATE projects SET current_run=%s WHERE id=%s",
                        (run["id"], project["id"]),
                    )
                    db.execute(
                        """UPDATE runs SET status='ready',report_summary=%s,suggestions=%s,finished=now()
                           WHERE id=%s AND status='running'""",
                        (result.report_summary, Jsonb(suggestions), run["id"]),
                    )
            else:
                status = "superseded"
                db.execute(
                    """UPDATE runs SET status='superseded',report_summary=%s,suggestions=%s,finished=now()
                       WHERE id=%s AND status='running'""",
                    (result.report_summary, Jsonb(suggestions), run["id"]),
                )
            db.execute(
                "INSERT INTO run_events(run,body) VALUES(%s,%s)",
                (run["id"], Jsonb({"type": "agent." + status, "suggestions": len(suggestions)})),
            )
    except (KeyboardInterrupt, SystemExit):
        with connect() as db:
            db.execute(
                "UPDATE runs SET status='queued',started=NULL WHERE id=%s AND status='running'",
                (run["id"],),
            )
        raise
    except Exception as error:
        status = "incomplete" if isinstance(error, (TimeoutError, MaxTurnsExceeded)) else "failed"
        detail = {
            "type": "agent." + status,
            "error": type(error).__name__,
            "message": analysis_failure_message(error, getattr(error, "status_code", None)),
        }
        if getattr(error, "status_code", None) is not None:
            detail["http_status"] = error.status_code
        with connect() as db:
            db.execute(
                "UPDATE runs SET status=%s,finished=now() WHERE id=%s AND status='running'",
                (status, run["id"]),
            )
            db.execute(
                "INSERT INTO run_events(run,body) VALUES(%s,%s)",
                (run["id"], Jsonb(detail)),
            )
    return True


def _run_stage2(run, applier=None):
    try:
        with connect() as db:
            project = db.execute(
                "SELECT * FROM projects WHERE id=%s", (run["project"],)
            ).fetchone()
            if not project:
                raise AccessRevoked("项目不存在")
            pinned_rows = db.execute(
                "SELECT path FROM knowledge_pins WHERE project=%s", (project["id"],)
            ).fetchall()
            pinned_paths = {row["path"] for row in pinned_rows}
            limit_bytes = project_knowledge_limit(db, project)

        suggestions = run["suggestions"] or []
        decisions = run["decisions"] or []
        # Strictly filter ONLY human-approved items; NEVER pass rejected items to Stage 2
        approved_items = [
            suggestions[d["item"]]
            for d in decisions
            if d.get("approved") and 0 <= d.get("item", -1) < len(suggestions)
        ]
        if not approved_items:
            with connect() as db:
                project = db.execute(
                    "SELECT * FROM projects WHERE id=%s FOR UPDATE", (run["project"],)
                ).fetchone()
                next_cursor = max(int(project["cursor"] or 0), int(run["end_seq"] or 0))
                db.execute(
                    "UPDATE projects SET cursor=%s,current_run=%s WHERE id=%s",
                    (next_cursor, run["id"], project["id"]),
                )
                db.execute(
                    """UPDATE runs SET status='approved',published_head=%s,apply_error=NULL,finished=now()
                       WHERE id=%s AND status='applying'""",
                    (project["head"], run["id"]),
                )
            return True

        current_docs = files_at(project["id"], project["head"])
        apply_result, git_changes, archived_records, removed_active, attempts = asyncio.run(
            run_apply_agent(
                run_id=run["id"],
                remote=project["remote"],
                approved_items=approved_items,
                current_docs=current_docs,
                pinned_paths=pinned_paths,
                limit_bytes=limit_bytes,
                executor=applier,
            )
        )

        with connect() as db:
            project = db.execute(
                "SELECT * FROM projects WHERE id=%s FOR UPDATE", (run["project"],)
            ).fetchone()
            still_applying = db.execute(
                "SELECT 1 FROM runs WHERE id=%s AND status='applying' FOR UPDATE",
                (run["id"],),
            ).fetchone()
            if not still_applying:
                return True
            summary = (apply_result.summary or "").strip() or "应用已批准知识变更"
            commit_msg = f"Apply {run['id']}: {summary[:120]}"
            new_head = publish(project["id"], project["head"], git_changes, commit_msg)

            for arch_path, reason in archived_records:
                db.execute(
                    """INSERT INTO knowledge_archives(project, path, archived_by, reason)
                       VALUES(%s, %s, %s, %s)
                       ON CONFLICT(project, path) DO UPDATE
                         SET archived_at=now(), archived_by=excluded.archived_by, reason=excluded.reason""",
                    (project["id"], arch_path, run["approved_by"], reason),
                )
            for removed_path in removed_active:
                db.execute(
                    "DELETE FROM knowledge_pins WHERE project=%s AND path=%s",
                    (project["id"], removed_path),
                )

            next_cursor = max(int(project["cursor"] or 0), int(run["end_seq"] or 0))
            db.execute(
                "UPDATE projects SET head=%s,cursor=%s,generation=generation+1,current_run=%s WHERE id=%s",
                (new_head, next_cursor, run["id"], project["id"]),
            )
            db.execute(
                """UPDATE runs
                      SET status='published',
                          published_head=%s,
                          apply_summary=%s,
                          apply_error=NULL,
                          apply_attempts=apply_attempts+%s,
                          finished=now()
                    WHERE id=%s AND status='applying'""",
                (new_head, summary, attempts, run["id"]),
            )
            db.execute(
                "INSERT INTO run_events(run,body) VALUES(%s,%s)",
                (
                    run["id"],
                    Jsonb(
                        {
                            "type": "agent.published",
                            "published_head": new_head,
                            "files_changed": len(git_changes),
                            "archived": len(archived_records),
                        }
                    ),
                ),
            )
    except (KeyboardInterrupt, SystemExit):
        with connect() as db:
            db.execute(
                "UPDATE runs SET started=NULL WHERE id=%s AND status='applying'",
                (run["id"],),
            )
        raise
    except Exception as error:
        message = (
            str(error)[:500] if type(error) is ValueError and not detect_secret(str(error))
            else analysis_failure_message(error, getattr(error, "status_code", None))
        )
        with connect() as db:
            db.execute(
                """UPDATE runs
                      SET status='apply_failed',
                          apply_error=%s,
                          apply_attempts=apply_attempts+%s,
                          finished=now()
                    WHERE id=%s AND status='applying'""",
                (message, MAX_APPLY_ATTEMPTS, run["id"]),
            )
            db.execute(
                "INSERT INTO run_events(run,body) VALUES(%s,%s)",
                (
                    run["id"],
                    Jsonb(
                        {
                            "type": "agent.apply_failed",
                            "error": type(error).__name__,
                            "message": message,
                        }
                    ),
                ),
            )
    return True


def once(analyzer=analyze, applier=None):
    kind, run = _claim_job()
    if not run:
        return False
    if kind == "apply":
        return _run_stage2(run, applier=applier)
    return _run_stage1(run, analyzer=analyzer)


def stop_worker(_signum, _frame):
    raise SystemExit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_worker)
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    while True:
        worked = once()
        if args.once:
            break
        if not worked:
            time.sleep(1)
