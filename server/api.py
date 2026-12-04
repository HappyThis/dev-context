import json
import os
import secrets
from contextlib import asynccontextmanager
from difflib import unified_diff
from typing import Literal
from uuid import UUID, uuid4

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import AwareDatetime, BaseModel, Field, StrictBool, model_validator
from psycopg.types.json import Jsonb
from psycopg.errors import UniqueViolation

from .core import (
    coverage,
    ROOT,
    connect,
    files_at,
    migrate_published_knowledge,
    normalize_remote,
    publish,
    update_indexes,
    token_hash,
    valid_path,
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


def require_console(account, console: Console | None):
    if console == "admin" and account["org"] is not None:
        raise HTTPException(403, "需要平台管理员")
    if console == "customer" and account["org"] is None:
        raise HTTPException(403, "需要客户账号")
    return account


def user(request: Request, console: Console | None = None, *, allow_legacy_cookie=False):
    cookie = SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE)
    token = request.headers.get("authorization", "").removeprefix(
        "Bearer "
    ) or request.cookies.get(cookie)
    if not token and allow_legacy_cookie:
        token = request.cookies.get(LEGACY_SESSION_COOKIE)
    if not token:
        raise HTTPException(401, "请登录")
    with connect() as c:
        row = c.execute(
            """SELECT a.id,a.org,a.email FROM accounts a JOIN sessions s ON s.account=a.id
                         WHERE s.token=%s AND s.expires>now() AND a.enabled""",
            (token_hash(token),),
        ).fetchone()
    if not row:
        raise HTTPException(401, "请登录")
    return require_console(row, console)


def customer(request: Request):
    return user(request, "customer", allow_legacy_cookie=True)


def admin(request: Request):
    return user(request, "admin", allow_legacy_cookie=True)


class Login(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=512)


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
        token = secrets.token_urlsafe(32)
        c.execute(
            "INSERT INTO sessions VALUES(%s,%s,now()+interval '7 days')",
            (token_hash(token), u["id"]),
        )
        response.set_cookie(
            SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE),
            token,
            httponly=True,
            samesite="strict",
            secure=os.getenv("DEVCONTEXT_HTTPS") == "1",
            max_age=604800,
        )
        if console is not None and LEGACY_SESSION_COOKIE in request.cookies:
            response.delete_cookie(LEGACY_SESSION_COOKIE)
        return {"token": token, "email": u["email"], "org": u["org"]}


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
            "INSERT INTO sessions VALUES(%s,%s,now()+interval '7 days')",
            (token_hash(token), account["id"]),
        )
        c.execute(
            "DELETE FROM device_codes WHERE device_hash=%s", (row["device_hash"],)
        )
    return {"token": token, "org": account["org"], "email": account["email"]}


@api.get("/api/me")
def me(request: Request, console: Console | None = None):
    return user(request, console)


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
                "INSERT INTO orgs VALUES(%s,%s) RETURNING *",
                (uuid4(), body.name.strip()),
            ).fetchone()
            c.execute(
                "INSERT INTO projects(id,org,remote) VALUES(%s,%s,'@environment')",
                (uuid4(), org["id"]),
            )
            return org
    except UniqueViolation:
        raise HTTPException(409, "组织已存在")


@api.get("/api/orgs/{org}/accounts")
def accounts(org: UUID, u=Depends(admin)):
    with connect() as c:
        return c.execute(
            "SELECT id,email,enabled FROM accounts WHERE org=%s ORDER BY email", (org,)
        ).fetchall()


class Account(BaseModel):
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+$")
    password: str | None = Field(default=None, min_length=8, max_length=512)


@api.post("/api/orgs/{org}/accounts", status_code=201)
def add_account(org: UUID, body: Account, u=Depends(admin)):
    password = body.password or secrets.token_urlsafe(16)
    try:
        with connect() as c:
            if not c.execute("SELECT id FROM orgs WHERE id=%s", (org,)).fetchone():
                raise HTTPException(404, "组织不存在")
            c.execute(
                "INSERT INTO accounts VALUES(%s,%s,%s,%s,true)",
                (uuid4(), org, body.email.lower(), hasher.hash(password)),
            )
        return {"email": body.email.lower(), "initial_password": password}
    except UniqueViolation:
        raise HTTPException(409, "邮箱已存在")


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
        # Serialize allocation of coverage sequence numbers through commit within an org.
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


ACCESS_LEVEL = {"none": 0, "read": 1, "review": 2, "approve": 3}
ACCESS_MESSAGE = {
    "read": "你没有这个知识库的阅读权限，请联系平台管理员。",
    "review": "你没有查看变更内容的权限，请联系平台管理员授予审阅权限。",
    "approve": "你没有审批发布权限，请联系平台管理员。",
}


