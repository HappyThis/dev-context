"""Run-local PostgreSQL cursors. Only server-generated names enter cursor commands."""

from contextlib import contextmanager
from dataclasses import dataclass
from secrets import token_hex
from threading import Lock

import psycopg

from .core import connect


@dataclass
class TraceCursor:
    name: str
    total: int
    source: str
    group_by: str | None
    keywords: tuple[str, ...]
    select: tuple[str, ...]
    position: int = 0

    def fetch(self, db, offset: int, limit: int):
        if offset >= self.total:
            return []
        # A clipped page, retry, or random jump can start before the last FETCH.
        # Normal sequential reads need no MOVE at all.
        if offset != self.position:
            delta = offset - self.position
            if abs(delta) < offset:
                db.execute(f"MOVE RELATIVE {delta} IN {self.name}")
            else:
                db.execute(f"MOVE ABSOLUTE {offset} IN {self.name}")
        count = min(limit, self.total - offset)
        rows = db.execute(f"FETCH FORWARD {count} FROM {self.name}").fetchall()
        self.position = offset + len(rows)
        return rows


class TraceCursors:
    """One lazy, read-only session per analysis run, shared by parallel tools."""

    def __init__(self):
        self._db = None
        self._lock = Lock()
        self._closed = False
        self._queries: dict[str, TraceCursor] = {}

    def _disconnect(self):
        self._queries.clear()
        if self._db is not None:
            self._db.close()
            self._db = None

    def close(self):
        with self._lock:
            self._closed = True
            self._disconnect()

    @contextmanager
    def session(self):
        # Protect the whole MOVE/FETCH sequence, not just each SQL statement.
        with self._lock:
            if self._closed:
                raise ValueError("本次分析已结束")
            try:
                if self._db is None:
                    self._db = connect()
                    self._db.autocommit = True
                    self._db.execute("SET default_transaction_read_only = on")
                    self._db.execute("SET statement_timeout = '3000ms'")
                yield self._db
            except (psycopg.errors.ConfigurationLimitExceeded, psycopg.errors.QueryCanceled) as error:
                self._disconnect()
                raise ValueError("轨迹查询超时或超过数据库资源限制，原游标已释放，请缩小范围后重新查询") from error
            except (psycopg.Error, PermissionError):
                # Lost connections, interrupted FETCHes and failed hold-store
                # creation cannot be resumed safely. Release all temporary files.
                self._disconnect()
                raise

    def get(self, token):
        if token not in self._queries:
            raise ValueError("游标无效或已失效，请在当前分析中重新查询")
        return self._queries[token]

    def create(self, db, sql, params, *, source, group_by, keywords, select):
        name = "q" + token_hex(8)
        with db.transaction():
            db.execute(f"DECLARE {name} SCROLL CURSOR WITH HOLD FOR {sql}", params, prepare=False)
        # COMMIT materializes the result. Count only the stored rows once,
        # without submitting another SELECT over the original events.
        total = db.execute(f"MOVE FORWARD ALL IN {name}").rowcount
        if not total:
            db.execute(f"CLOSE {name}")
            return None
        db.execute(f"MOVE ABSOLUTE 0 IN {name}")
        query = TraceCursor(name, total, source, group_by, keywords, select)
        self._queries[name] = query
        return query
