import json
import os
import secrets
from contextlib import asynccontextmanager
from typing import Literal
from uuid import UUID, uuid4

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel, Field
from psycopg.types.json import Jsonb
from psycopg.errors import UniqueViolation

from .core import (
    coverage,
    ROOT,
    connect,
    files_at,
    normalize_remote,
    publish,
    token_hash,
    valid_path,
)

hasher = PasswordHasher()


@asynccontextmanager
async def lifespan(app):
    with connect() as c:
        c.execute((ROOT / "server/schema.sql").read_text())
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
    body: dict


@api.post("/api/traces")
def ingest(e: Event, u=Depends(customer)):
    try:
        roots = sorted(set(normalize_remote(x) for x in e.remotes))
    except ValueError as ex:
        raise HTTPException(422, str(ex))
    with connect() as c:
        # Serialize allocation of coverage sequence numbers through commit within an org.
        c.execute("SELECT id FROM orgs WHERE id=%s FOR UPDATE", (u["org"],))
        record = c.execute(
            """INSERT INTO events(org,session_id,event_id,kind,body,roots) VALUES(%s,%s,%s,%s,%s,%s)
          ON CONFLICT(org,session_id,event_id) DO NOTHING RETURNING seq""",
            (u["org"], e.session_id, e.event_id, e.kind, Jsonb(e.body), Jsonb(roots)),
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


@api.post("/api/projects/{id}/analyze", status_code=202)
def analyze(id: UUID, u=Depends(customer)):
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "review")
        end = coverage(c, p)
        if end <= p["cursor"]:
            raise HTTPException(409, "没有待分析的增量")
        generation = p["generation"] + 1
        c.execute("UPDATE projects SET generation=%s WHERE id=%s", (generation, id))
        return c.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status)
          VALUES(%s,%s,%s,%s,%s,%s,'queued') RETURNING id,status""",
            (uuid4(), id, generation, p["head"], p["cursor"], end),
        ).fetchone()


def scoped_run(c, run, org, actor):
    row = c.execute(
        "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project WHERE r.id=%s AND p.org=%s",
        (run, org),
    ).fetchone()
    if not row or (row["kind"] == "chat" and row["actor"] != actor):
        raise HTTPException(404)
    require_access(c, row["project"], actor, "review")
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


def update_index(remote, docs):
    # Preserve the human-maintained introduction when refreshing managed links.
    intro = (
        docs.get("index.md", "# " + remote)
        .split("<!-- devcontext:files -->")[0]
        .rstrip()
    )
    links = "\n".join(
        f"- [{path}]({path})" for path in sorted(docs) if path != "index.md"
    )
    return intro + "\n\n<!-- devcontext:files -->\n" + links + "\n"


def enforce_capacity(docs):
    if sum(len(text.encode()) for text in docs.values()) > int(
        os.getenv("DEVCONTEXT_KNOWLEDGE_BYTES", "65536")
    ):
        raise HTTPException(409, "活跃知识库超过容量上限，需要合并或归档")


class Decision(BaseModel):
    accepted: list[int]


@api.post("/api/runs/{run}/approve")
def approve(run: UUID, body: Decision, u=Depends(customer)):
    with connect() as c:
        r = scoped_run(c, run, u["org"], u["id"])
        p = scoped(c, r["project"], u["org"], True)
        require_access(c, p["id"], u["id"], "approve")
        r = scoped_run(c, run, u["org"], u["id"])
        chosen = sorted(set(body.accepted))
        if r["status"] == "approved" and r["accepted"] == chosen:
            return {"published": True, "accepted": chosen}
        if (
            r["status"] != "ready"
            or p["current_run"] != run
            or r["baseline"] != p["head"]
        ):
            raise HTTPException(409, "报告已变化，请重新查看")
        items = r["suggestions"]
        if any(i < 0 or i >= len(items) for i in chosen):
            raise HTTPException(422, "建议编号无效")
        changes = {
            items[i]["path"]: items[i]["markdown"]
            if items[i]["action"] != "archive"
            else None
            for i in chosen
        }
        head = p["head"]
        if changes:
            docs = files_at(p["id"], head)
            for path, value in changes.items():
                if value is None:
                    docs.pop(path, None)
                else:
                    docs[path] = value
            changes["index.md"] = update_index(p["remote"], docs)
            enforce_capacity(docs | {"index.md": changes["index.md"]})
            head = publish(p["id"], head, changes, "Approve " + str(run))
        c.execute(
            "UPDATE projects SET head=%s,cursor=%s,generation=generation+1 WHERE id=%s",
            (head, r["end_seq"], p["id"]),
        )
        c.execute(
            "UPDATE runs SET status='approved',accepted=%s WHERE id=%s",
            (Jsonb(chosen), run),
        )
        end = coverage(c, p)
        in_flight = c.execute(
            "SELECT id FROM runs WHERE project=%s AND kind='analysis' AND status IN ('queued','running') LIMIT 1",
            (p["id"],),
        ).fetchone()
        if in_flight and end > r["end_seq"]:
            c.execute(
                "UPDATE runs SET status='superseded',finished=now() WHERE project=%s AND kind='analysis' AND status='queued'",
                (p["id"],),
            )
            c.execute(
                """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status)
                VALUES(%s,%s,%s,%s,%s,%s,'queued')""",
                (uuid4(), p["id"], p["generation"] + 1, head, r["end_seq"], end),
            )
        return {"head": head, "accepted": chosen}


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


class Document(BaseModel):
    baseline: str
    path: str
    markdown: str = Field(max_length=100000)


@api.put("/api/projects/{id}/file")
def save_document(id: UUID, body: Document, u=Depends(customer)):
    if not valid_path(body.path):
        raise HTTPException(422, "无效的 Markdown 路径")
    with connect() as c:
        p = scoped(c, id, u["org"], True)
        require_access(c, id, u["id"], "approve")
        if body.baseline != p["head"]:
            raise HTTPException(409, "知识版本已更新，请重新核对草稿")
        changes = {body.path: body.markdown}
        docs = files_at(id, p["head"])
        if body.path != "index.md" and body.path not in docs:
            changes["index.md"] = update_index(p["remote"], docs | changes)
        enforce_capacity(docs | changes)
        head = publish(id, p["head"], changes, "Save " + body.path)
        c.execute(
            "UPDATE projects SET head=%s,generation=generation+1,current_run=NULL WHERE id=%s",
            (head, id),
        )
    return {"head": head}


class ChatInput(Document):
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
        cutoff = c.execute(
            "SELECT coalesce(max(seq),0) AS n FROM events WHERE org=%s", (u["org"],)
        ).fetchone()["n"]
        run = uuid4()
        c.execute(
            """INSERT INTO runs(id,project,generation,baseline,start_seq,end_seq,status,kind,actor,request)
          VALUES(%s,%s,%s,%s,0,%s,'queued','chat',%s,%s)""",
            (
                run,
                id,
                p["generation"],
                p["head"],
                cutoff,
                u["id"],
                Jsonb(body.model_dump()),
            ),
        )
    return {"id": run, "status": "queued"}


@api.get("/api/projects/{id}/chat")
def conversation(id: UUID, u=Depends(customer)):
    with connect() as c:
        scoped(c, id, u["org"])
        require_access(c, id, u["id"], "review")
        return c.execute(
            "SELECT id,request,reply,status FROM runs WHERE project=%s AND actor=%s AND kind='chat' ORDER BY created",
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