def require_access(c, project, actor, minimum):
    row = c.execute(
        "SELECT role FROM reviewers WHERE project=%s AND account=%s", (project, actor)
    ).fetchone()
    if ACCESS_LEVEL[row["role"] if row else "read"] < ACCESS_LEVEL[minimum]:
        raise HTTPException(403, ACCESS_MESSAGE[minimum])


class AccessChanges(BaseModel):
    roles: dict[UUID, Literal["none", "read", "review", "approve"]]


@api.put("/api/orgs/{org}/projects/{id}/access")
def set_access(org: UUID, id: UUID, body: AccessChanges, u=Depends(admin)):
    with connect() as c:
        scoped(c, id, org, True)
        for account, role in body.roles.items():
            if not c.execute("SELECT id FROM accounts WHERE id=%s AND org=%s AND enabled FOR SHARE", (account, org)).fetchone():
                raise HTTPException(422, "请为本组织已启用的成员设置权限")
            if role == "read":
                c.execute("DELETE FROM reviewers WHERE project=%s AND account=%s", (id, account))
            else:
                c.execute("""INSERT INTO reviewers(project,account,role) VALUES(%s,%s,%s)
                    ON CONFLICT(project,account) DO UPDATE SET role=excluded.role""", (id, account, role))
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
            c.execute("""INSERT INTO reviewers(project,account) VALUES(%s,%s) ON CONFLICT(project,account) DO UPDATE SET role='approve'""", (id, account))
    return {"accounts": body.accounts}


@api.get("/api/orgs/{org}/libraries")
def org_libraries(org: UUID, u=Depends(admin)):
    with connect() as c:
        return c.execute(
            """SELECT p.id,p.remote,ARRAY(SELECT account FROM reviewers WHERE project=p.id AND role='approve') AS reviewers,
            COALESCE((SELECT jsonb_object_agg(account,role) FROM reviewers WHERE project=p.id),'{}'::jsonb) AS roles
            FROM projects p WHERE p.org=%s ORDER BY p.remote""",
            (org,),
        ).fetchall()


@api.get("/api/orgs/{org}/libraries/{id}/knowledge")
def admin_knowledge(org: UUID, id: UUID, u=Depends(admin)):
    with connect() as c:
        project = scoped(c, id, org)
    return {"remote": project["remote"], "files": files_at(id, project["head"])}


@api.get("/api/projects")
def projects(u=Depends(customer)):
    with connect() as c:
        return c.execute(
            """SELECT p.id,p.remote,coalesce(assignment.role,'read') AS access,
      CASE WHEN assignment.role IN ('review','approve') THEN p.current_run END AS current_run,
      p.head,
      (assignment.role IS NOT DISTINCT FROM 'approve') AS can_approve,
      (SELECT id FROM runs WHERE assignment.role IN ('review','approve') AND project=p.id AND kind='analysis' AND status IN ('running','queued') ORDER BY created DESC LIMIT 1) AS active_run,
      CASE WHEN r.status='ready' AND assignment.role='approve' THEN jsonb_array_length(r.suggestions) ELSE 0 END AS pending
      FROM projects p LEFT JOIN runs r ON r.id=p.current_run
      LEFT JOIN reviewers assignment ON assignment.project=p.id AND assignment.account=%s
      WHERE p.org=%s AND assignment.role IS DISTINCT FROM 'none' ORDER BY pending DESC,p.remote""",
            (u["id"], u["org"]),
        ).fetchall()


