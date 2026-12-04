import os
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from psycopg.conninfo import make_conninfo

from server import core
from server.api import api


@pytest.fixture
def client(tmp_path, monkeypatch):
    namespace = "test_" + uuid4().hex
    dsn = os.environ["DATABASE_URL"]
    with core.connect() as c:
        c.execute("CREATE SCHEMA " + namespace)
    monkeypatch.setenv(
        "DATABASE_URL", make_conninfo(dsn, options="-c search_path=" + namespace)
    )
    monkeypatch.setattr(core, "DATA", tmp_path)
    monkeypatch.setenv("DEVCONTEXT_ADMIN_PASSWORD", "integration-password")
    try:
        with TestClient(api) as cl:
            yield cl
    finally:
        monkeypatch.setenv("DATABASE_URL", dsn)
        with core.connect() as c:
            c.execute("DROP SCHEMA " + namespace + " CASCADE")
