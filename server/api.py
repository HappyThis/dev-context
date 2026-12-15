import hashlib
import json
import os
import secrets
import shutil
from contextlib import asynccontextmanager
from typing import Literal
from uuid import UUID, uuid4

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, Field, StrictBool, ValidationError
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from . import releases
from .analysis_knowledge import shared_baselines
from .core import (
    ACTIVE_RUN_STATUSES,
    KNOWLEDGE_CATEGORIES,
    MAX_KNOWLEDGE_BYTES,
    MIN_KNOWLEDGE_BYTES,
    ROOT,
    active_docs,
    analysis_failure_message,
    active_knowledge_bytes,
    archive_docs,
    build_manifest,
    commit_diff_files,
    connect,
    coverage,
    extract_doc_meta,
    file_at,
    file_revision_details,
    files_at,
    format_session_manifest,
    from_archive_path,
    git_dir,
    is_archive_path,
    is_global_remote,
    migrate_published_knowledge,
    normalize_remote,
    pending_trace_stats,
    project_knowledge_limit,
    publish,
    revision_in_history,
    search_archive_docs,
    to_archive_path,
    token_hash,
    valid_knowledge_path,
    valid_path,
    valid_project_active_path,
    valid_project_archive_path,
    valid_shared_remote,
    validate_skill_markdown,
)

hasher = PasswordHasher()


@asynccontextmanager
async def lifespan(app):
    with connect() as c:
        c.execute("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':devcontext:migrate'))")
        c.execute((ROOT / "server/schema.sql").read_text())
        for migration in sorted((ROOT / "server/migrations").glob("*.sql")):
            applied = c.execute(
                "INSERT INTO schema_migrations VALUES(%s) ON CONFLICT DO NOTHING RETURNING version",
                (migration.name,),
            ).fetchone()
            if applied:
                c.execute(migration.read_text(encoding="utf-8"))
                if migration.name == "001-agent.sql":
                    migrate_published_knowledge(c)
        if os.getenv("DEVCONTEXT_ADMIN_PASSWORD"):
            c.execute(
                "INSERT INTO accounts(id,email,password) VALUES(%s,%s,%s) ON CONFLICT(email) DO NOTHING",
                (
                    uuid4(),
                    "admin@localhost",
                    hasher.hash(os.environ["DEVCONTEXT_ADMIN_PASSWORD"]),
                ),
            )
    yield


api = FastAPI(title="DevContext", lifespan=lifespan)


@api.middleware("http")
async def private_api_responses(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


Console = Literal["admin", "customer"]
LEGACY_SESSION_COOKIE = "dc_session"
SESSION_COOKIES = {"admin": "dc_admin_session", "customer": "dc_customer_session"}
WEB_SESSION_DAYS = 7
DEVICE_SESSION_DAYS = 30
DEVICE_RENEW_THRESHOLD_DAYS = 29


def require_console(account, console: Console | None):
    if console == "admin" and account["org"] is not None:
        raise HTTPException(403, "需要平台管理员")
    if console == "customer" and account["org"] is None:
        raise HTTPException(403, "需要客户账号")
    return account


def user(
    request: Request,
    console: Console | None = None,
    *,
    allow_legacy_cookie=False,
    renew_device=True,
):
    cookie = SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE)
    token = request.headers.get("authorization", "").removeprefix(
        "Bearer "
    ) or request.cookies.get(cookie)
    if not token and allow_legacy_cookie:
        token = request.cookies.get(LEGACY_SESSION_COOKIE)
    if not token:
        raise HTTPException(401, "请登录")
    hashed = token_hash(token)
    with connect() as c:
        row = c.execute(
            """SELECT a.id,a.org,a.email,a.org_role,s.kind,
                      (s.expires < now() + make_interval(days => %s)) AS should_renew
                 FROM accounts a JOIN sessions s ON s.account=a.id
                WHERE s.token=%s AND s.expires>now() AND a.enabled""",
            (DEVICE_RENEW_THRESHOLD_DAYS, hashed),
        ).fetchone()
        if row and renew_device and row["kind"] == "device" and row["should_renew"]:
            c.execute(
                """UPDATE sessions
                      SET expires = now() + make_interval(days => %s)
                    WHERE token=%s AND kind='device'""",
                (DEVICE_SESSION_DAYS, hashed),
            )
    if not row:
        raise HTTPException(401, "请登录")
    return require_console(
        {
            "id": row["id"],
            "org": row["org"],
            "email": row["email"],
            "org_role": row["org_role"] if row["org"] is not None else None,
        },
        console,
    )


def customer(request: Request):
    return user(request, "customer", allow_legacy_cookie=True)


def org_admin(request: Request):
    u = customer(request)
    if u.get("org_role") != "org_admin":
        raise HTTPException(403, "需要组织管理员权限")
    return u


def admin(request: Request):
    return user(request, "admin", allow_legacy_cookie=True)


class Login(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=512)
    client: Literal["web", "device"] = "web"


@api.post("/api/login")
def login(body: Login, request: Request, response: Response, console: Console | None = None):
    with connect() as c:
        u = c.execute(
            "SELECT * FROM accounts WHERE email=%s FOR UPDATE",
            (body.email.strip().lower(),),
        ).fetchone()
        try:
            ok = u and u["enabled"] and hasher.verify(u["password"], body.password)
        except VerifyMismatchError:
            ok = False
        if not ok:
            raise HTTPException(401, "账号、密码或状态有误")
        require_console(u, console)
        session_kind = "device" if (body.client == "device" and console is None) else "web"
        ttl_days = DEVICE_SESSION_DAYS if session_kind == "device" else WEB_SESSION_DAYS
        token = secrets.token_urlsafe(32)
        c.execute(
            "INSERT INTO sessions(token,account,expires,kind) VALUES(%s,%s,now()+make_interval(days => %s),%s)",
            (token_hash(token), u["id"], ttl_days, session_kind),
        )
        if session_kind == "web":
            response.set_cookie(
                SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE),
                token,
                httponly=True,
                samesite="strict",
                secure=os.getenv("DEVCONTEXT_HTTPS") == "1",
                max_age=WEB_SESSION_DAYS * 86400,
            )
            if console is not None and LEGACY_SESSION_COOKIE in request.cookies:
                response.delete_cookie(LEGACY_SESSION_COOKIE)
        return {
            "token": token,
            "email": u["email"],
            "org": u["org"],
            "org_role": u["org_role"] if u["org"] is not None else None,
        }


class DeviceApproval(BaseModel):
    user_code: str


class DevicePoll(BaseModel):
    device_code: str


@api.post("/api/devices/start", status_code=201)
def begin_device():
    private = secrets.token_urlsafe(32)
    public = secrets.token_hex(5).upper()
    with connect() as c:
        c.execute("DELETE FROM device_codes WHERE expires<now()")
        c.execute(
            "INSERT INTO device_codes VALUES(%s,%s,now()+interval '10 minutes',NULL)",
            (token_hash(private), public),
        )
    return {"device_code": private, "user_code": public, "expires_in": 600}


@api.post("/api/devices/authorize")
def authorize_device(body: DeviceApproval, u=Depends(customer)):
    with connect() as c:
        if not c.execute(
            "UPDATE device_codes SET account=%s WHERE user_code=%s AND expires>now() AND account IS NULL",
            (u["id"], body.user_code.strip().upper()),
        ).rowcount:
            raise HTTPException(409, "设备码已失效或已使用")
    return {"authorized": True}


@api.post("/api/devices/poll")
def poll_device(body: DevicePoll):
    with connect() as c:
        row = c.execute(
            "SELECT * FROM device_codes WHERE device_hash=%s AND expires>now() FOR UPDATE",
            (token_hash(body.device_code),),
        ).fetchone()
        if not row:
            raise HTTPException(410, "设备码已过期")
        if not row["account"]:
            return {"status": "pending"}
        account = c.execute(
            "SELECT * FROM accounts WHERE id=%s AND enabled FOR UPDATE",
            (row["account"],),
        ).fetchone()
        if not account:
            raise HTTPException(403, "账号已停用")
        token = secrets.token_urlsafe(32)
        c.execute(
            "INSERT INTO sessions(token,account,expires,kind) VALUES(%s,%s,now()+make_interval(days => %s),'device')",
            (token_hash(token), account["id"], DEVICE_SESSION_DAYS),
        )
        c.execute(
            "DELETE FROM device_codes WHERE device_hash=%s", (row["device_hash"],)
        )
    return {"token": token, "org": account["org"], "email": account["email"]}


@api.get("/api/me")
def me(request: Request, console: Console | None = None):
    return user(request, console, renew_device=False)


@api.get("/api/session")
def console_session(request: Request, console: Console):
    try:
        return user(request, console, renew_device=False)
    except HTTPException as error:
        if error.status_code == 401:
            return None
        raise


@api.get("/api/orgs")
def orgs(u=Depends(admin)):
    with connect() as c:
        return c.execute("SELECT * FROM orgs ORDER BY name").fetchall()


class Organization(BaseModel):
    name: str = Field(min_length=1, max_length=120)


@api.post("/api/orgs", status_code=201)
def add_org(body: Organization, u=Depends(admin)):
    if not body.name.strip():
        raise HTTPException(422, "组织名为空")
    try:
        with connect() as c:
            org = c.execute(
                "INSERT INTO orgs(id,name) VALUES(%s,%s) RETURNING *",
                (uuid4(), body.name.strip()),
            ).fetchone()
            c.execute(
                """INSERT INTO projects(id,org,remote,kind,display_name,default_access)
                   VALUES(%s,%s,'@environment','shared','开发环境','read')""",
                (uuid4(), org["id"]),
            )
            return org
    except UniqueViolation:
        raise HTTPException(409, "组织已存在")


@api.get("/api/orgs/{org}/accounts")
def accounts(org: UUID, u=Depends(admin)):
    with connect() as c:
        return c.execute(
            "SELECT id,email,enabled,org_role FROM accounts WHERE org=%s ORDER BY (org_role='org_admin') DESC, email",
            (org,),
        ).fetchall()