@api.get("/api/projects/{id}/knowledge")
def knowledge(id: UUID, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"])
        require_access(c, id, u["id"], "read")
    return {"head": p["head"], "files": files_at(id, p["head"])}


@api.get("/api/search")
def search(repository: str, q: str = "", u=Depends(customer)):
    try:
        remote = (
            repository if repository == "@environment" else normalize_remote(repository)
        )
    except ValueError as e:
        raise HTTPException(422, str(e))
    with connect() as c:
        p = c.execute(
            "SELECT * FROM projects WHERE org=%s AND remote=%s", (u["org"], remote)
        ).fetchone()
        if p:
            require_access(c, p["id"], u["id"], "read")
    if not p:
        return []
    return [
        {"path": k, "text": v, "version": p["head"]}
        for k, v in files_at(p["id"], p["head"]).items()
        if q.casefold() in (k + " " + v).casefold()
    ]


class AnalysisWindow(BaseModel):
    occurred_from: AwareDatetime | None = None
    occurred_to: AwareDatetime | None = None

    @model_validator(mode="after")
    def ordered_window(self):
        if (self.occurred_from is None) != (self.occurred_to is None):
            raise ValueError("请同时指定分析开始和结束时间")
        if self.occurred_from is not None and self.occurred_from >= self.occurred_to:
            raise ValueError("分析结束时间须晚于开始时间")
        return self


@api.post("/api/projects/{id}/analyze", status_code=202)
def analyze(id: UUID, window: AnalysisWindow, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "review")
        end = coverage(c, p)
        start = p["cursor"] if window.occurred_from is None else 0
        if end <= start:
            raise HTTPException(409, "没有待分析的增量")
        generation = p["generation"] + 1
        c.execute("UPDATE projects SET generation=%s WHERE id=%s", (generation, id))
        return c.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,occurred_from,occurred_to,status,actor)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s,'queued',%s) RETURNING id,status""",
            (uuid4(), id, generation, p["head"], start, end, window.occurred_from, window.occurred_to, u["id"]),
        ).fetchone()


def scoped_run(c, run, org, actor):
    row = c.execute(
        "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project WHERE r.id=%s AND p.org=%s",
        (run, org),
    ).fetchone()
    if not row or (row["kind"] == "chat" and row["actor"] != actor and not row["suggestions"]):
        raise HTTPException(404)
    require_access(c, row["project"], actor, "review")
    if row["kind"] == "chat" and row["actor"] != actor:
        row = row | {"request": None, "reply": None}
    return row


@api.get("/api/runs/{run}")
def report(run: UUID, u=Depends(customer)):
    with connect() as c:
        return scoped_run(c, run, u["org"], u["id"])


@api.get("/api/runs/{run}/events")
def progress(run: UUID, after: int = 0, u=Depends(customer)):
    with connect() as c:
        scoped_run(c, run, u["org"], u["id"])
        return c.execute(
            "SELECT seq,body FROM run_events WHERE run=%s AND seq>%s ORDER BY seq LIMIT 500",
            (run, after),
        ).fetchall()


@api.get("/api/projects/{id}/runs")
def project_runs(id: UUID, offset: int = 0, u=Depends(customer)):
    with connect() as c:
        scoped(c, id, u["org"])
        require_access(c, id, u["id"], "review")
        return c.execute(
            """SELECT id, kind, status, created, occurred_from, occurred_to, start_seq, end_seq,
                      report_summary, COALESCE(jsonb_array_length(suggestions), 0) AS items, published_head
               FROM runs WHERE project=%s AND (kind='analysis' OR jsonb_array_length(suggestions)>0)
               ORDER BY created DESC, id DESC LIMIT 50 OFFSET %s""",
            (id, max(0, offset)),
        ).fetchall()


def enforce_capacity(docs):
    if sum(len(text.encode()) for text in docs.values()) > int(
        os.getenv("DEVCONTEXT_KNOWLEDGE_BYTES", "65536")
    ):
        raise HTTPException(409, "活跃知识库超过容量上限，需要合并或归档")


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


def selected_changes(remote, docs, report, decisions):
    selected = [report["suggestions"][item["item"]] for item in decisions if item["approved"]]
    changes = {item["path"]: None if item["action"] == "archive" else item["markdown"] for item in selected}
    return update_indexes(remote, docs, changes) if changes else changes


@api.post("/api/runs/{run}/preview")
def preview(run: UUID, body: Decision, u=Depends(customer)):
    with connect() as c:
        report = scoped_run(c, run, u["org"], u["id"])
        project = scoped(c, report["project"], u["org"])
    if report["status"] not in ("ready", "approved", "superseded"):
        raise HTTPException(409, "审批报告尚未生成")
    decisions = report_decisions(report, body)
    docs = files_at(project["id"], report["baseline"])
    changes = selected_changes(project["remote"], docs, report, decisions)
    return {
        "baseline": report["baseline"],
        "changes": [{"path": path, "diff": "".join(unified_diff(
            docs.get(path, "").splitlines(keepends=True), (text or "").splitlines(keepends=True),
            fromfile=path if path in docs else "/dev/null", tofile=path if text is not None else "/dev/null",
        ))} for path, text in sorted(changes.items())],
    }


@api.post("/api/runs/{run}/approve")
def approve(run: UUID, body: Decision, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
        p = scoped(c, r["project"], u["org"], True)
        require_access(c, p["id"], u["id"], "approve")
        r = scoped_run(c, run, u["org"], u["id"])
        decisions = report_decisions(r, body)
        if r["status"] == "approved" and r["decisions"] == decisions:
            return {"head": r["published_head"], "decisions": decisions}
        if (
            r["status"] != "ready"
            or p["current_run"] != run
            or r["baseline"] != p["head"]
        ):
            raise HTTPException(409, "报告已变化，请重新查看")
        head = p["head"]
        if any(item["approved"] for item in decisions):
            docs = files_at(p["id"], head)
            changes = selected_changes(p["remote"], docs, r, decisions)
            enforce_capacity({path: text for path, text in (docs | changes).items() if text is not None})
            head = publish(p["id"], head, changes, "Approve " + str(run))
        cursor = p["cursor"]
        if r["kind"] == "analysis" and r["occurred_from"] is None:
            cursor = max(cursor, r["end_seq"])
        c.execute(
            "UPDATE projects SET head=%s,cursor=%s,generation=generation+1 WHERE id=%s",
            (head, cursor, p["id"]),
        )
        c.execute(
            """UPDATE runs SET status='approved',decisions=%s,approved_by=%s,approved_at=now(),published_head=%s
               WHERE id=%s""",
            (Jsonb(decisions), u["id"], head, run),
        )
        c.execute("INSERT INTO run_events(run,body) VALUES(%s,%s)", (run, Jsonb({"type": "report.approved", "head": head})))
        end = coverage(c, p)
        in_flight = c.execute(
            """SELECT id,actor FROM runs WHERE project=%s AND kind='analysis' AND occurred_from IS NULL
               AND status IN ('queued','running') ORDER BY created DESC LIMIT 1""",
            (p["id"],),
        ).fetchone()
        if in_flight:
            c.execute(
                """UPDATE runs SET status='superseded',finished=now() WHERE project=%s AND kind='analysis'
                   AND occurred_from IS NULL AND status='queued'""",
                (p["id"],),
            )
            if end > cursor:
                c.execute(
                    """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status,actor)
                       VALUES(%s,%s,%s,%s,%s,%s,'queued',%s)""",
                    (uuid4(), p["id"], p["generation"] + 1, head, cursor, end, in_flight["actor"]),
                )
        return {"head": head, "decisions": decisions}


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


class ChatInput(AnalysisWindow):
    baseline: str
    path: str
    message: str = Field(min_length=1, max_length=12000)


@api.post("/api/projects/{id}/chat", status_code=202)
def chat(id: UUID, body: ChatInput, u=Depends(customer)):
    if not valid_path(body.path):
        raise HTTPException(422, "无效的 Markdown 路径")
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "review")
        if body.baseline != p["head"]:
            raise HTTPException(409, "知识版本已更新")
        if c.execute(
            "SELECT id FROM runs WHERE project=%s AND actor=%s AND kind='chat' AND status IN ('queued','running')",
            (id, u["id"]),
        ).fetchone():
            raise HTTPException(409, "上一轮仍在处理")
        cutoff = coverage(c, p)
        run = uuid4()
        c.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,occurred_from,occurred_to,status,kind,actor,request)
          VALUES(%s,%s,%s,%s,0,%s,%s,%s,'queued','chat',%s,%s)""",
            (
                run,
                id,
                p["generation"],
                p["head"],
                cutoff,
                body.occurred_from,
                body.occurred_to,
                u["id"],
                Jsonb({"path": body.path, "message": body.message}),
            ),
        )
    return {"id": run, "status": "queued"}


