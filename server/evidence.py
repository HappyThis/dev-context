"""Task-scoped reads with stable event and Git references."""

import json
from functools import cached_property

from .core import archived_paths, connect, file_at, file_revisions, files_at, revision_in_history, valid_path


class AccessRevoked(Exception):
    pass


def text_slice(text, offset, size=3500):
    offset = max(0, offset)
    end = offset + size
    return {"text": text[offset:end], "next_offset": end if end < len(text) else None}


def page(rows, offset, size=5):
    offset = max(0, offset)
    end = offset + size
    return {"rows": rows[offset:end], "next_offset": end if end < len(rows) else None}


def event_text(value):
    return json.dumps(value, ensure_ascii=False, default=str)


class Evidence:
    def __init__(self, run):
        self.run = run
        self.project = run["project"]
        self.baseline = run["baseline"]
        with connect() as db:
            project = db.execute("SELECT org,remote FROM projects WHERE id=%s", (self.project,)).fetchone()
            self.company = db.execute(
                "SELECT id,head FROM projects WHERE org=%s AND remote='@environment'", (project["org"],),
            ).fetchone() if project else None
        if project is None:
            raise AccessRevoked("项目不存在")
        self.org = project["org"]
        self.remote = project["remote"]

    def require_access(self, db):
        actor = self.run["actor"]
        if actor is not None and not db.execute(
            """SELECT 1 FROM accounts a JOIN reviewers r ON r.account=a.id
               WHERE a.id=%s AND a.org=%s AND a.enabled AND r.project=%s AND r.role IN ('review','approve')""",
            (actor, self.org, self.project),
        ).fetchone():
            raise AccessRevoked("项目审阅权限已撤销")

    def event_scope(self, scope="history"):
        clauses = ["e.org=%s", "e.seq<=%s"]
        params = [self.org, self.run["end_seq"]]
        if self.remote != "@environment":
            clauses.append("EXISTS (SELECT 1 FROM event_projects ep WHERE ep.seq=e.seq AND ep.project=%s)")
            params.append(self.project)
        if scope == "window":
            clauses.append("e.seq>%s")
            params.append(self.run["start_seq"])
            if self.run["occurred_from"] is not None:
                clauses.extend(["e.occurred_at>=%s", "e.occurred_at<%s"])
                params.extend([self.run["occurred_from"], self.run["occurred_to"]])
        return clauses, params

    def find_events(self, scope="window", query=None, session_id=None, kind=None, before_seq=None,
                    after_seq=None, around_seq=None, occurred_from=None, occurred_to=None, limit=None):
        limit = 20 if limit is None else limit
        if not 1 <= limit <= 50:
            raise ValueError("每页事件数须在 1 到 50 之间")
        clauses, params = self.event_scope(scope)
        filters = [
            ("strpos(lower(e.body::text), lower(%s))>0", query),
            ("e.session_id=%s", session_id), ("e.kind=%s", kind),
            ("e.seq<%s", before_seq), ("e.seq>%s", after_seq),
            ("e.occurred_at>=%s", occurred_from), ("e.occurred_at<%s", occurred_to),
        ]
        for clause, value in filters:
            if value is not None:
                clauses.append(clause)
                params.append(value)
        order = "e.seq DESC" if before_seq is not None else "e.seq"
        if around_seq is not None:
            order = "abs(e.seq-%s), e.seq"
            params.append(around_seq)
        with connect() as db:
            self.require_access(db)
            rows = db.execute(
                "SELECT e.seq,e.kind,e.session_id,e.occurred_at,e.body FROM events e WHERE "
                + " AND ".join(clauses) + f" ORDER BY {order} LIMIT %s",
                (*params, limit + 1),
            ).fetchall()
        results = sorted(rows[:limit], key=lambda row: row["seq"])
        for row in results:
            body = row.pop("body")
            row["excerpt"] = (body.get("prompt") or body.get("last_assistant_message") or event_text(body))
            row["excerpt"] = str(row["excerpt"])[:420]
        return {
            "rows": results,
            "before_seq": results[0]["seq"] if results else None,
            "after_seq": results[-1]["seq"] if results else None,
            "more_in_search_order": len(rows) > limit,
        }

    def trace(self, seq):
        clauses, params = self.event_scope()
        with connect() as db:
            self.require_access(db)
            row = db.execute(
                "SELECT e.seq,e.kind,e.session_id,e.occurred_at,e.body FROM events e WHERE "
                + " AND ".join(clauses) + " AND e.seq=%s",
                (*params, seq),
            ).fetchone()
        if row is None:
            raise ValueError("事件不在授权快照中")
        return row

    @cached_property
    def documents(self):
        return files_at(self.project, self.baseline)

    def knowledge_scope(self, db, library, historical=False, revision=None):
        self.require_access(db)
        if library == "target" or self.remote == "@environment":
            return self.project, self.baseline
        if not self.company:
            raise ValueError("组织共享知识库不存在")
        if self.run["actor"] is not None:
            grant = db.execute("SELECT role FROM reviewers WHERE project=%s AND account=%s",
                               (self.company["id"], self.run["actor"])).fetchone()
            role = grant["role"] if grant else "read"
            if role == "none" or ((historical or revision not in (None, self.company["head"])) and role == "read"):
                raise AccessRevoked("没有此组织知识版本的读取权限")
        return self.company["id"], self.company["head"]

    def find_knowledge(self, view, query, path, offset, library="target"):
        with connect() as db:
            project, baseline = self.knowledge_scope(db, library, historical=view != "active")
        if view == "active":
            docs = self.documents if project == self.project else files_at(project, baseline)
            records = [(p, baseline, text) for p, text in sorted(docs.items())]
        elif view == "archive":
            records = []
            for p in archived_paths(project, baseline):
                revisions = file_revisions(project, baseline, p)
                deleted = next((index for index, rev in enumerate(revisions)
                                if file_at(project, rev, p) is None), None)
                if deleted is not None and deleted + 1 < len(revisions):
                    rev = revisions[deleted + 1]
                    records.append((p, rev, file_at(project, rev, p)))
        else:
            if not path or not valid_path(path):
                raise ValueError("查询历次版本时须指定文档路径")
            records = [(path, rev, file_at(project, rev, path))
                       for rev in file_revisions(project, baseline, path)]
        hits = []
        term = (query or "").casefold()
        for item_path, revision, text in records:
            if (path and item_path != path) or text is None:
                continue
            position = text.casefold().find(term)
            if term and position < 0 and term not in item_path.casefold():
                continue
            start = max(0, position - 90)
            hits.append({"path": item_path, "revision": revision, "excerpt": text[start:start + 420]})
        return page(hits, offset)

    def knowledge(self, path, revision, library="target"):
        with connect() as db:
            project, baseline = self.knowledge_scope(db, library, revision=revision)
        revision = revision or baseline
        if not valid_path(path) or not revision_in_history(project, revision, baseline):
            raise ValueError("指定文档或版本不在项目知识基线中")
        value = file_at(project, revision, path)
        if value is None:
            raise ValueError("指定版本没有此文档")
        return revision, value

    def runs(self, run_id=None, phrase=None, offset=0):
        with connect() as db:
            self.require_access(db)
            return db.execute(
                """SELECT id,kind,created,start_seq,end_seq,occurred_from,occurred_to,status,baseline,
                          report_summary,suggestions,decisions,approved_at,published_head
                   FROM runs WHERE project=%s AND (created,id)<(%s,%s)
                     AND (kind='analysis' OR jsonb_array_length(suggestions)>0)
                     AND (%s::uuid IS NULL OR id=%s::uuid)
                     AND (%s::text IS NULL OR strpos(lower(coalesce(report_summary,'') || coalesce(suggestions::text,'')),lower(%s::text))>0)
                   ORDER BY created DESC,id DESC LIMIT %s OFFSET %s""",
                (self.project, self.run["created"], self.run["id"], run_id, run_id,
                 phrase, phrase, 1 if run_id else 6, max(0, offset)),
            ).fetchall()

    def conversation(self):
        if self.run["kind"] != "chat":
            return []
        with connect() as db:
            self.require_access(db)
            rows = db.execute(
                """SELECT request->>'message' AS message, reply->>'message' AS answer FROM runs
                   WHERE project=%s AND actor=%s AND kind='chat' AND (created,id)<(%s,%s)
                   ORDER BY created DESC,id DESC LIMIT 8""",
                (self.project, self.run["actor"], self.run["created"], self.run["id"]),
            ).fetchall()
        return [{"message": row["message"][:1000], "answer": (row["answer"] or "")[:1000]}
                for row in reversed(rows)]

    def run_events(self, run_id, after_seq):
        with connect() as db:
            self.require_access(db)
            return db.execute(
                """SELECT e.seq,e.created,e.body FROM run_events e JOIN runs r ON r.id=e.run
                   WHERE r.project=%s AND e.run=%s AND e.seq>%s ORDER BY e.seq LIMIT 6""",
                (self.project, run_id, after_seq),
            ).fetchall()
