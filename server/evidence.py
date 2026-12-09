"""Task-scoped evidence reads: Layer 0 bootstrap, structured trace DSL, verbatim reader, and Git knowledge."""

import json
import re
from functools import cached_property
from pathlib import PurePosixPath

from .core import (
    KNOWLEDGE_CATEGORIES,
    active_knowledge_bytes,
    archive_docs,
    build_manifest,
    connect,
    extract_doc_meta,
    file_at,
    file_revision_details,
    files_at,
    project_knowledge_limit,
    revision_in_history,
    valid_path,
)


class AccessRevoked(Exception):
    pass


def event_text(value):
    return json.dumps(value, ensure_ascii=False, default=str)


def markdown_headings(text, limit=6):
    return [
        line.strip()[:80]
        for line in text.splitlines()
        if line.startswith(("# ", "## "))
    ][:limit]


def head_tail(text, limit=120):
    if not text or len(text) <= limit:
        return text or ""
    head = int(limit * 0.6)
    tail = max(10, limit - head - 3)
    return text[:head].rstrip() + " … " + text[-tail:].lstrip()


def extract_heading_section(text, heading):
    target = heading.strip().lstrip("#").strip().casefold()
    if not target:
        return None
    lines = text.splitlines(keepends=True)
    start_idx = None
    start_level = None
    for idx, line in enumerate(lines):
        match = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
        if not match:
            continue
        level = len(match.group(1))
        title = match.group(2).strip().casefold()
        if start_idx is None:
            if title == target or target in title:
                start_idx = idx
                start_level = level
        elif level <= start_level:
            return "".join(lines[start_idx:idx])
    if start_idx is not None:
        return "".join(lines[start_idx:])
    return None