@api.get("/api/accounts/search")
def search_accounts(q: str = Query(min_length=1, max_length=254), u=Depends(admin)):
    term = q.strip().lower()
    if not term:
        return []
    with connect() as c:
        return c.execute(
            """SELECT a.id,a.email,a.enabled,a.org_role,o.id AS org_id,o.name AS org_name
               FROM accounts a JOIN orgs o ON a.org=o.id
               WHERE strpos(a.email,%s)>0
               ORDER BY (a.email=%s) DESC,a.email LIMIT 50""",
            (term, term),
        ).fetchall()


class Account(BaseModel):
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+$")
    password: str | None = Field(default=None, min_length=8, max_length=512)
    org_role: Literal["member", "org_admin"] = "member"


@api.post("/api/orgs/{org}/accounts", status_code=201)
def add_account(org: UUID, body: Account, u=Depends(admin)):
    password = body.password or secrets.token_urlsafe(16)
    try:
        with connect() as c:
            if not c.execute("SELECT id FROM orgs WHERE id=%s", (org,)).fetchone():
                raise HTTPException(404, "组织不存在")
            acc_id = uuid4()
            c.execute(
                "INSERT INTO accounts(id,org,email,password,enabled,org_role) VALUES(%s,%s,%s,%s,true,%s)",
                (acc_id, org, body.email.lower(), hasher.hash(password), body.org_role),
            )
        return {
            "id": acc_id,
            "email": body.email.lower(),
            "org_role": body.org_role,
            "initial_password": password,
        }
    except UniqueViolation:
        raise HTTPException(409, "邮箱已存在")


class OrgRoleChange(BaseModel):
    org_role: Literal["member", "org_admin"]


@api.put("/api/orgs/{org}/accounts/{account}/org-role")
def admin_set_org_role(org: UUID, account: UUID, body: OrgRoleChange, u=Depends(admin)):
    with connect() as c:
        row = c.execute(
            "UPDATE accounts SET org_role=%s WHERE id=%s AND org=%s RETURNING id,email,org_role",
            (body.org_role, account, org),
        ).fetchone()
        if not row:
            raise HTTPException(404, "账号不存在")
    return row


@api.put("/api/orgs/{org}/accounts/{account}")
def set_enabled(org: UUID, account: UUID, enabled: bool, u=Depends(admin)):
    with connect() as c:
        if not c.execute(
            "UPDATE accounts SET enabled=%s WHERE id=%s AND org=%s",
            (enabled, account, org),
        ).rowcount:
            raise HTTPException(404)
        if not enabled:
            c.execute("DELETE FROM sessions WHERE account=%s", (account,))
            c.execute(
                "UPDATE knowledge_write_grants SET revoked_at=now() WHERE account=%s AND revoked_at IS NULL",
                (account,),
            )
    return {"enabled": enabled}


def scoped(c, id, org, lock=False):
    row = c.execute(
        "SELECT * FROM projects WHERE id=%s AND org=%s"
        + (" FOR UPDATE" if lock else ""),
        (id, org),
    ).fetchone()
    if not row:
        raise HTTPException(404, "项目不存在")
    return row


class Event(BaseModel):
    session_id: str = Field(min_length=1, max_length=160)
    event_id: str = Field(min_length=1, max_length=256)
    kind: str = Field(min_length=1, max_length=80)
    remotes: list[str] = Field(min_length=1, max_length=64)
    occurred_at: AwareDatetime
    body: dict


def trace_json(value):
    """Render NULs in trace text before storing it in PostgreSQL JSONB."""
    if isinstance(value, str):
        return value.replace("\0", "␀")
    if isinstance(value, list):
        return [trace_json(item) for item in value]
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            field = key.replace("\0", "␀")
            if field != key:
                while field in value or field in result:
                    field += "␀"
            result[field] = trace_json(item)
        return result
    return value


@api.post("/api/traces")
def ingest(e: Event, u=Depends(customer)):
    try:
        roots = sorted(set(normalize_remote(x) for x in e.remotes))
    except ValueError as ex:
        raise HTTPException(422, str(ex))
    body = trace_json(e.body)
    with connect() as c:
        c.execute("SELECT id FROM orgs WHERE id=%s FOR UPDATE", (u["org"],))
        record = c.execute(
            """INSERT INTO events(org,session_id,event_id,kind,body,roots,occurred_at) VALUES(%s,%s,%s,%s,%s,%s,%s)
          ON CONFLICT(org,session_id,event_id) DO NOTHING RETURNING seq""",
            (u["org"], e.session_id, e.event_id, e.kind, Jsonb(body), Jsonb(roots), e.occurred_at),
        ).fetchone()
        if not record:
            return {"duplicate": True}
        for remote in roots:
            p = c.execute(
                """INSERT INTO projects(id,org,remote) VALUES(%s,%s,%s)
                ON CONFLICT(org,remote) DO UPDATE SET remote=excluded.remote RETURNING id""",
                (uuid4(), u["org"], remote),
            ).fetchone()
            c.execute(
                "INSERT INTO event_projects VALUES (%s,%s)", (record["seq"], p["id"])
            )
        return record


ACCESS_LEVEL = {"none": 0, "read": 1, "approve": 2}
ACCESS_MESSAGE = {
    "read": "你没有这个知识库的阅读权限，请联系组织管理员或平台管理员。",
    "approve": "你没有这个知识库的准入审批权限，请联系组织管理员或平台管理员。",
}


def access_role(c, project, actor):
    row = c.execute(
        """SELECT CASE
                    WHEN a.org_role = 'org_admin' AND a.enabled THEN 'approve'
                    ELSE coalesce(r.role, p.default_access)
                  END AS role
             FROM projects p
             JOIN accounts a ON a.id=%s AND a.org=p.org
             LEFT JOIN reviewers r ON r.project=p.id AND r.account=a.id
            WHERE p.id=%s""",
        (actor, project),
    ).fetchone()
    return row["role"] if row else "none"


def require_access(c, project, actor, minimum):
    if ACCESS_LEVEL[access_role(c, project, actor)] < ACCESS_LEVEL[minimum]:
        raise HTTPException(403, ACCESS_MESSAGE[minimum])


def active_write_grant(c, project, actor=None):
    params = [project]
    extra = ""
    if actor is not None:
        extra = " AND g.account=%s"
        params.append(actor)
    return c.execute(
        f"""SELECT g.id, g.project, g.account AS account_id, target.email AS account_email,
                   g.granted_by AS granted_by_id, granter.email AS granted_by_email,
                   g.note, g.created, g.expires_at
            FROM knowledge_write_grants g
            JOIN projects p ON p.id = g.project
            JOIN accounts target ON target.id = g.account
            JOIN accounts granter ON granter.id = g.granted_by
            LEFT JOIN reviewers r ON r.project = g.project AND r.account = g.account
            WHERE g.project=%s AND g.revoked_at IS NULL AND g.expires_at > now()
              AND target.enabled
              AND (target.org_role = 'org_admin' OR coalesce(r.role, p.default_access) <> 'none'){extra}
            ORDER BY g.created DESC LIMIT 1""",
        params,
    ).fetchone()


class AccessChanges(BaseModel):
    roles: dict[UUID, Literal["none", "read", "approve"]]


def _apply_access_changes(c, org: UUID, p: dict, roles: dict[UUID, Literal["none", "read", "approve"]]):
    default_role = p.get("default_access") or "read"
    for account, role in roles.items():
        member = c.execute(
            "SELECT id, org_role FROM accounts WHERE id=%s AND org=%s AND enabled FOR SHARE",
            (account, org),
        ).fetchone()
        if not member:
            raise HTTPException(422, "请为本组织已启用的成员设置权限")
        if member["org_role"] == "org_admin":
            raise HTTPException(
                422,
                "组织管理员默认拥有本组织全部知识库的完整权限，无需单独调整；如需降权请先变更其组织管理员身份",
            )
        if role == default_role:
            c.execute("DELETE FROM reviewers WHERE project=%s AND account=%s", (p["id"], account))
        else:
            c.execute(
                """INSERT INTO reviewers(project,account,role) VALUES(%s,%s,%s)
                   ON CONFLICT(project,account) DO UPDATE SET role=excluded.role""",
                (p["id"], account, role),
            )
        if role == "none":
            c.execute(
                "UPDATE knowledge_write_grants SET revoked_at=now() WHERE project=%s AND account=%s AND revoked_at IS NULL",
                (p["id"], account),
            )


@api.put("/api/orgs/{org}/projects/{id}/access")
def set_access(org: UUID, id: UUID, body: AccessChanges, u=Depends(admin)):
    with connect() as c:
        p = scoped(c, id, org, True)
        _apply_access_changes(c, org, p, body.roles)
    return {"saved": True}


class Reviewers(BaseModel):
    accounts: list[UUID]


@api.put("/api/orgs/{org}/projects/{id}/reviewers")
def reviewers(org: UUID, id: UUID, body: Reviewers, u=Depends(admin)):
    with connect() as c:
        scoped(c, id, org, True)
        for account in set(body.accounts):
            member = c.execute(
                """SELECT enabled, EXISTS(SELECT 1 FROM reviewers WHERE project=%s AND account=a.id) AS assigned
                   FROM accounts a WHERE a.id=%s AND a.org=%s FOR SHARE""",
                (id, account, org),
            ).fetchone()
            if not member:
                raise HTTPException(422, "账号不属于该组织")
            if not member["enabled"] and not member["assigned"]:
                raise HTTPException(422, "该账号已停用，请重新选择审批人")
        c.execute("DELETE FROM reviewers WHERE project=%s AND role='approve'", (id,))
        for account in set(body.accounts):
            c.execute(
                """INSERT INTO reviewers(project,account,role) VALUES(%s,%s,'approve')
                   ON CONFLICT(project,account) DO UPDATE SET role='approve'""",
                (id, account),
            )
    return {"accounts": body.accounts}


def active_approval_run(c, project_id):
    return c.execute(
        """SELECT id, status, created
             FROM runs
            WHERE project=%s AND kind='analysis' AND status = ANY(%s)
            ORDER BY created DESC, id DESC
            LIMIT 1""",
        (project_id, list(ACTIVE_RUN_STATUSES)),
    ).fetchone()


def load_pinned_paths(c, project_id) -> set[str]:
    rows = c.execute(
        "SELECT path FROM knowledge_pins WHERE project=%s", (project_id,)
    ).fetchall()
    return {row["path"] for row in rows}


