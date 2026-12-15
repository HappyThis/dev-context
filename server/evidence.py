"""Task-scoped evidence reads: Layer 0 bootstrap, structured trace DSL, verbatim reader, and Git knowledge."""

import json
from functools import cached_property
from threading import Lock

from .analysis_knowledge import (
    read_page,
    readable_shared_libraries,
    search_page,
    shared_baselines,
)
from .core import (
    KNOWLEDGE_CATEGORIES,
    active_knowledge_bytes,
    archive_docs,
    build_manifest,
    connect,
    extract_doc_meta,
    file_at,
    files_at,
    is_archive_path,
    project_knowledge_limit,
    valid_knowledge_path,
    valid_shared_remote,
)
from .trace_cursor import TraceCursors
from .trace_excerpt import generate_excerpt


class AccessRevoked(PermissionError):
    pass


def event_text(value):
    return json.dumps(value, ensure_ascii=False, default=str)


def head_tail(text, limit=120):
    if not text or len(text) <= limit:
        return text or ""
    head = int(limit * 0.6)
    tail = max(10, limit - head - 3)
    return text[:head].rstrip() + " … " + text[-tail:].lstrip()


def slice_text(text, offset=0, max_chars=3500):
    limit = max(200, min(3500, max_chars))
    total = len(text)
    if offset < 0:
        start = max(0, total + offset)
    else:
        start = min(total, offset)
    end = min(total, start + limit)
    return {
        "start_offset": start,
        "text": text[start:end],
        "next_offset": end if end < total else None,
        "total_chars": total,
    }


# Static whitelist for structured trace DSL (zero user text enters SQL syntax).
TRACE_META_FIELDS = {
    "seq": "e.seq",
    "session_id": "e.session_id",
    "kind": "e.kind",
    "occurred_at": "e.occurred_at",
    "turn_id": "e.body->>'turn_id'",
    "tool_use_id": "e.body->>'tool_use_id'",
    "agent_id": "e.body->>'agent_id'",
    "tool_name": "e.body->>'tool_name'",
    "body_chars": "length(e.body::text)",
}
TRACE_TEXT_FIELDS = {
    "prompt": "coalesce(e.body->>'prompt', '')",
    "tool_input": "coalesce(e.body->>'tool_input', '')",
    "tool_response": "coalesce(e.body->>'tool_response', '')",
    "last_assistant_message": "coalesce(e.body->>'last_assistant_message', '')",
}
TRACE_WHERE_FIELDS = TRACE_META_FIELDS | TRACE_TEXT_FIELDS | {"text": "e.body::text"}
TRACE_ORDER_FIELDS = {
    "seq asc": "e.seq ASC",
    "seq desc": "e.seq DESC",
    "occurred_at asc": "e.occurred_at ASC NULLS LAST, e.seq ASC",
    "occurred_at desc": "e.occurred_at DESC NULLS LAST, e.seq DESC",
    "body_chars desc": "length(e.body::text) DESC, e.seq ASC",
}
TRACE_GROUP_FIELDS = {
    "session_id": "e.session_id",
    "kind": "e.kind",
    "tool_name": "coalesce(e.body->>'tool_name', '')",
}
NUMERIC_FIELDS = {"seq", "body_chars"}