def find_text_windows(text, query, offset=0, max_chars=3500, max_windows=5):
    start_from = max(0, min(len(text), offset))
    haystack = text.casefold()
    raw_query = query.strip().casefold()
    if not raw_query:
        return {"total_matches": 0, "matches": [], "next_offset": None}

    def locate(needle):
        positions = []
        pos = haystack.find(needle, start_from)
        while pos >= 0:
            positions.append((pos, len(needle)))
            pos = haystack.find(needle, pos + max(1, len(needle)))
            if len(positions) >= 200:
                break
        return positions

    hits = locate(raw_query)
    if not hits:
        terms = [t for t in raw_query.split() if t]
        if len(terms) > 1:
            combined = []
            for term in terms:
                combined.extend(locate(term))
            combined.sort(key=lambda item: item[0])
            hits = combined

    if not hits:
        return {"total_matches": 0, "matches": [], "next_offset": None}

    # Expand and merge overlapping windows.
    intervals = []
    for pos, length in hits:
        win_start = max(0, pos - 300)
        win_end = min(len(text), pos + length + 400)
        if intervals and win_start <= intervals[-1][1]:
            intervals[-1] = (intervals[-1][0], max(intervals[-1][1], win_end))
        else:
            intervals.append((win_start, win_end))

    packed = []
    used = 0
    for win_start, win_end in intervals:
        if len(packed) >= max_windows:
            break
        snippet = text[win_start:win_end]
        if used + len(snippet) > max_chars:
            remaining = max_chars - used
            if remaining < 120:
                break
            win_end = win_start + remaining
            snippet = text[win_start:win_end]
        packed.append(
            {"start_offset": win_start, "end_offset": win_end, "text": snippet}
        )
        used += len(snippet)

    next_offset = None
    if len(packed) < len(intervals) and packed:
        next_offset = packed[-1]["end_offset"]
    return {
        "total_matches": len(hits),
        "matches": packed,
        "next_offset": next_offset,
    }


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
            self.company = (
                db.execute(
                    "SELECT id,head,default_access FROM projects WHERE org=%s AND remote='@environment'",
                    (project["org"],),
                ).fetchone()
                if project
                else None
            )
            self.limit_bytes = project_knowledge_limit(db, project) if project else None
        if project is None:
            raise AccessRevoked("项目不存在")
        self.org = project["org"]
        self.remote = project["remote"]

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

    def knowledge_scope(self, db, library, historical=False, revision=None):
        self.require_access(db)
        if library == "target" or self.remote == "@environment":
            return self.project, self.baseline
        if not self.company:
            raise ValueError("组织共享知识库不存在")
        if self.run["actor"] is not None:
            grant = db.execute(
                """SELECT CASE WHEN a.org_role='org_admin' THEN 'approve' ELSE coalesce(r.role, %s) END AS role
                     FROM accounts a
                     LEFT JOIN reviewers r ON r.project=%s AND r.account=a.id
                    WHERE a.id=%s AND a.org=%s""",
                (self.company.get("default_access", "read"), self.company["id"], self.run["actor"], self.org),
            ).fetchone()
            role = grant["role"] if grant else "none"
            if role == "none" or (
                (historical or revision not in (None, self.company["head"]))
                and role == "read"
            ):
                raise AccessRevoked("没有此组织知识版本的读取权限")
        return self.company["id"], self.company["head"]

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

            company_outline = []
            if self.company and self.remote != "@environment":
                try:
                    cid, chead = self.knowledge_scope(db, "company")
                    cdocs = files_at(cid, chead)
                    company_outline = [
                        {
                            "path": item["path"],
                            "name": item["name"],
                            "description": item["description"],
                        }
                        for item in build_manifest(cdocs, is_global=True)[:20]
                    ]
                except (AccessRevoked, ValueError):
                    company_outline = []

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
                "company": company_outline,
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
            return [], [], {}
        if len(conditions) > 10:
            raise ValueError("单次查询最多 10 个过滤条件")
        clauses = []
        params = []
        highlight_terms = {}
        for cond in conditions:
            field = cond["field"]
            op = cond["op"]
            value = cond["value"]
            if field not in TRACE_WHERE_FIELDS:
                raise ValueError(f"不支持的查询字段: {field}")
            col = TRACE_WHERE_FIELDS[field]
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
                highlight_terms.setdefault(field, value.strip())
            elif op == "contains_all":
                terms = (
                    [t.strip() for t in value if isinstance(t, str) and t.strip()]
                    if isinstance(value, list)
                    else [t for t in str(value).split() if t]
                )
                if not terms or len(terms) > 8:
                    raise ValueError("contains_all 需要 1-8 个关键词")
                sub = []
                for term in terms:
                    sub.append(f"strpos(lower({col}), lower(%s))>0")
                    params.append(term)
                clauses.append("(" + " AND ".join(sub) + ")")
                highlight_terms.setdefault(field, terms[0])
            elif op == "contains_any":
                terms = (
                    [t.strip() for t in value if isinstance(t, str) and t.strip()]
                    if isinstance(value, list)
                    else [t for t in str(value).split() if t]
                )
                if not terms or len(terms) > 8:
                    raise ValueError("contains_any 需要 1-8 个关键词")
                sub = []
                for term in terms:
                    sub.append(f"strpos(lower({col}), lower(%s))>0")
                    params.append(term)
                clauses.append("(" + " OR ".join(sub) + ")")
                highlight_terms.setdefault(field, terms[0])
            else:
                raise ValueError(f"不支持的运算符: {op}")
        return clauses, params, highlight_terms

    def query_traces(
        self,
        source="window_events",
        select=None,
        where=None,
        group_by=None,
        order_by="seq asc",
        limit=20,
        after_seq=None,
        before_seq=None,
        max_chars=8000,
    ):
        if source not in ("window_events", "history_events"):
            raise ValueError("source 须为 window_events 或 history_events")
        if after_seq is not None and before_seq is not None:
            raise ValueError("after_seq 与 before_seq 不能同时使用")
        limit = max(1, min(50, int(limit)))
        max_chars = max(500, min(8000, int(max_chars)))

        scope = "window" if source == "window_events" else "history"
        scope_clauses, scope_params = self.event_scope(scope)
        user_clauses, user_params, highlight_terms = self._compile_where(where or [])

        # Parenthesize scope and DSL filters strictly so OR cannot escape tenant/project scope.
        all_clauses = ["(" + " AND ".join(scope_clauses) + ")"]
        all_params = list(scope_params)
        if user_clauses:
            all_clauses.append("(" + " AND ".join(user_clauses) + ")")
            all_params.extend(user_params)
        if after_seq is not None:
            all_clauses.append("e.seq>%s")
            all_params.append(after_seq)
        if before_seq is not None:
            all_clauses.append("e.seq<%s")
            all_params.append(before_seq)
        where_sql = " AND ".join(all_clauses)

        with connect() as db:
            db.execute("SET TRANSACTION READ ONLY")
            db.execute("SET LOCAL statement_timeout = '3000ms'")
            self.require_access(db)

            if group_by is not None:
                if group_by not in TRACE_GROUP_FIELDS:
                    raise ValueError(f"不支持的分组字段: {group_by}")
                gcol = TRACE_GROUP_FIELDS[group_by]
                rows = db.execute(
                    f"""SELECT {gcol} AS group_value,
                               count(*) AS event_count,
                               min(e.seq) AS first_seq,
                               max(e.seq) AS last_seq,
                               min(e.occurred_at) AS first_at,
                               max(e.occurred_at) AS last_at
                        FROM events e
                        WHERE {where_sql}
                        GROUP BY {gcol}
                        ORDER BY max(e.seq) DESC
                        LIMIT %s""",
                    (*all_params, limit + 1),
                ).fetchall()
                has_more = len(rows) > limit
                return {
                    "source": source,
                    "group_by": group_by,
                    "rows": rows[:limit],
                    "has_more": has_more,
                    "truncated": False,
                }

            order_key = (order_by or "seq asc").strip().lower()
            if order_key not in TRACE_ORDER_FIELDS:
                raise ValueError(f"不支持的排序方式: {order_by}")
            order_sql = TRACE_ORDER_FIELDS[order_key]
            if before_seq is not None and order_key == "seq asc":
                order_sql = "e.seq DESC"

            requested = select or ["seq", "session_id", "kind", "tool_name", "body_chars", "prompt", "last_assistant_message"]
            if len(requested) > 12:
                raise ValueError("单次最多选择 12 个字段")
            select_exprs = []
            select_params = []
            selected_text_fields = []
            seen = set()
            # Always include seq so the agent has a stable handle and pagination cursor.
            fields_to_build = ["seq", *[f for f in requested if f != "seq"]]
            for field in fields_to_build:
                if field in seen:
                    continue
                seen.add(field)
                if field in TRACE_META_FIELDS:
                    select_exprs.append(f"{TRACE_META_FIELDS[field]} AS {field}")
                elif field in TRACE_TEXT_FIELDS:
                    col = TRACE_TEXT_FIELDS[field]
                    term = highlight_terms.get(field) or highlight_terms.get("text")
                    if term:
                        select_exprs.append(
                            f"substr({col}, greatest(1, strpos(lower({col}), lower(%s)) - 90), 300) AS {field}"
                        )
                        select_params.append(term)
                    else:
                        select_exprs.append(f"left({col}, 300) AS {field}")
                    select_exprs.append(f"length({col}) AS _len_{field}")
                    selected_text_fields.append(field)
                else:
                    raise ValueError(f"不支持的输出字段: {field}")

            total_matched = db.execute(
                f"SELECT count(*) AS n FROM events e WHERE {where_sql}",
                all_params,
            ).fetchone()["n"]

            raw_rows = db.execute(
                f"SELECT {', '.join(select_exprs)} FROM events e WHERE {where_sql} ORDER BY {order_sql} LIMIT %s",
                (*select_params, *all_params, limit + 1),
            ).fetchall()

        has_more_sql = len(raw_rows) > limit
        candidates = raw_rows[:limit]
        if before_seq is not None and order_key == "seq asc":
            candidates.reverse()

        packed = []
        budget_used = 0
        budget_truncated = False
        for row in candidates:
            item = {}
            for k, v in row.items():
                if k.startswith("_len_"):
                    continue
                if k in selected_text_fields:
                    orig_len = int(row.get(f"_len_{k}") or 0)
                    text_val = v or ""
                    if orig_len > len(text_val):
                        text_val = f"{text_val} …[truncated, total {orig_len} chars]"
                    if text_val:
                        item[k] = text_val
                else:
                    if v is not None:
                        item[k] = v
            size = len(event_text(item)) + 2
            if budget_used + size > max_chars and packed:
                budget_truncated = True
                break
            packed.append(item)
            budget_used += size

        has_more = has_more_sql or budget_truncated
        next_cursor = None
        if has_more and packed:
            if before_seq is not None:
                next_cursor = {"before_seq": packed[0]["seq"]}
            elif order_key == "seq desc":
                next_cursor = {"before_seq": packed[-1]["seq"]}
            else:
                next_cursor = {"after_seq": packed[-1]["seq"]}

        return {
            "source": source,
            "rows": packed,
            "total_matched": int(total_matched),
            "has_more": has_more,
            "next_cursor": next_cursor,
            "truncated": budget_truncated,
        }

    def trace(self, seq):
        clauses, params = self.event_scope()
        with connect() as db:
            self.require_access(db)
            row = db.execute(
                "SELECT e.seq,e.kind,e.session_id,e.occurred_at,e.body FROM events e WHERE "
                + " AND ".join(clauses)
                + " AND e.seq=%s",
                (*params, seq),
            ).fetchone()
        if row is None:
            raise ValueError("事件不在授权快照中")
        return row

    def read_trace_event(self, seq, field=None, query=None, offset=0, max_chars=3500):
        row = self.trace(seq)
        body = row.pop("body")
        field_chars = {
            k: len(v if isinstance(v, str) else event_text(v))
            for k, v in body.items()
        }
        if field is not None:
            if field not in body:
                raise ValueError(f"事件 {seq} 不包含字段 {field}，可用字段: {sorted(body)}")
            raw = body[field]
            text = raw if isinstance(raw, str) else event_text(raw)
        else:
            text = event_text(body)

        base = {
            "seq": row["seq"],
            "kind": row["kind"],
            "session_id": row["session_id"],
            "occurred_at": row["occurred_at"],
            "field": field,
            "field_chars": field_chars,
            "total_chars": len(text),
        }
        if query:
            return base | {"query": query} | find_text_windows(text, query, offset=offset, max_chars=max_chars)
        return base | slice_text(text, offset=offset, max_chars=max_chars)

    def read_knowledge(
        self,
        path=None,
        library="target",
        view="active",
        revision=None,
        query=None,
        heading=None,
        offset=0,
        max_chars=3500,
    ):
        if view not in ("active", "history"):
            raise ValueError("view 须为 active 或 history")
        if library not in ("target", "company"):
            raise ValueError("library 须为 target 或 company")

        with connect() as db:
            project, baseline = self.knowledge_scope(
                db, library, historical=(view == "history"), revision=revision
            )

        if view == "history":
            if not path or not valid_path(path):
                raise ValueError("查询历史版本时须指定有效的文档路径")
            details = file_revision_details(project, baseline, path, limit=30)
            start = max(0, int(offset))
            chunk = details[start : start + 5]
            rows = []
            for entry in chunk:
                doc = file_at(project, entry["revision"], path)
                rows.append(
                    {
                        "revision": entry["revision"],
                        "timestamp": entry["timestamp"],
                        "subject": entry["subject"],
                        "exists": doc is not None,
                        "bytes": len(doc.encode("utf-8")) if doc is not None else 0,
                        "excerpt": head_tail(doc, 260) if doc is not None else "",
                    }
                )
            return {
                "path": path,
                "library": library,
                "view": "history",
                "total": len(details),
                "rows": rows,
                "next_offset": start + 5 if start + 5 < len(details) else None,
            }

        # Mode B: Search/list active knowledge documents when path is omitted.
        if not path:
            docs = self.documents if project == self.project else files_at(project, baseline)
            terms = [t for t in (query or "").casefold().split() if t]
            hits = []
            for doc_path, text in sorted(docs.items()):
                if PurePosixPath(doc_path).name == "index.md":
                    continue
                haystack = (doc_path + "\n" + text).casefold()
                if terms and not all(term in haystack for term in terms):
                    continue
                if terms:
                    pos = text.casefold().find(terms[0])
                    start = max(0, pos - 90) if pos >= 0 else 0
                    excerpt = text[start : start + 300]
                else:
                    excerpt = head_tail(text, 260)
                hits.append(
                    {
                        "path": doc_path,
                        "revision": baseline,
                        "bytes": len(text.encode("utf-8")),
                        "headings": markdown_headings(text),
                        "excerpt": excerpt,
                    }
                )
            start = max(0, int(offset))
            return {
                "library": library,
                "view": "active",
                "total": len(hits),
                "rows": hits[start : start + 5],
                "next_offset": start + 5 if start + 5 < len(hits) else None,
            }

        # Mode A: Read a specific knowledge document at baseline or historical revision.
        target_rev = revision or baseline
        if not valid_path(path) or not revision_in_history(project, target_rev, baseline):
            raise ValueError("指定文档或版本不在项目知识基线中")
        text = file_at(project, target_rev, path)
        if text is None:
            raise ValueError("指定版本没有此文档")

        result_base = {
            "path": path,
            "revision": target_rev,
            "library": library,
            "bytes": len(text.encode("utf-8")),
            "headings": markdown_headings(text, limit=12),
        }
        if heading:
            section = extract_heading_section(text, heading)
            if section is None:
                raise ValueError(f"文档中未找到标题: {heading}")
            return result_base | {"heading": heading} | slice_text(section, offset=offset, max_chars=max_chars)
        if query:
            return result_base | {"query": query} | find_text_windows(text, query, offset=offset, max_chars=max_chars)
        return result_base | slice_text(text, offset=offset, max_chars=max_chars)