def load_archive_meta(c, project_id) -> dict[str, dict]:
    rows = c.execute(
        "SELECT path, archived_at, reason FROM knowledge_archives WHERE project=%s",
        (project_id,),
    ).fetchall()
    return {row["path"]: row for row in rows}


@api.get("/api/orgs/{org}/libraries")
def org_libraries(org: UUID, u=Depends(admin)):
    with connect() as c:
        rows = c.execute(
            """SELECT p.id,p.org,p.remote,p.kind,p.display_name,p.default_access,p.byte_limit,p.head,
                      ARRAY(SELECT account FROM reviewers WHERE project=p.id AND role='approve') AS reviewers,
                      COALESCE((SELECT jsonb_object_agg(account,role) FROM reviewers WHERE project=p.id),'{}'::jsonb) AS roles
               FROM projects p WHERE p.org=%s
               ORDER BY (p.remote='@environment') DESC, (p.kind='shared') DESC, p.remote""",
            (org,),
        ).fetchall()
        limits = {row["id"]: project_knowledge_limit(c, row) for row in rows}
    for row in rows:
        is_global = is_global_remote(row["remote"]) or row["kind"] == "shared"
        docs = files_at(row["id"], row["head"])
        row["bytes"] = active_knowledge_bytes(docs, is_global=is_global)
        row["active_count"] = len(active_docs(docs, is_global=is_global))
        row["archive_count"] = 0 if is_global else len(archive_docs(docs))
        row["limit"] = limits[row["id"]]
        row.pop("head", None)
        row.pop("org", None)
    return rows


@api.get("/api/orgs/{org}/libraries/{id}/knowledge")
def admin_knowledge(org: UUID, id: UUID, u=Depends(admin)):
    with connect() as c:
        project = scoped(c, id, org)
        is_global = is_global_remote(project["remote"]) or project.get("kind") == "shared"
        pinned = set() if is_global else load_pinned_paths(c, id)
        arch_meta = {} if is_global else load_archive_meta(c, id)
        limit = project_knowledge_limit(c, project)
    files = files_at(id, project["head"])
    return {
        "remote": project["remote"],
        "kind": project["kind"],
        "display_name": project["display_name"],
        "default_access": project["default_access"],
        "byte_limit": project["byte_limit"],
        "is_global": is_global,
        "head": project["head"],
        "files": files,
        "active_docs": build_manifest(files, is_global=is_global, pinned=pinned),
        "archive_docs": [] if is_global else search_archive_docs(files, arch_meta, limit=50),
        "bytes": active_knowledge_bytes(files, is_global=is_global),
        "limit": limit,
        "categories": list(KNOWLEDGE_CATEGORIES),
    }


@api.get("/api/projects")
def projects(u=Depends(customer)):
    is_oa = u.get("org_role") == "org_admin"
    with connect() as c:
        rows = c.execute(
            """SELECT p.id,p.org,p.remote,p.kind,p.display_name,p.default_access,p.byte_limit,p.cursor,
                      CASE WHEN %s THEN 'approve' ELSE coalesce(assignment.role, p.default_access) END AS access,
                      CASE WHEN (%s OR assignment.role='approve') THEN p.current_run END AS current_run,
                      p.head,
                      (%s OR assignment.role IS NOT DISTINCT FROM 'approve') AS can_approve,
                      (SELECT id FROM runs
                        WHERE (%s OR assignment.role='approve') AND project=p.id AND kind='analysis'
                          AND status IN ('running','queued','applying')
                        ORDER BY created DESC LIMIT 1) AS active_run,
                      CASE WHEN r.status='ready' AND (%s OR assignment.role='approve')
                           THEN COALESCE(jsonb_array_length(r.suggestions), 0) ELSE 0 END AS pending
               FROM projects p
               LEFT JOIN runs r ON r.id=p.current_run
               LEFT JOIN reviewers assignment ON assignment.project=p.id AND assignment.account=%s
               WHERE p.org=%s AND (%s OR coalesce(assignment.role, p.default_access) <> 'none')
               ORDER BY pending DESC, (p.remote='@environment') DESC, (p.kind='shared') DESC, p.remote""",
            (is_oa, is_oa, is_oa, is_oa, is_oa, u["id"], u["org"], is_oa),
        ).fetchall()
        result = []
        for row in rows:
            is_global = is_global_remote(row["remote"]) or row["kind"] == "shared"
            stats = (
                pending_trace_stats(c, row)
                if (row["can_approve"] and not is_global)
                else {"events": 0, "sessions": 0}
            )
            grant = active_write_grant(c, row["id"], None if row["can_approve"] else u["id"])
            in_progress = active_approval_run(c, row["id"]) if not is_global else None
            files = files_at(row["id"], row["head"])
            active_count = len(active_docs(files, is_global=is_global))
            archive_count = 0 if is_global else len(archive_docs(files))
            result.append(
                {
                    "id": row["id"],
                    "remote": row["remote"],
                    "kind": row["kind"],
                    "display_name": row["display_name"],
                    "default_access": row["default_access"],
                    "byte_limit": row["byte_limit"],
                    "access": row["access"],
                    "current_run": row["current_run"],
                    "head": row["head"],
                    "can_approve": row["can_approve"],
                    "active_run": row["active_run"],
                    "in_progress_run": (
                        {"id": in_progress["id"], "status": in_progress["status"]}
                        if in_progress
                        else None
                    ),
                    "pending": 0 if is_global else row["pending"],
                    "pending_events": stats["events"],
                    "pending_sessions": stats["sessions"],
                    "active_count": active_count,
                    "archive_count": archive_count,
                    "knowledge_bytes": active_knowledge_bytes(files, is_global=is_global),
                    "knowledge_limit": project_knowledge_limit(c, row),
                    "active_grant": grant,
                }
            )
    return result