class Evidence:
    def __init__(self, run):
        self.run = run
        self.project = run["project"]
        self.baseline = run["baseline"]
        with connect() as db:
            project = db.execute(
                "SELECT org,remote,kind,byte_limit FROM projects WHERE id=%s", (self.project,)
            ).fetchone()
            if project is None:
                raise AccessRevoked("项目不存在")
            self.org = project["org"]
            self.remote = project["remote"]
            self.limit_bytes = project_knowledge_limit(db, project)
            # Pre-upgrade jobs have no snapshot yet. An empty snapshot is intentional.
            self.shared_baselines = (run.get("agent_config") or {}).get("shared_baselines")
            if self.shared_baselines is None:
                self.shared_baselines = shared_baselines(db, self.org, run["actor"])
            self.archive_reasons = {
                row["path"]: row["reason"]
                for row in db.execute(
                    "SELECT path, reason FROM knowledge_archives WHERE project=%s", (self.project,)
                )
            }
        self._shared_cache = {}
        self._shared_lock = Lock()
        self._cursors = TraceCursors()

    def close(self):
        self._cursors.close()

    def require_access(self, db):
        actor = self.run["actor"]
        if actor is not None and not db.execute(
            """SELECT 1
                 FROM accounts a
                 LEFT JOIN reviewers r ON r.account=a.id AND r.project=%s
                WHERE a.id=%s AND a.org=%s AND a.enabled
                  AND (a.org_role='org_admin' OR r.role='approve')""",
            (self.project, actor, self.org),
        ).fetchone():
            raise AccessRevoked("项目准入审批权限已撤销")

    def event_scope(self, scope="history"):
        clauses = ["e.org=%s", "e.seq<=%s"]
        params = [self.org, self.run["end_seq"]]
        if self.remote != "@environment":
            clauses.append(
                "EXISTS (SELECT 1 FROM event_projects ep WHERE ep.seq=e.seq AND ep.project=%s)"
            )
            params.append(self.project)
        if scope == "window":
            clauses.append("e.seq>%s")
            params.append(self.run["start_seq"])
        return clauses, params

    @cached_property
    def documents(self):
        return files_at(self.project, self.baseline)

    def _shared_scope(self, db):
        # Never grant new scope mid-run or serve cached content after revocation.
        return {
            row["remote"]: row["id"]
            for row in readable_shared_libraries(db, self.org, self.run["actor"])
            if str(row["id"]) in self.shared_baselines
        }

    def _shared_documents(self, library_id):
        with self._shared_lock:
            if library_id not in self._shared_cache:
                docs = files_at(library_id, self.shared_baselines[str(library_id)])
                self._shared_cache[library_id] = {
                    path: text for path, text in docs.items()
                    if valid_knowledge_path(path, is_global=True) and not is_archive_path(path)
                }
            return self._shared_cache[library_id]

    def bootstrap_brief(self, max_chars=6000):
        """Build deterministic Layer 0 brief: task bounds, capacity gauge, session map, knowledge outline."""
        clauses, params = self.event_scope("window")
        where_sql = " AND ".join(clauses)
        with connect() as db:
            self.require_access(db)
            kind_rows = db.execute(
                f"SELECT e.kind, count(*) AS cnt FROM events e WHERE {where_sql} GROUP BY e.kind",
                params,
            ).fetchall()
            session_rows = db.execute(
                f"""SELECT
                      e.session_id,
                      min(e.seq) AS first_seq,
                      max(e.seq) AS last_seq,
                      count(*) AS event_count,
                      coalesce(
                        (array_agg(e.seq ORDER BY e.seq) FILTER (WHERE e.kind='UserPromptSubmit'))[1:10],
                        '{{}}'
                      ) AS prompt_seqs,
                      (array_agg(left(e.body->>'prompt', 240) ORDER BY e.seq)
                        FILTER (WHERE e.kind='UserPromptSubmit'))[1] AS first_prompt,
                      (array_agg(left(e.body->>'last_assistant_message', 240) ORDER BY e.seq DESC)
                        FILTER (WHERE e.kind='Stop'))[1] AS last_stop
                    FROM events e
                    WHERE {where_sql}
                    GROUP BY e.session_id
                    ORDER BY max(e.seq) DESC
                    LIMIT 21""",
                params,
            ).fetchall()
            total_sessions = db.execute(
                f"SELECT count(DISTINCT e.session_id) AS n FROM events e WHERE {where_sql}",
                params,
            ).fetchone()["n"]

            shared = self._shared_scope(db)

        shared_outline = []
        for slug, library_id in shared.items():
            if len(shared_outline) >= 20:
                break
            docs = self._shared_documents(library_id)
            for path in sorted(docs)[:20 - len(shared_outline)]:
                meta = extract_doc_meta(path, docs[path])
                shared_outline.append(
                    {"path": f"{slug}/{path}", "name": meta["name"], "description": meta["description"]}
                )

        docs = self.documents
        used_bytes = active_knowledge_bytes(docs, is_global=False)
        limit_bytes = self.limit_bytes or 65536
        target_outline = [
            {
                "path": item["path"],
                "name": item["name"],
                "description": item["description"],
                "category": item["category"],
                "bytes": item["bytes"],
            }
            for item in build_manifest(docs, is_global=False)
        ]
        archive_outline = [
            {
                "path": path,
                "name": extract_doc_meta(path, text)["name"],
                "description": extract_doc_meta(path, text)["description"],
            }
            for path, text in sorted(archive_docs(docs).items())
        ][:20]
        kind_counts = {row["kind"]: int(row["cnt"]) for row in kind_rows}
        total_events = sum(kind_counts.values())

        brief = {
            "task": "analysis",
            "project": self.remote,
            "baseline": self.baseline,
            "categories": list(KNOWLEDGE_CATEGORIES),
            "capacity": {
                "used_bytes": used_bytes,
                "limit_bytes": limit_bytes,
                "remaining_bytes": max(0, limit_bytes - used_bytes),
                "usage_percent": round(used_bytes * 100 / limit_bytes, 1) if limit_bytes else 0.0,
            },
            "window": {
                "start_seq": self.run["start_seq"],
                "end_seq": self.run["end_seq"],
                "total_events": total_events,
                "total_sessions": int(total_sessions),
                "kind_counts": kind_counts,
            },
            "knowledge_outline": {
                "target_active": target_outline,
                "target_archive": archive_outline,
                "shared": shared_outline,
            },
            "sessions": [],
        }

        # Pack sessions within Layer 0 character budget.
        all_sessions = [
            {
                "session_id": row["session_id"],
                "seq_range": [row["first_seq"], row["last_seq"]],
                "event_count": int(row["event_count"]),
                "prompt_seqs": list(row["prompt_seqs"] or []),
                "first_prompt": head_tail(row["first_prompt"] or "", 120),
                "last_stop": head_tail(row["last_stop"] or "", 120),
            }
            for row in session_rows[:20]
        ]
        base_len = len(event_text(brief))
        packed_sessions = []
        for item in all_sessions:
            addition = len(event_text(item)) + 2
            if base_len + addition > max_chars and packed_sessions:
                break
            packed_sessions.append(item)
            base_len += addition
        brief["sessions"] = packed_sessions
        remaining = max(0, int(total_sessions) - len(packed_sessions))
        if remaining:
            brief["more_sessions"] = remaining
        return brief

    def _compile_where(self, conditions):
        if not conditions:
            return [], [], ()
        if len(conditions) > 10:
            raise ValueError("单次查询最多 10 个过滤条件")
        clauses = []
        params = []
        keywords = []
        for cond in conditions:
            field = cond["field"]
            op = cond["op"]
            value = cond["value"]
            if field not in TRACE_WHERE_FIELDS:
                raise ValueError(f"不支持的查询字段: {field}")
            col = TRACE_WHERE_FIELDS[field]
            if op.startswith("contains") and (field in NUMERIC_FIELDS or field == "occurred_at"):
                raise ValueError(f"字段 {field} 不支持文本匹配")
            if op == "eq":
                clauses.append(f"{col}=%s")
                params.append(value)
            elif op == "neq":
                clauses.append(f"{col}<>%s")
                params.append(value)
            elif op in ("gt", "gte", "lt", "lte"):
                if field not in NUMERIC_FIELDS and field != "occurred_at":
                    raise ValueError(f"字段 {field} 不支持大小比较")
                sql_op = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[op]
                clauses.append(f"{col}{sql_op}%s")
                params.append(value)
            elif op == "in":
                if not isinstance(value, list) or not value or len(value) > 50:
                    raise ValueError("in 条件需要 1-50 项非空列表")
                clauses.append(f"{col}=ANY(%s)")
                params.append(value)
            elif op == "contains":
                if not isinstance(value, str) or not value.strip():
                    raise ValueError("contains 条件需要非空字符串")
                clauses.append(f"strpos(lower({col}), lower(%s))>0")
                params.append(value.strip())
                keywords.append(value.strip())
            elif op in ("contains_all", "contains_any"):
                terms = (
                    [t.strip() for t in value if isinstance(t, str) and t.strip()]
                    if isinstance(value, list)
                    else str(value).split()
                )
                if not terms or len(terms) > 8:
                    raise ValueError(f"{op} 需要 1-8 个关键词")
                joiner = " AND " if op == "contains_all" else " OR "
                comparison = f"strpos(lower({col}), lower(%s))>0"
                clauses.append("(" + joiner.join([comparison] * len(terms)) + ")")
                params.extend(terms)
                keywords.extend(terms)
            else:
                raise ValueError(f"不支持的运算符: {op}")
        return clauses, params, tuple(dict.fromkeys(keywords))

    def _open_query(self, db, source, where, group_by, order_by, select):
        if source not in ("window_events", "history_events"):
            raise ValueError("source 须为 window_events 或 history_events")
        scope = "window" if source == "window_events" else "history"
        clauses, params = self.event_scope(scope)
        filters, values, keywords = self._compile_where(where)
        where_sql = " AND ".join(clauses + filters)
        if group_by is not None:
            if group_by not in TRACE_GROUP_FIELDS:
                raise ValueError(f"不支持的分组字段: {group_by}")
            # Each group is one result row. Only retain aggregate values.
            col = TRACE_GROUP_FIELDS[group_by]
            sql = f"""SELECT {col} AS group_value, count(*) AS event_count,
                             min(e.seq) AS first_seq, max(e.seq) AS last_seq,
                             min(e.occurred_at) AS first_at, max(e.occurred_at) AS last_at
                      FROM events e WHERE {where_sql}
                      GROUP BY {col} ORDER BY max(e.seq) DESC"""
        else:
            order_key = (order_by or "seq asc").strip().lower()
            if order_key not in TRACE_ORDER_FIELDS:
                raise ValueError(f"不支持的排序方式: {order_by}")
            sql = f"SELECT e.seq FROM events e WHERE {where_sql} ORDER BY {TRACE_ORDER_FIELDS[order_key]}"
        return self._cursors.create(
            db, sql, params + values, source=source, group_by=group_by, keywords=keywords, select=select
        )

    @staticmethod
    def _projection(select):
        # Text fields now request a single excerpt across the entire body.
        if not select:
            return ("seq", "session_id", "kind", "excerpt")
        fields = ["seq"]
        for field in select:
            if field in TRACE_TEXT_FIELDS:
                field = "excerpt"
            if field not in TRACE_META_FIELDS and field != "excerpt":
                raise ValueError(f"不支持的输出字段: {field}")
            if field not in fields:
                fields.append(field)
        return tuple(fields)

    def _page_events(self, db, ids, select, source):
        fields = [f"{TRACE_META_FIELDS[k]} AS {k}" for k in select if k != "excerpt"]
        if "excerpt" in select:
            fields.append("e.body::text AS _text")
        clauses, params = self.event_scope("window" if source == "window_events" else "history")
        rows = db.execute(
            f"""SELECT {", ".join(fields)}
                FROM unnest(%s::bigint[]) WITH ORDINALITY AS page(seq, pos)
                JOIN events e ON e.seq = page.seq
                WHERE {" AND ".join(clauses)} ORDER BY page.pos""",
            [ids, *params],
        ).fetchall()
        if len(rows) != len(ids):
            raise ValueError("部分事件已不可读取，请重新查询")
        return rows

    def query_traces(
        self,
        source=None,
        select=None,
        where=None,
        group_by=None,
        order_by=None,
        limit=20,
        cursor=None,
        offset=0,
        excerpt_chars=300,
        max_chars=8000,
    ):
        if type(offset) is not int or offset < 0:
            raise ValueError("offset 必须是非负整数")
        if cursor is not None and (source is not None or where or group_by is not None or order_by is not None):
            raise ValueError("续读游标时请省略查询条件、数据源、分组和排序，修改条件需新建查询")
        limit = max(1, min(50, int(limit)))
        max_chars = max(500, min(8000, int(max_chars)))
        excerpt_chars = max(80, min(1000, int(excerpt_chars)))
        projection = self._projection(select)
        with self._cursors.session() as db:
            self.require_access(db)
            if cursor is None:
                query = self._open_query(db, source or "window_events", where, group_by, order_by, projection)
                if query is None:
                    return {"cursor": None, "total": 0, "next_offset": None, "rows": []}
                # Materialization can take time. Verify access again before delivery.
                self.require_access(db)
            else:
                query = self._cursors.get(cursor)
                if select is None:
                    projection = query.select
            rows = query.fetch(db, offset, limit)
            if rows and query.group_by is None:
                rows = self._page_events(db, [row["seq"] for row in rows], projection, query.source)

        return self._pack_page(query, rows, offset, excerpt_chars, max_chars)

    @staticmethod
    def _pack_page(query, rows, offset, excerpt_chars, max_chars):
        result = {"cursor": query.name, "total": query.total, "next_offset": None, "rows": []}
        items = result["rows"]
        # event_text uses JSON's default ", " array separator. Account for the
        # envelope once and for the actual next_offset and escaping on each row.
        used = len(event_text(result)) - len("null")
        for row in rows:
            text = row.pop("_text", None)
            item = {k: v for k, v in row.items() if v is not None}
            next_offset = offset + len(items) + 1
            next_offset = next_offset if next_offset < query.total else None
            remaining = max_chars - used - len(event_text(next_offset))
            budget = excerpt_chars
            while True:
                if text is not None:
                    item.update(generate_excerpt(text, query.keywords, max_chars=budget, radius=50))
                size = len(event_text(item)) + (2 if items else 0)
                if size <= remaining:
                    break
                if items:
                    return result
                # Rebuild only an oversized first row, never slice a finished excerpt.
                if text is None or budget <= 16:
                    raise ValueError("单条记录超过返回预算，请减少 select 字段或关键词，或增大 max_chars")
                budget = max(16, budget // 2)
            items.append(item)
            used += size
            result["next_offset"] = next_offset
        return result

    def _event(self, seq, *, field=None):
        clauses, params = self.event_scope()
        with self._cursors.session() as db:
            self.require_access(db)
            row = db.execute(
                """SELECT e.seq,e.kind,e.session_id,e.occurred_at,
                          CASE WHEN %s::text IS NULL THEN e.body::text ELSE e.body->>%s::text END AS content
                   FROM events e WHERE """ + " AND ".join(clauses) + " AND e.seq=%s",
                [field, field, *params, seq],
            ).fetchone()
        if row is None:
            raise ValueError("事件不在授权快照中")
        if row["content"] is None:
            raise ValueError(f"事件 {seq} 不包含可读取字段 {field}")
        return row

    def trace(self, seq):
        row = self._event(seq)
        row["body"] = json.loads(row.pop("content"))
        return row

    def read_trace_event(self, seq, field=None, keywords=None, occurrences=None, offset=0, max_chars=3500):
        if keywords and offset:
            raise ValueError("关键词模式使用 occurrences 定位，原文模式使用 offset")
        if occurrences is not None and not keywords:
            raise ValueError("指定 occurrences 时必须提供 keywords")
        row = self._event(seq, field=field)
        text = row.pop("content")
        if field is not None:
            row["field"] = field
        if keywords:
            return row | generate_excerpt(
                text, keywords, max_chars=max(200, min(3500, max_chars)), radius=300, occurrences=occurrences,
            )
        return row | slice_text(text, offset=offset, max_chars=max_chars)

    def _knowledge_documents(self, shared):
        for path, text in self.documents.items():
            if valid_knowledge_path(path, allow_archive=True):
                yield path, text, self.archive_reasons.get(path, "")
        for slug, library_id in shared.items():
            for path, text in self._shared_documents(library_id).items():
                yield f"{slug}/{path}", text, ""

    def query_knowledge(self, keywords: list[str], offset: int = 0):
        with connect() as db:
            self.require_access(db)
            shared = self._shared_scope(db)
        return search_page(self._knowledge_documents(shared), keywords, offset)

    def read_knowledge(self, path: str, offset: int = 0):
        slug, relative = "", path
        if path.startswith("@"):
            slug, _, relative = path.partition("/")
            if not valid_shared_remote(slug) or is_archive_path(relative):
                raise ValueError("无效的通用知识库路径")
        if not valid_knowledge_path(relative, is_global=bool(slug), allow_archive=not slug):
            raise ValueError("无效的知识文档路径")
        with connect() as db:
            self.require_access(db)
            if slug:
                library_id = self._shared_scope(db).get(slug)
                if library_id is None:
                    raise AccessRevoked("没有此通用知识库的读取权限")
        if not slug:
            text = self.documents.get(relative)
        elif library_id in self._shared_cache:
            text = self._shared_cache[library_id].get(relative)
        else:
            # A direct read outside the brief should not require loading the whole library.
            head = self.shared_baselines[str(library_id)]
            text = file_at(library_id, head, relative) if head else None
        if text is None:
            raise ValueError("该快照中没有此知识文档")
        return read_page(path, text, offset)