@api.get("/api/projects/{id}/chat")
def conversation(id: UUID, u=Depends(customer)):
    with connect() as c:
        scoped(c, id, u["org"])
        require_access(c, id, u["id"], "review")
        return c.execute(
            """SELECT id,request,reply,status,COALESCE(jsonb_array_length(suggestions),0)>0 AS has_report
               FROM runs WHERE project=%s AND actor=%s AND kind='chat' ORDER BY created""",
            (id, u["id"]),
        ).fetchall()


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
                account = customer(request)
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
                yield f"id: {cursor}\ndata: {json.dumps(row['body'])}\n\n"
            if len(rows) < 100 and r["status"] not in {"queued", "running"}:
                yield "event: end\ndata: " + json.dumps(r["status"]) + "\n\n"
                return
            yield ": heartbeat\n\n"
            time.sleep(1)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache"},
    )


@api.post("/api/logout")
def logout(request: Request, response: Response, console: Console | None = None):
    cookie = SESSION_COOKIES.get(console, LEGACY_SESSION_COOKIE)
    if token := request.cookies.get(cookie):
        with connect() as c:
            c.execute("DELETE FROM sessions WHERE token=%s", (token_hash(token),))
    response.delete_cookie(cookie)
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


@api.get("/assets/{name}")
def shared_style(name: str):
    if name not in {"app-shell.css", "style.css"}:
        raise HTTPException(404)
    if name == "app-shell.css":
        return FileResponse(ROOT / "apps/gateway/ui/app-shell.css")
    return FileResponse(ROOT / "server/web/shared/base.css")