@api.get("/api/projects/{id}/knowledge")
def knowledge(id: UUID, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"])
        role = access_role(c, id, u["id"])
        if ACCESS_LEVEL[role] < ACCESS_LEVEL["read"]:
            raise HTTPException(403, ACCESS_MESSAGE["read"])
        can_approve = role == "approve"
        is_global = is_global_remote(p["remote"]) or p.get("kind") == "shared"
        stats = (
            pending_trace_stats(c, p)
            if (can_approve and not is_global)
            else {"events": 0, "sessions": 0}
        )
        grant = active_write_grant(c, id, None if can_approve else u["id"])
        in_progress = active_approval_run(c, id) if not is_global else None
        pinned = set() if is_global else load_pinned_paths(c, id)
        arch_meta = {} if is_global else load_archive_meta(c, id)
        limit = project_knowledge_limit(c, p)
    files = files_at(id, p["head"])
    return {
        "head": p["head"],
        "kind": p["kind"],
        "display_name": p["display_name"],
        "default_access": p["default_access"],
        "byte_limit": p["byte_limit"],
        "is_global": is_global,
        "files": files,
        "active_docs": build_manifest(files, is_global=is_global, pinned=pinned),
        "archive_docs": [] if is_global else search_archive_docs(files, arch_meta, limit=50),
        "pinned_paths": sorted(pinned),
        "bytes": active_knowledge_bytes(files, is_global=is_global),
        "limit": limit,
        "categories": list(KNOWLEDGE_CATEGORIES),
        "pending_events": stats["events"],
        "pending_sessions": stats["sessions"],
        "active_grant": grant,
        "in_progress_run": (
            {"id": in_progress["id"], "status": in_progress["status"]}
            if in_progress
            else None
        ),
    }


class PinRequest(BaseModel):
    path: str = Field(min_length=1, max_length=350)
    pinned: StrictBool


@api.put("/api/projects/{id}/pins")
def toggle_pin(id: UUID, body: PinRequest, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if is_global_remote(p["remote"]):
            raise HTTPException(400, "全局知识库不支持锁定常驻")
        if not valid_project_active_path(body.path):
            raise HTTPException(422, "仅支持对项目常用区文档设置锁定常驻")
        docs = files_at(id, p["head"])
        if body.path not in docs:
            raise HTTPException(404, "文档不存在")
        if body.pinned:
            c.execute(
                """INSERT INTO knowledge_pins(project, path, pinned_by)
                   VALUES(%s, %s, %s)
                   ON CONFLICT(project, path) DO UPDATE
                     SET pinned_by=excluded.pinned_by, pinned_at=now()""",
                (id, body.path, u["id"]),
            )
        else:
            c.execute(
                "DELETE FROM knowledge_pins WHERE project=%s AND path=%s",
                (id, body.path),
            )
        pinned_paths = sorted(load_pinned_paths(c, id))
    return {"path": body.path, "pinned": body.pinned, "pinned_paths": pinned_paths}


class ArchiveActionRequest(BaseModel):
    path: str = Field(min_length=1, max_length=350)
    reason: str = Field(default="人工归档", max_length=300)


@api.post("/api/projects/{id}/archive")
def manual_archive(id: UUID, body: ArchiveActionRequest, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if is_global_remote(p["remote"]):
            raise HTTPException(400, "全局知识库无归档区")
        if active_write_grant(c, id):
            raise HTTPException(409, "知识库当前处于临时写入授权锁定中，释放后方可手动归档")
        if active_approval_run(c, id):
            raise HTTPException(409, "当前存在进行中的审批流程，完成后方可手动归档")
        if not valid_project_active_path(body.path):
            raise HTTPException(422, "无效的常用区文档路径")
        docs = files_at(id, p["head"])
        if body.path not in docs:
            raise HTTPException(404, "文档不存在")
        arch_path = to_archive_path(body.path)
        if arch_path in docs:
            raise HTTPException(409, "归档区已有同名文档，请先整理后再归档")
        reason = (body.reason or "").strip() or "人工归档"
        changes = {body.path: None, arch_path: docs[body.path]}
        head = publish(id, p["head"], changes, f"Archive {body.path} by {u['email']}: {reason}")
        c.execute("DELETE FROM knowledge_pins WHERE project=%s AND path=%s", (id, body.path))
        c.execute(
            """INSERT INTO knowledge_archives(project, path, archived_by, reason)
               VALUES(%s, %s, %s, %s)
               ON CONFLICT(project, path) DO UPDATE
                 SET archived_at=now(), archived_by=excluded.archived_by, reason=excluded.reason""",
            (id, arch_path, u["id"], reason),
        )
        c.execute(
            "UPDATE projects SET head=%s,generation=generation+1 WHERE id=%s",
            (head, id),
        )
    return {"head": head, "path": body.path, "archive_path": arch_path}


class RestoreActionRequest(BaseModel):
    path: str = Field(min_length=1, max_length=350)


@api.post("/api/projects/{id}/restore")
def manual_restore(id: UUID, body: RestoreActionRequest, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if is_global_remote(p["remote"]):
            raise HTTPException(400, "全局知识库无归档区")
        if active_write_grant(c, id):
            raise HTTPException(409, "知识库当前处于临时写入授权锁定中，释放后方可恢复归档")
        if active_approval_run(c, id):
            raise HTTPException(409, "当前存在进行中的审批流程，完成后方可恢复归档")
        arch_path = body.path if is_archive_path(body.path) else to_archive_path(body.path)
        if not valid_project_archive_path(arch_path):
            raise HTTPException(422, "无效的归档文档路径")
        active_path = from_archive_path(arch_path)
        docs = files_at(id, p["head"])
        if arch_path not in docs:
            raise HTTPException(404, "归档文档不存在")
        if active_path in docs:
            raise HTTPException(409, "常用区已有同名文档，请先整理后再恢复")
        merged = dict(docs)
        merged.pop(arch_path, None)
        merged[active_path] = docs[arch_path]
        limit = project_knowledge_limit(c, p)
        if limit is not None and active_knowledge_bytes(merged, is_global=False) > limit:
            raise HTTPException(
                409,
                "常用区已达精炼上限，请先将其他低频文档归档或使用临时授权整理后再恢复",
            )
        changes = {arch_path: None, active_path: docs[arch_path]}
        head = publish(id, p["head"], changes, f"Restore {active_path} by {u['email']}")
        c.execute("DELETE FROM knowledge_archives WHERE project=%s AND path=%s", (id, arch_path))
        c.execute(
            "UPDATE projects SET head=%s,generation=generation+1 WHERE id=%s",
            (head, id),
        )
    return {"head": head, "path": active_path, "archive_path": arch_path}


@api.get("/api/projects/{id}/archive/search")
def project_archive_search(
    id: UUID,
    q: str = "",
    category: str | None = None,
    limit: int = Query(default=20, ge=1, le=50),
    u=Depends(customer),
):
    with connect() as c:
        p = scoped(c, id, u["org"])
        require_access(c, id, u["id"], "read")
        if is_global_remote(p["remote"]):
            raise HTTPException(400, "全局知识库无归档区")
        arch_meta = load_archive_meta(c, id)
    if category and category not in KNOWLEDGE_CATEGORIES:
        raise HTTPException(422, f"无效的分类：{category}")
    docs = files_at(id, p["head"])
    return {
        "repository": p["remote"],
        "results": search_archive_docs(docs, arch_meta, query=q, category=category, limit=limit),
    }


@api.get("/api/projects/{id}/knowledge/history")
def knowledge_history(
    id: UUID,
    path: str = Query(min_length=1, max_length=350),
    revision: str | None = None,
    u=Depends(customer),
):
    if not valid_path(path):
        raise HTTPException(422, "无效的文档路径")
    with connect() as c:
        p = scoped(c, id, u["org"])
        require_access(c, id, u["id"], "read")
    if revision:
        if not revision_in_history(id, revision, p["head"]):
            raise HTTPException(404, "历史版本不存在")
        text = file_at(id, revision, path)
        if text is None:
            raise HTTPException(404, "该版本不含此文档")
        return {"path": path, "revision": revision, "text": text}
    return {
        "path": path,
        "revisions": file_revision_details(id, p["head"], path, limit=20),
    }


def _resolve_repo_param(repository: str | None, project: str | None) -> str:
    raw = (repository or project or "").strip()
    if not raw:
        raise HTTPException(422, "缺少知识库标识（project 或 repository）")
    if is_global_remote(raw):
        if not valid_shared_remote(raw):
            raise HTTPException(422, "无效的通用知识库标识，须为 @ 后接小写字母、数字、下划线或连字符")
        return raw
    try:
        return normalize_remote(raw)
    except ValueError as e:
        raise HTTPException(422, str(e))


@api.get("/api/knowledge/manifest")
def gateway_knowledge_manifest(
    repository: str | None = None,
    project: str | None = None,
    u=Depends(customer),
):
    """Uniform SessionStart manifest for any single library (active docs only)."""
    remote = _resolve_repo_param(repository, project)
    with connect() as c:
        p = c.execute(
            "SELECT * FROM projects WHERE org=%s AND remote=%s", (u["org"], remote)
        ).fetchone()
        if not p:
            return {"repository": remote, "display_name": "", "kind": "shared" if is_global_remote(remote) else "project", "head": "", "items": [], "formatted": ""}
        require_access(c, p["id"], u["id"], "read")
    is_global = is_global_remote(p["remote"]) or p.get("kind") == "shared"
    docs = files_at(p["id"], p["head"])
    items = [
        {"path": item["path"], "name": item["name"], "description": item["description"]}
        for item in build_manifest(docs, is_global=is_global)
    ]
    return {
        "repository": p["remote"],
        "display_name": p["display_name"],
        "kind": p["kind"],
        "head": p["head"],
        "items": items,
        "formatted": format_session_manifest(items),
    }


@api.get("/api/knowledge/manifests")
def gateway_knowledge_manifests(
    repository: list[str] = Query(default=[]),
    u=Depends(customer),
):
    """Batch SessionStart manifest: all accessible non-repo libraries plus matching Git repo libraries."""
    normalized_repos: list[str] = []
    for raw in repository:
        raw = (raw or "").strip()
        if not raw or is_global_remote(raw):
            continue
        try:
            norm = normalize_remote(raw)
        except ValueError:
            continue
        if norm not in normalized_repos:
            normalized_repos.append(norm)

    is_oa = u.get("org_role") == "org_admin"
    with connect() as c:
        rows = c.execute(
            """SELECT p.id, p.remote, p.kind, p.display_name, p.head
                 FROM projects p
                 LEFT JOIN reviewers r ON r.project=p.id AND r.account=%s
                WHERE p.org=%s
                  AND (%s OR coalesce(r.role, p.default_access) <> 'none')
                  AND (p.kind='shared' OR p.remote = ANY(%s))
                ORDER BY (p.remote='@environment') DESC, (p.kind='shared') DESC, p.remote""",
            (u["id"], u["org"], is_oa, normalized_repos),
        ).fetchall()

    libraries = []
    for p in rows:
        is_global = is_global_remote(p["remote"]) or p.get("kind") == "shared"
        docs = files_at(p["id"], p["head"])
        items = [
            {"path": item["path"], "name": item["name"], "description": item["description"]}
            for item in build_manifest(docs, is_global=is_global)
        ]
        libraries.append(
            {
                "repository": p["remote"],
                "display_name": p["display_name"] or p["remote"],
                "kind": p["kind"],
                "head": p["head"],
                "items": items,
                "formatted": format_session_manifest(items),
            }
        )
    return {"libraries": libraries}


@api.get("/api/knowledge/context")
def session_context(repository: list[str] = Query(default=[]), u=Depends(customer)):
    parts = []
    for lib in gateway_knowledge_manifests(repository, u)["libraries"]:
        if not lib["formatted"].strip():
            continue
        repo, name = lib["repository"], lib["display_name"].strip()
        heading = f"{name} ({repo})" if name and name != repo else repo
        parts.append(f"### {heading}\n{lib['formatted']}")
    if not parts:
        return {}
    header = ("DevContext 常用知识清单（按需调用 `read_knowledge` 读取全文，参数 `project` 填括号内或标题中的知识库标识；"
              "若需项目历史/低频背景请调用 `search_archive` 检索归档区）：")
    return {"hookSpecificOutput": {"hookEventName": "SessionStart",
                                   "additionalContext": "\n\n".join([header, *parts])}}


@api.get("/api/knowledge/files")
def gateway_knowledge_files(
    repository: str | None = None,
    project: str | None = None,
    path: str | None = None,
    u=Depends(customer),
):
    """Pure read endpoint for MCP read_knowledge (NO write_grant field)."""
    remote = _resolve_repo_param(repository, project)
    with connect() as c:
        p = c.execute(
            "SELECT * FROM projects WHERE org=%s AND remote=%s", (u["org"], remote)
        ).fetchone()
        if not p:
            raise HTTPException(404, "知识库不存在")
        require_access(c, p["id"], u["id"], "read")
    is_global = is_global_remote(p["remote"])
    files = files_at(p["id"], p["head"])
    if path is not None:
        if not valid_path(path):
            raise HTTPException(422, "无效的文档路径")
        if is_global and is_archive_path(path):
            raise HTTPException(400, "全局知识库无归档区")
        if path not in files:
            raise HTTPException(404, "文档不存在")
        meta = extract_doc_meta(path, files[path])
        return {
            "project": p["remote"],
            "head": p["head"],
            "path": path,
            "name": meta["name"],
            "description": meta["description"],
            "archived": is_archive_path(path),
            "markdown": files[path],
        }
    items = [
        {
            "path": item["path"],
            "name": item["name"],
            "description": item["description"],
            "category": item["category"],
        }
        for item in build_manifest(files, is_global=is_global)
    ]
    return {
        "project": p["remote"],
        "head": p["head"],
        "items": items,
    }


@api.get("/api/knowledge/archive/search")
def gateway_archive_search(
    repository: str | None = None,
    project: str | None = None,
    q: str = "",
    query: str = "",
    category: str | None = None,
    limit: int = Query(default=10, ge=1, le=50),
    u=Depends(customer),
):
    """MCP search_archive endpoint: structured search over project archive/ cold zone only."""
    remote = _resolve_repo_param(repository, project)
    if is_global_remote(remote):
        raise HTTPException(400, "全局知识库无归档区")
    if category and category not in KNOWLEDGE_CATEGORIES:
        raise HTTPException(422, f"无效的分类：{category}，仅支持 {' / '.join(KNOWLEDGE_CATEGORIES)}")
    with connect() as c:
        p = c.execute(
            "SELECT * FROM projects WHERE org=%s AND remote=%s", (u["org"], remote)
        ).fetchone()
        if not p:
            raise HTTPException(404, "项目知识库不存在")
        require_access(c, p["id"], u["id"], "read")
        arch_meta = load_archive_meta(c, p["id"])
    docs = files_at(p["id"], p["head"])
    effective_query = (query or q or "").strip()
    return {
        "project": p["remote"],
        "results": search_archive_docs(
            docs, arch_meta, query=effective_query, category=category, limit=limit
        ),
    }


class TemporaryWriteGrantRequest(BaseModel):
    account_id: UUID | None = None
    duration_minutes: int = Field(default=30, ge=5, le=240)
    note: str = Field(default="", max_length=200)


@api.get("/api/projects/{id}/write-grant")
def get_write_grant(id: UUID, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"])
        require_access(c, id, u["id"], "approve")
        grant = active_write_grant(c, id)
        in_progress = active_approval_run(c, id) if not is_global_remote(p["remote"]) else None
        members = c.execute(
            """SELECT a.id, a.email,
                      CASE WHEN a.org_role = 'org_admin' THEN 'approve' ELSE coalesce(r.role, %s) END AS access
               FROM accounts a
               LEFT JOIN reviewers r ON r.project=%s AND r.account=a.id
               WHERE a.org=%s AND a.enabled
                 AND (a.org_role = 'org_admin' OR coalesce(r.role, %s) <> 'none')
               ORDER BY (a.id=%s) DESC, a.email""",
            (p["default_access"], id, p["org"], p["default_access"], u["id"]),
        ).fetchall()
    return {
        "active_grant": grant,
        "in_progress_run": (
            {"id": in_progress["id"], "status": in_progress["status"]} if in_progress else None
        ),
        "members": members,
    }


@api.post("/api/projects/{id}/write-grant", status_code=201)
def create_write_grant(id: UUID, body: TemporaryWriteGrantRequest, u=Depends(customer)):
    target_account = body.account_id or u["id"]
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if not is_global_remote(p["remote"]) and active_approval_run(c, id):
            raise HTTPException(
                409,
                "当前存在进行中的审批流程，完成后方可申请临时写入授权",
            )
        if active_write_grant(c, id):
            raise HTTPException(
                409,
                "当前已有生效中的临时写入授权，请先撤销后再重新申请",
            )
        member = c.execute(
            """SELECT a.id, a.email, a.enabled,
                      CASE WHEN a.org_role = 'org_admin' THEN 'approve' ELSE coalesce(r.role, %s) END AS access
               FROM accounts a
               LEFT JOIN reviewers r ON r.project=%s AND r.account=a.id
               WHERE a.id=%s AND a.org=%s FOR SHARE OF a""",
            (p["default_access"], id, target_account, p["org"]),
        ).fetchone()
        if not member or not member["enabled"] or member["access"] == "none":
            raise HTTPException(422, "只能向本组织已启用且有访问权限的成员授予临时整理权限")
        grant_id = uuid4()
        c.execute(
            """INSERT INTO knowledge_write_grants(id, project, account, granted_by, note, expires_at)
               VALUES(%s, %s, %s, %s, %s, now() + (%s * interval '1 minute'))""",
            (grant_id, id, target_account, u["id"], body.note.strip(), body.duration_minutes),
        )
        grant = active_write_grant(c, id)
    return {"active_grant": grant}


@api.delete("/api/projects/{id}/write-grant")
def revoke_write_grant(id: UUID, u=Depends(customer)):
    with connect() as c:
        scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        c.execute(
            "UPDATE knowledge_write_grants SET revoked_at=now() WHERE project=%s AND revoked_at IS NULL",
            (id,),
        )
    return {"revoked": True}


class KnowledgeWrite(BaseModel):
    project: str | None = Field(default=None, min_length=1, max_length=350)
    repository: str | None = Field(default=None, min_length=1, max_length=350)
    action: Literal["write", "delete", "archive", "restore"]
    path: str = Field(min_length=1, max_length=350)
    markdown: str | None = Field(default=None, max_length=262144)
    reason: str = Field(default="", max_length=300)
    baseline: str | None = None


MCP_TOOLS = json.loads((ROOT / "server/mcp_tools.json").read_text(encoding="utf-8"))
MCP_REVISION = hashlib.sha256(json.dumps(MCP_TOOLS, sort_keys=True).encode()).hexdigest()


@api.get("/api/mcp/tools")
def list_tools():
    # Tool descriptions are public so Codex can discover tools before device login.
    return {"tools": MCP_TOOLS, "revision": MCP_REVISION}


class ReadArgs(BaseModel):
    project: str
    path: str | None = None


class SearchArgs(BaseModel):
    project: str
    query: str
    category: str | None = None
    limit: int = Field(default=10, ge=1, le=50)


class ToolCall(BaseModel):
    name: str
    arguments: dict = Field(default_factory=dict)


@api.post("/api/mcp/call")
def call_tool(body: ToolCall, u=Depends(customer)):
    try:
        if body.name == "write_knowledge":
            return write_knowledge(KnowledgeWrite.model_validate(body.arguments), u)
        if body.name == "read_knowledge":
            return gateway_knowledge_files(**ReadArgs.model_validate(body.arguments).model_dump(), u=u)
        if body.name == "search_archive":
            return gateway_archive_search(**SearchArgs.model_validate(body.arguments).model_dump(), u=u)
    except ValidationError as exc:
        raise HTTPException(422, exc.errors(include_input=False, include_url=False)) from exc
    raise HTTPException(404, "Unknown tool")


@api.get("/api/releases")
def release_catalog():
    return {**releases.catalog(), "mcp_revision": MCP_REVISION}


class VersionReport(BaseModel):
    client: str = Field(pattern=rf"^{releases.VERSION}$")
    plugin: str | None = Field(default=None, pattern=rf"^{releases.VERSION}$")
    plugin_known: StrictBool = True
    platform: Literal["windows-x86_64", "darwin-aarch64", "darwin-x86_64", "linux-x86_64"]


@api.post("/api/versions")
def report_versions(body: VersionReport, u=Depends(customer)):
    with connect() as c:
        c.execute("""INSERT INTO account_versions(account,client,plugin,plugin_known,platform)
                     VALUES(%s,%s,%s,%s,%s) ON CONFLICT(account) DO UPDATE
                     SET client=excluded.client,plugin=excluded.plugin,plugin_known=excluded.plugin_known,
                         platform=excluded.platform,reported_at=now()""",
                  (u["id"], body.client, body.plugin, body.plugin_known, body.platform))
    return {"ok": True}


def version_overview(org):
    with connect() as c:
        rows = c.execute("""SELECT a.email,v.client,v.plugin,v.plugin_known,v.platform,v.reported_at
                            FROM accounts a LEFT JOIN account_versions v ON v.account=a.id
                            WHERE a.org=%s AND a.enabled ORDER BY a.email""", (org,)).fetchall()
    return {"accounts": rows, "latest": releases.catalog()}


@api.get("/api/orgs/{org}/versions")
def admin_versions(org: UUID, u=Depends(admin)):
    return version_overview(org)


@api.get("/api/org/versions")
def org_versions(u=Depends(org_admin)):
    return version_overview(u["org"])


@api.post("/api/knowledge/write")
def write_knowledge(body: KnowledgeWrite, u=Depends(customer)):
    remote = _resolve_repo_param(body.repository, body.project)
    is_global = is_global_remote(remote)

    if is_global and body.action in ("archive", "restore"):
        raise HTTPException(400, "全局知识库不支持归档或恢复操作")

    if body.action == "write":
        if not valid_knowledge_path(body.path, is_global=is_global, allow_archive=False):
            if is_global:
                raise HTTPException(
                    422,
                    "全局知识库路径每段目录名与文件名均须为小写英文 slug 且以 .md 结尾，禁止中文与特殊字符",
                )
            raise HTTPException(
                422,
                f"项目知识库路径必须位于 4 大固定分类下的一级英文 Markdown 文件（{' / '.join(KNOWLEDGE_CATEGORIES)}），例如 runtime/deploy-ops.md",
            )
        if not body.markdown or not body.markdown.strip():
            raise HTTPException(422, "写入知识需要非空 Markdown 正文")
        try:
            validate_skill_markdown(body.markdown)
        except ValueError as err:
            raise HTTPException(422, str(err))
    elif body.action == "delete":
        if not valid_knowledge_path(body.path, is_global=is_global, allow_archive=not is_global):
            raise HTTPException(422, "无效的知识文档路径")
    elif body.action == "archive":
        if not valid_project_active_path(body.path):
            raise HTTPException(422, "归档路径必须为项目常用区有效路径，例如 runtime/old-ops.md")
    elif body.action == "restore":
        arch_candidate = body.path if is_archive_path(body.path) else to_archive_path(body.path)
        if not valid_project_archive_path(arch_candidate):
            raise HTTPException(422, "恢复路径必须为有效的归档路径，例如 archive/runtime/old-ops.md")

    with connect() as c:
        p = c.execute(
            "SELECT * FROM projects WHERE org=%s AND remote=%s FOR UPDATE",
            (u["org"], remote),
        ).fetchone()
        if not p:
            raise HTTPException(404, "知识库不存在")
        require_access(c, p["id"], u["id"], "read")
        grant = active_write_grant(c, p["id"], u["id"])
        if not grant:
            raise HTTPException(
                403,
                f"当前没有有效的临时写入授权。请前往工作台该知识库页面（/user/#project/{p['id']}/knowledge），"
                f"由审批人开启「临时授权整理」后再重试写入。",
            )
        if body.baseline is not None and body.baseline != p["head"]:
            raise HTTPException(409, "知识版本已更新，请重新读取最新版本后再修改")

        docs = files_at(p["id"], p["head"])
        pinned = set() if is_global else load_pinned_paths(c, p["id"])
        changes: dict[str, str | None] = {}
        archive_insert: tuple[str, str] | None = None
        archive_delete: str | None = None
        unpin_path: str | None = None

        if body.action == "write":
            changes[body.path] = body.markdown
        elif body.action == "delete":
            if body.path not in docs:
                raise HTTPException(404, "要删除的知识文档不存在")
            changes[body.path] = None
            if is_archive_path(body.path):
                archive_delete = body.path
            else:
                unpin_path = body.path
        elif body.action == "archive":
            if body.path not in docs:
                raise HTTPException(404, "要归档的常用区文档不存在")
            arch_path = to_archive_path(body.path)
            reason = (body.reason or "").strip() or f"通过临时授权归档（{u['email']}）"
            changes[body.path] = None
            if arch_path in docs:
                raise HTTPException(409, "归档区已有同名文档，请先整理后再归档")
            changes[arch_path] = docs[body.path]
            archive_insert = (arch_path, reason)
            unpin_path = body.path
        elif body.action == "restore":
            arch_path = body.path if is_archive_path(body.path) else to_archive_path(body.path)
            active_path = from_archive_path(arch_path)
            if arch_path not in docs:
                raise HTTPException(404, "要恢复的归档文档不存在")
            changes[arch_path] = None
            if active_path in docs:
                raise HTTPException(409, "常用区已有同名文档，请先整理后再恢复")
            changes[active_path] = docs[arch_path]
            archive_delete = arch_path

        merged = dict(docs)
        for k, v in changes.items():
            if v is None:
                merged.pop(k, None)
            else:
                merged[k] = v

        limit = project_knowledge_limit(c, p)
        used = active_knowledge_bytes(merged, is_global=is_global)
        if not is_global and limit is not None and used > limit:
            current_files = [
                {
                    "path": path,
                    "bytes": len(text.encode("utf-8")),
                    "pinned": path in pinned,
                }
                for path, text in sorted(active_docs(docs, is_global=False).items())
            ]
            limit_kb = round(limit / 1024)
            raise HTTPException(
                409,
                detail={
                    "message": f"写入后项目常用区将达到 {used} 字节，超出 {limit_kb} KB（{limit} 字节）精炼上限。",
                    "used_bytes": active_knowledge_bytes(docs, is_global=False),
                    "projected_bytes": used,
                    "limit_bytes": limit,
                    "files": current_files,
                    "options": [
                        "方案一（推荐）：将低频但仍有参考价值的非锁定文档使用 write_knowledge(action='archive') 移入归档区（仍可通过 search_archive 检索，不会丢失）。",
                        "方案二：由 Codex 精简或合并现有常用区知识文档以释放空间后再写入。",
                    ],
                },
            )

        reason_suffix = f" - {body.reason.strip()}" if body.reason.strip() else ""
        message = (
            f"Agent-Grant-{body.action} {body.path} by {u['email']}{reason_suffix} "
            f"(grant {grant['id']}, granted by {grant['granted_by_email']})"
        )
        head = publish(p["id"], p["head"], changes, message)
        if archive_insert:
            c.execute(
                """INSERT INTO knowledge_archives(project, path, archived_by, reason)
                   VALUES(%s, %s, %s, %s)
                   ON CONFLICT(project, path) DO UPDATE
                     SET archived_at=now(), archived_by=excluded.archived_by, reason=excluded.reason""",
                (p["id"], archive_insert[0], u["id"], archive_insert[1]),
            )
        if archive_delete:
            c.execute(
                "DELETE FROM knowledge_archives WHERE project=%s AND path=%s",
                (p["id"], archive_delete),
            )
        if unpin_path:
            c.execute(
                "DELETE FROM knowledge_pins WHERE project=%s AND path=%s",
                (p["id"], unpin_path),
            )
        c.execute(
            "UPDATE projects SET head=%s,generation=generation+1 WHERE id=%s",
            (head, p["id"]),
        )
    return {
        "head": head,
        "project": p["remote"],
        "path": body.path,
        "action": body.action,
        "bytes": used,
        "limit": None if is_global else limit,
    }


@api.post("/api/projects/{id}/analyze", status_code=202)
def analyze(id: UUID, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if is_global_remote(p["remote"]) or p.get("kind") == "shared":
            raise HTTPException(400, "该知识库未绑定代码仓，仅支持人工维护（临时授权整理），不支持轨迹分析")
        if active_write_grant(c, id):
            raise HTTPException(
                409,
                "知识库当前处于临时写入授权锁定中，释放授权后方可发起分析",
            )
        existing = active_approval_run(c, id)
        if existing:
            raise HTTPException(
                409,
                "当前知识库已有未完结的审批流程，同一知识库同一时刻仅允许进行一个审批流程",
            )
        end = coverage(c, p)
        start = p["cursor"]
        if end <= start:
            raise HTTPException(409, "没有待分析的增量")
        generation = p["generation"] + 1
        c.execute("UPDATE projects SET generation=%s WHERE id=%s", (generation, id))
        return c.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status,kind,actor,agent_config)
               VALUES(%s,%s,%s,%s,%s,%s,'queued','analysis',%s,%s) RETURNING id,status""",
            (uuid4(), id, generation, p["head"], start, end, u["id"],
             Jsonb({"shared_baselines": shared_baselines(c, u["org"], u["id"])})),
        ).fetchone()


def scoped_run(c, run, org, actor):
    row = c.execute(
        "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project WHERE r.id=%s AND p.org=%s",
        (run, org),
    ).fetchone()
    if not row or row["kind"] != "analysis":
        raise HTTPException(404)
    require_access(c, row["project"], actor, "approve")
    return row


@api.get("/api/runs/{run}")
def report(run: UUID, u=Depends(customer)):
    with connect() as c:
        row = scoped_run(c, run, u["org"], u["id"])
        # Other project reviewers need not have access to the initiator's shared libraries.
        if row["agent_config"]:
            row["agent_config"].pop("shared_baselines", None)
        row["event_count"] = c.execute(
            "SELECT count(*) AS n FROM event_projects WHERE project=%s AND seq>%s AND seq<=%s",
            (row["project"], row["start_seq"], row["end_seq"]),
        ).fetchone()["n"]
        if row["status"] in ("failed", "incomplete"):
            last = c.execute(
                """SELECT body FROM run_events WHERE run=%s
                   AND body->>'type' IN ('agent.failed','agent.incomplete')
                   ORDER BY seq DESC LIMIT 1""", (run,),
            ).fetchone()
            detail = last["body"] if last else {}
            row["failure_message"] = (
                "分析超时或达到轮次上限，请稍后重试。" if row["status"] == "incomplete"
                else analysis_failure_message(detail.get("message"), detail.get("http_status"))
            )
        return row


def public_run_event(body):
    # Previously persisted provider errors may contain raw upstream payloads.
    if body.get("type") in {"agent.failed", "agent.incomplete"}:
        return {**body, "message": analysis_failure_message(body.get("message"), body.get("http_status"))}
    return body


@api.get("/api/runs/{run}/events")
def progress(run: UUID, after: int = 0, u=Depends(customer)):
    with connect() as c:
        scoped_run(c, run, u["org"], u["id"])
        events = c.execute(
            "SELECT seq,body FROM run_events WHERE run=%s AND seq>%s ORDER BY seq LIMIT 500",
            (run, after),
        ).fetchall()
        return [{**event, "body": public_run_event(event["body"])} for event in events]


@api.get("/api/projects/{id}/runs")
def project_runs(id: UUID, offset: int = 0, u=Depends(customer)):
    with connect() as c:
        scoped(c, id, u["org"])
        require_access(c, id, u["id"], "approve")
        return c.execute(
            """SELECT id, kind, status, created, start_seq, end_seq,
                      report_summary, apply_summary, apply_error, apply_attempts,
                      COALESCE(jsonb_array_length(suggestions), 0) AS items, published_head
               FROM runs WHERE project=%s AND kind='analysis'
               ORDER BY created DESC, id DESC LIMIT 50 OFFSET %s""",
            (id, max(0, offset)),
        ).fetchall()


@api.get("/api/runs/{run}/diff")
def run_commit_diff(run: UUID, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
    head = r.get("published_head") or ""
    files = commit_diff_files(r["project"], head) if head and r["status"] == "published" else []
    return {
        "run_id": r["id"],
        "status": r["status"],
        "published_head": head,
        "apply_summary": r.get("apply_summary") or "",
        "files": files,
    }


class ItemDecision(BaseModel):
    item: int = Field(ge=0, strict=True)
    approved: StrictBool


class Decision(BaseModel):
    decisions: list[ItemDecision]


def report_decisions(report, body):
    decisions = [item.model_dump() for item in sorted(body.decisions, key=lambda item: item.item)]
    if [item["item"] for item in decisions] != list(range(len(report["suggestions"] or []))):
        raise HTTPException(422, "请一次提交全部条目的审批决定")
    return decisions


@api.post("/api/runs/{run}/approve")
def approve(run: UUID, body: Decision, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
        p = scoped(c, r["project"], u["org"], True)
        require_access(c, p["id"], u["id"], "approve")
        r = scoped_run(c, run, u["org"], u["id"])
        if active_write_grant(c, p["id"]):
            raise HTTPException(409, "知识库当前处于临时写入授权锁定中，释放授权后方可提交审批")
        decisions = report_decisions(r, body)
        if r["status"] in ("approved", "published", "applying") and r["decisions"] == decisions:
            return {"id": run, "status": r["status"], "head": r["published_head"], "decisions": decisions}
        if (
            r["status"] != "ready"
            or p["current_run"] != run
            or r["baseline"] != p["head"]
        ):
            raise HTTPException(409, "报告已变化，请重新查看")

        approved_count = sum(1 for item in decisions if item["approved"])
        if approved_count == 0:
            head = p["head"]
            cursor = max(p["cursor"], r["end_seq"])
            c.execute(
                "UPDATE projects SET cursor=%s,generation=generation+1 WHERE id=%s",
                (cursor, p["id"]),
            )
            c.execute(
                """UPDATE runs SET status='approved',decisions=%s,approved_by=%s,approved_at=now(),
                                  published_head=%s,finished=now()
                   WHERE id=%s""",
                (Jsonb(decisions), u["id"], head, run),
            )
            c.execute(
                "INSERT INTO run_events(run,body) VALUES(%s,%s)",
                (run, Jsonb({"type": "report.approved", "head": head, "approved_count": 0})),
            )
            return {"id": run, "status": "approved", "head": head, "decisions": decisions}

        c.execute(
            """UPDATE runs
                  SET status='applying',
                      decisions=%s,
                      approved_by=%s,
                      approved_at=now(),
                      started=NULL,
                      finished=NULL,
                      apply_error=NULL
                WHERE id=%s""",
            (Jsonb(decisions), u["id"], run),
        )
        c.execute(
            "INSERT INTO run_events(run,body) VALUES(%s,%s)",
            (run, Jsonb({"type": "stage.changed", "stage": "applying", "approved_count": approved_count})),
        )
        return {"id": run, "status": "applying", "head": p["head"], "decisions": decisions}


@api.post("/api/runs/{run}/retry-apply")
def retry_apply(run: UUID, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
        p = scoped(c, r["project"], u["org"], True)
        require_access(c, p["id"], u["id"], "approve")
        r = scoped_run(c, run, u["org"], u["id"])
        if active_write_grant(c, p["id"]):
            raise HTTPException(409, "知识库当前处于临时写入授权锁定中，释放授权后方可重试入库")
        if r["status"] != "apply_failed":
            raise HTTPException(409, "仅入库失败的审批单支持重试入库")
        c.execute(
            """UPDATE runs
                  SET status='applying', started=NULL, finished=NULL, apply_error=NULL
                WHERE id=%s""",
            (run,),
        )
        c.execute(
            "INSERT INTO run_events(run,body) VALUES(%s,%s)",
            (run, Jsonb({"type": "stage.changed", "stage": "applying", "retry": True})),
        )
    return {"id": run, "status": "applying"}


@api.post("/api/runs/{run}/cancel")
def cancel_run(run: UUID, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
        p = scoped(c, r["project"], u["org"], True)
        require_access(c, p["id"], u["id"], "approve")
        r = scoped_run(c, run, u["org"], u["id"])
        if r["status"] not in ("ready", "apply_failed"):
            raise HTTPException(409, "仅待审批或入库失败的审批单支持取消")
        c.execute(
            "UPDATE runs SET status='cancelled', finished=now() WHERE id=%s",
            (run,),
        )
        if p["current_run"] == run:
            c.execute("UPDATE projects SET current_run=NULL WHERE id=%s", (p["id"],))
        c.execute(
            "INSERT INTO run_events(run,body) VALUES(%s,%s)",
            (run, Jsonb({"type": "report.cancelled"})),
        )
    return {"id": run, "status": "cancelled"}


class ChangePassword(BaseModel):
    current: str
    new: str = Field(min_length=8, max_length=512)


@api.post("/api/password")
def password_change(body: ChangePassword, u=Depends(customer)):
    with connect() as c:
        row = c.execute(
            "SELECT password FROM accounts WHERE id=%s FOR UPDATE", (u["id"],)
        ).fetchone()
        try:
            hasher.verify(row["password"], body.current)
        except VerifyMismatchError:
            raise HTTPException(403, "当前密码有误")
        c.execute(
            "UPDATE accounts SET password=%s WHERE id=%s",
            (hasher.hash(body.new), u["id"]),
        )
    return {"saved": True}


@api.get("/api/runs/{run}/stream")
def stream(run: UUID, request: Request, after: int = 0, u=Depends(customer)):
    import time
    from fastapi.responses import StreamingResponse

    with connect() as c:
        scoped_run(c, run, u["org"], u["id"])
    try:
        after = max(after, int(request.headers.get("last-event-id", "0")))
    except ValueError:
        raise HTTPException(422, "无效的事件序号")

    def generate():
        cursor = after
        while True:
            try:
                account = user(request, "customer", allow_legacy_cookie=True)
            except HTTPException:
                return
            with connect() as c:
                try:
                    r = scoped_run(c, run, account["org"], account["id"])
                except HTTPException:
                    yield "event: access-revoked\ndata: {}\n\n"
                    return
                rows = c.execute(
                    "SELECT seq,body FROM run_events WHERE run=%s AND seq>%s ORDER BY seq LIMIT 100",
                    (run, cursor),
                ).fetchall()
            for row in rows:
                cursor = row["seq"]
                yield f"id: {cursor}\ndata: {json.dumps(public_run_event(row['body']))}\n\n"
            if len(rows) < 100 and r["status"] not in {"queued", "running", "applying"}:
                yield "event: end\ndata: " + json.dumps(r["status"]) + "\n\n"
                return
            yield ": heartbeat\n\n"
            time.sleep(1)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache"},
    )


# ─── Organization Admin (org_admin) Governance Endpoints ───────────────────────


class OrgSettingsUpdate(BaseModel):
    default_knowledge_bytes: int = Field(ge=MIN_KNOWLEDGE_BYTES, le=MAX_KNOWLEDGE_BYTES)


class OrgAccountCreate(BaseModel):
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+$")
    password: str | None = Field(default=None, min_length=8, max_length=512)


class OrgAccountEnabled(BaseModel):
    enabled: StrictBool


class CreateSharedLibrary(BaseModel):
    slug: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=1, max_length=60)
    default_access: Literal["read", "none"] = "read"


class CreateProjectLibrary(BaseModel):
    remote: str = Field(min_length=3, max_length=300)
    byte_limit: int | None = Field(
        default=None, ge=MIN_KNOWLEDGE_BYTES, le=MAX_KNOWLEDGE_BYTES
    )


class UpdateLibrary(BaseModel):
    display_name: str | None = Field(default=None, max_length=60)
    default_access: Literal["read", "none"] | None = None
    byte_limit: int | None = Field(
        default=None, ge=MIN_KNOWLEDGE_BYTES, le=MAX_KNOWLEDGE_BYTES
    )
    clear_byte_limit: bool = False


@api.get("/api/org/overview")
def org_overview(u=Depends(org_admin)):
    with connect() as c:
        org = c.execute(
            "SELECT id, name, default_knowledge_bytes FROM orgs WHERE id=%s", (u["org"],)
        ).fetchone()
        if not org:
            raise HTTPException(404, "组织不存在")
        members = c.execute(
            """SELECT id, email, enabled, org_role
                 FROM accounts
                WHERE org=%s
                ORDER BY (org_role='org_admin') DESC, enabled DESC, email""",
            (u["org"],),
        ).fetchall()
        libs = c.execute(
            """SELECT p.id, p.org, p.remote, p.kind, p.display_name, p.default_access, p.byte_limit, p.cursor, p.head,
                      ARRAY(SELECT account FROM reviewers WHERE project=p.id AND role='approve') AS reviewers,
                      COALESCE((SELECT jsonb_object_agg(account,role) FROM reviewers WHERE project=p.id),'{}'::jsonb) AS roles
                 FROM projects p
                WHERE p.org=%s
                ORDER BY (p.remote='@environment') DESC, (p.kind='shared') DESC, p.remote""",
            (u["org"],),
        ).fetchall()
        enriched_libs = []
        for row in libs:
            is_global = is_global_remote(row["remote"]) or row["kind"] == "shared"
            docs = files_at(row["id"], row["head"])
            grant = active_write_grant(c, row["id"])
            stats = {"events": 0, "sessions": 0} if is_global else pending_trace_stats(c, row)
            enriched_libs.append(
                {
                    "id": row["id"],
                    "remote": row["remote"],
                    "kind": row["kind"],
                    "display_name": row["display_name"],
                    "default_access": row["default_access"],
                    "byte_limit": row["byte_limit"],
                    "effective_limit": project_knowledge_limit(c, row),
                    "bytes": active_knowledge_bytes(docs, is_global=is_global),
                    "active_count": len(active_docs(docs, is_global=is_global)),
                    "archive_count": 0 if is_global else len(archive_docs(docs)),
                    "pending_events": stats["events"],
                    "pending_sessions": stats["sessions"],
                    "reviewers": row["reviewers"],
                    "roles": row["roles"],
                    "active_grant": grant,
                    "deletable": row["kind"] == "shared" and row["remote"] != "@environment",
                }
            )
    return {
        "org": org,
        "me": {"id": u["id"], "email": u["email"], "org_role": u["org_role"]},
        "limits": {
            "min_bytes": MIN_KNOWLEDGE_BYTES,
            "max_bytes": MAX_KNOWLEDGE_BYTES,
        },
        "accounts": members,
        "libraries": enriched_libs,
    }


@api.put("/api/org/settings")
def update_org_settings(body: OrgSettingsUpdate, u=Depends(org_admin)):
    with connect() as c:
        row = c.execute(
            """UPDATE orgs SET default_knowledge_bytes=%s
                WHERE id=%s RETURNING id, name, default_knowledge_bytes""",
            (body.default_knowledge_bytes, u["org"]),
        ).fetchone()
        if not row:
            raise HTTPException(404, "组织不存在")
    return row


@api.post("/api/org/accounts", status_code=201)
def org_add_account(body: OrgAccountCreate, u=Depends(org_admin)):
    password = body.password or secrets.token_urlsafe(16)
    email = body.email.strip().lower()
    try:
        with connect() as c:
            acc_id = uuid4()
            c.execute(
                "INSERT INTO accounts(id,org,email,password,enabled,org_role) VALUES(%s,%s,%s,%s,true,'member')",
                (acc_id, u["org"], email, hasher.hash(password)),
            )
        return {
            "id": acc_id,
            "email": email,
            "enabled": True,
            "org_role": "member",
            "initial_password": password,
        }
    except UniqueViolation:
        raise HTTPException(409, "邮箱已存在")


@api.put("/api/org/accounts/{account}/enabled")
def org_set_account_enabled(account: UUID, body: OrgAccountEnabled, u=Depends(org_admin)):
    with connect() as c:
        target = c.execute(
            "SELECT id, email, enabled, org_role FROM accounts WHERE id=%s AND org=%s FOR UPDATE",
            (account, u["org"]),
        ).fetchone()
        if not target:
            raise HTTPException(404, "账号不存在")
        if target["id"] == u["id"]:
            raise HTTPException(403, "不能停用自己的账号")
        if target["org_role"] == "org_admin":
            raise HTTPException(403, "不能启停其他组织管理员账号，如需调整请联系平台管理员")
        c.execute("UPDATE accounts SET enabled=%s WHERE id=%s", (body.enabled, account))
        if not body.enabled:
            c.execute("DELETE FROM sessions WHERE account=%s", (account,))
            c.execute(
                "UPDATE knowledge_write_grants SET revoked_at=now() WHERE account=%s AND revoked_at IS NULL",
                (account,),
            )
    return {"id": account, "enabled": body.enabled}


@api.post("/api/org/accounts/{account}/reset-password")
def org_reset_account_password(account: UUID, u=Depends(org_admin)):
    password = secrets.token_urlsafe(16)
    with connect() as c:
        target = c.execute(
            "SELECT id, email, org_role FROM accounts WHERE id=%s AND org=%s FOR UPDATE",
            (account, u["org"]),
        ).fetchone()
        if not target:
            raise HTTPException(404, "账号不存在")
        if target["id"] == u["id"]:
            raise HTTPException(400, "请在左下角账号菜单中修改自己的密码")
        if target["org_role"] == "org_admin":
            raise HTTPException(403, "不能重置其他组织管理员的密码，如需处理请联系平台管理员")
        c.execute(
            "UPDATE accounts SET password=%s WHERE id=%s",
            (hasher.hash(password), account),
        )
        c.execute("DELETE FROM sessions WHERE account=%s", (account,))
    return {"id": target["id"], "email": target["email"], "initial_password": password}


@api.put("/api/org/accounts/{account}/org-role")
def org_set_account_role(account: UUID, body: OrgRoleChange, u=Depends(org_admin)):
    with connect() as c:
        c.execute("SELECT id FROM orgs WHERE id=%s FOR UPDATE", (u["org"],))
        target = c.execute(
            "SELECT id, email, enabled, org_role FROM accounts WHERE id=%s AND org=%s FOR UPDATE",
            (account, u["org"]),
        ).fetchone()
        if not target:
            raise HTTPException(404, "账号不存在")
        if body.org_role == "org_admin":
            if not target["enabled"]:
                raise HTTPException(422, "请先启用该成员账号，再提拔为组织管理员")
            c.execute(
                "UPDATE accounts SET org_role='org_admin' WHERE id=%s",
                (account,),
            )
            return {"id": target["id"], "email": target["email"], "org_role": "org_admin"}

        # Demoting org_admin -> member: self-resign only, and never the last enabled org_admin
        if target["id"] != u["id"]:
            raise HTTPException(
                403,
                "不能撤销其他组织管理员的身份；仅支持本人主动退出，或由平台管理员调整",
            )
        admin_count = c.execute(
            "SELECT count(*) AS n FROM accounts WHERE org=%s AND enabled AND org_role='org_admin'",
            (u["org"],),
        ).fetchone()["n"]
        if admin_count <= 1:
            raise HTTPException(
                409,
                "你是当前组织唯一的组织管理员，请先提拔另一名成员后再退出管理员身份",
            )
        c.execute("UPDATE accounts SET org_role='member' WHERE id=%s", (account,))
        return {"id": target["id"], "email": target["email"], "org_role": "member"}


@api.post("/api/org/libraries/shared", status_code=201)
def org_create_shared_library(body: CreateSharedLibrary, u=Depends(org_admin)):
    raw_slug = body.slug.strip().lower()
    remote = raw_slug if raw_slug.startswith("@") else f"@{raw_slug}"
    if not valid_shared_remote(remote):
        raise HTTPException(
            422,
            "知识库标识须以小写字母或数字开头，仅含小写字母、数字、连字符或下划线（2～61 字符）",
        )
    if remote == "@environment":
        raise HTTPException(409, "开发环境（@environment）为系统内置知识库")
    display_name = body.display_name.strip()
    if not display_name:
        raise HTTPException(422, "请填写知识库名称")
    try:
        with connect() as c:
            lib_id = uuid4()
            row = c.execute(
                """INSERT INTO projects(id, org, remote, kind, display_name, default_access)
                   VALUES(%s, %s, %s, 'shared', %s, %s)
                   RETURNING id, remote, kind, display_name, default_access, byte_limit""",
                (lib_id, u["org"], remote, display_name, body.default_access),
            ).fetchone()
            c.execute(
                """INSERT INTO reviewers(project, account, role) VALUES(%s, %s, 'approve')
                   ON CONFLICT(project, account) DO UPDATE SET role='approve'""",
                (lib_id, u["id"]),
            )
        return row
    except UniqueViolation:
        raise HTTPException(409, f"知识库标识 {remote} 已存在")


@api.post("/api/org/libraries/project", status_code=201)
def org_create_project_library(body: CreateProjectLibrary, u=Depends(org_admin)):
    try:
        remote = normalize_remote(body.remote)
    except ValueError as err:
        raise HTTPException(422, str(err))
    try:
        with connect() as c:
            lib_id = uuid4()
            row = c.execute(
                """INSERT INTO projects(id, org, remote, kind, display_name, default_access, byte_limit)
                   VALUES(%s, %s, %s, 'project', '', 'read', %s)
                   RETURNING id, remote, kind, display_name, default_access, byte_limit""",
                (lib_id, u["org"], remote, body.byte_limit),
            ).fetchone()
        return row
    except UniqueViolation:
        raise HTTPException(409, f"代码仓 {remote} 对应的知识库已存在")


@api.put("/api/org/libraries/{id}")
def org_update_library(id: UUID, body: UpdateLibrary, u=Depends(org_admin)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        display_name = p["display_name"]
        default_access = p["default_access"]
        byte_limit = p["byte_limit"]

        if body.display_name is not None:
            if p["kind"] != "shared":
                raise HTTPException(422, "绑定代码仓的知识库使用仓库路径作为名称")
            cleaned = body.display_name.strip()
            if not cleaned:
                raise HTTPException(422, "知识库名称不能为空")
            display_name = cleaned

        if body.default_access is not None:
            default_access = body.default_access

        if body.clear_byte_limit or body.byte_limit is not None:
            if p["kind"] != "project":
                raise HTTPException(422, "未绑定代码仓的知识库不设精炼容量上限")
            byte_limit = None if body.clear_byte_limit else body.byte_limit

        row = c.execute(
            """UPDATE projects
                  SET display_name=%s, default_access=%s, byte_limit=%s
                WHERE id=%s
                RETURNING id, org, remote, kind, display_name, default_access, byte_limit""",
            (display_name, default_access, byte_limit, id),
        ).fetchone()

        if body.default_access is not None and body.default_access != p["default_access"]:
            # Drop now-redundant explicit overrides that match the new default_access
            c.execute(
                "DELETE FROM reviewers WHERE project=%s AND role=%s",
                (id, default_access),
            )
            if default_access == "none":
                # Revoke active write grants held by non-org-admin users who no longer have explicit read/approve
                c.execute(
                    """UPDATE knowledge_write_grants g
                          SET revoked_at=now()
                        WHERE g.project=%s AND g.revoked_at IS NULL
                          AND NOT EXISTS (
                              SELECT 1 FROM accounts a
                               WHERE a.id=g.account AND a.org_role='org_admin' AND a.enabled
                          )
                          AND NOT EXISTS (
                              SELECT 1 FROM reviewers r
                               WHERE r.project=g.project AND r.account=g.account AND r.role IN ('read','approve')
                          )""",
                    (id,),
                )
        row["effective_limit"] = project_knowledge_limit(c, row)
        row.pop("org", None)
    return row


@api.delete("/api/org/libraries/{id}")
def org_delete_library(id: UUID, u=Depends(org_admin)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        if p["kind"] != "shared" or p["remote"] == "@environment":
            raise HTTPException(
                400,
                "仅支持删除自建的通用知识库；系统内置库与绑定代码仓的知识库不可删除",
            )
        c.execute("DELETE FROM knowledge_write_grants WHERE project=%s", (id,))
        c.execute("DELETE FROM knowledge_pins WHERE project=%s", (id,))
        c.execute("DELETE FROM knowledge_archives WHERE project=%s", (id,))
        c.execute("DELETE FROM reviewers WHERE project=%s", (id,))
        c.execute(
            "DELETE FROM run_events WHERE run IN (SELECT id FROM runs WHERE project=%s)",
            (id,),
        )
        c.execute("DELETE FROM runs WHERE project=%s", (id,))
        c.execute("DELETE FROM event_projects WHERE project=%s", (id,))
        c.execute("DELETE FROM projects WHERE id=%s", (id,))
    shutil.rmtree(git_dir(id), ignore_errors=True)
    return {"deleted": True, "id": id, "remote": p["remote"]}


@api.put("/api/org/libraries/{id}/access")
def org_set_library_access(id: UUID, body: AccessChanges, u=Depends(org_admin)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        _apply_access_changes(c, u["org"], p, body.roles)
    return {"saved": True}


@api.delete("/api/org/libraries/{id}/write-grant")
def org_revoke_write_grant(id: UUID, u=Depends(org_admin)):
    with connect() as c:
        scoped(c, id, u["org"], True)
        c.execute(
            "UPDATE knowledge_write_grants SET revoked_at=now() WHERE project=%s AND revoked_at IS NULL",
            (id,),
        )
    return {"revoked": True}


@api.post("/api/logout")
def logout(request: Request, response: Response, console: Console | None = None):
    cookie = SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE)
    tokens = {request.cookies.get(cookie, "")}
    auth = request.headers.get("authorization", "")
    if auth.startswith("Bearer "):
        tokens.add(auth.removeprefix("Bearer ").strip())
    if console is None:
        tokens.update(request.cookies.get(name, "") for name in SESSION_COOKIES.values())
    with connect() as c:
        for token in tokens:
            if token:
                c.execute("DELETE FROM sessions WHERE token=%s", (token_hash(token),))
    response.delete_cookie(cookie)
    if console is None:
        for name in SESSION_COOKIES.values():
            response.delete_cookie(name)
        response.delete_cookie(LEGACY_SESSION_COOKIE)
    return {"logout": True}


@api.get("/")
def landing():
    return RedirectResponse("/user/")


api.mount(
    "/console", StaticFiles(directory=ROOT / "server/web", html=True), name="console"
)


@api.get("/user/")
@api.get("/admin/")
def application_page():
    return FileResponse(ROOT / "server/web/index.html")
