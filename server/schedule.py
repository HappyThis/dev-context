"""Enqueue analyses for projects with new evidence at the configured interval."""

import os
from uuid import uuid4
from .core import connect, coverage


def schedule():
    interval = int(os.getenv("DEVCONTEXT_ANALYSIS_INTERVAL", "86400"))
    if interval <= 0:
        return
    with connect() as c:
        projects = c.execute(
            """SELECT p.* FROM projects p WHERE NOT EXISTS (
                 SELECT 1 FROM runs r WHERE r.id=p.current_run AND r.status='ready'
               ) ORDER BY p.id FOR UPDATE SKIP LOCKED"""
        ).fetchall()
        for project in projects:
            id = project["id"]
            previous = c.execute(
                """SELECT status,end_seq,created>now()-(%s * interval '1 second') AS recent FROM runs
                   WHERE project=%s AND kind='analysis' AND occurred_from IS NULL ORDER BY created DESC LIMIT 1""",
                (interval, id),
            ).fetchone()
            if previous and (
                previous["recent"] or previous["status"] in ("queued", "running")
            ):
                continue
            end = coverage(c, project)
            if end <= project["cursor"] or (
                previous
                and previous["end_seq"] >= end
                and previous["status"] == "ready"
            ):
                continue
            gen = project["generation"] + 1
            c.execute("UPDATE projects SET generation=%s WHERE id=%s", (gen, id))
            c.execute(
                "INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status) VALUES(%s,%s,%s,%s,%s,%s,'queued')",
                (uuid4(), id, gen, project["head"], project["cursor"], end),
            )
