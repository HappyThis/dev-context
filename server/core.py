import hashlib
import os
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import quote, urlsplit
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(
    os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev")
).resolve()

KNOWLEDGE_CATEGORIES = ("deployment", "external", "decisions", "operations")
KNOWLEDGE_CATEGORY_LABELS = {
    "deployment": "部署与域名",
    "external": "外部契约",
    "decisions": "设计决策",
    "operations": "运维红线",
}
KNOWLEDGE_DELETE_PREFIX = "Knowledge-Delete: "
INDEX_MARKER = "<!-- devcontext:files -->"

SECRET_PATTERNS = (
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{12,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{24,}\b"),
    re.compile(
        r"(?i)\b(?:password|passwd|secret_key|api_key|access_token|private_key)\s*[:=]\s*['\"]?"
        r"(?!<|\$\{|\$|your_|example|placeholder|changeme|\*{3})([A-Za-z0-9_./+!@#$%^&*=-]{10,})"
    ),
    re.compile(r"(?i)\b(?:postgres(?:ql)?|mysql|redis|mongodb|amqp)://[^/\s:@]+:[^/\s@]{4,}@"),
)


def connect():
    return psycopg.connect(os.environ.get("DATABASE_URL", ""), row_factory=dict_row)


def knowledge_limit():
    return int(os.getenv("DEVCONTEXT_KNOWLEDGE_BYTES", "65536"))


def knowledge_bytes(docs):
    return sum(len(text.encode("utf-8")) for text in docs.values() if text is not None)


def detect_secret(text):
    if not text:
        return None
    for pattern in SECRET_PATTERNS:
        if pattern.search(text):
            return "内容疑似包含明文密码、Token 或密钥，请改为记录凭据获取入口"
    return None


def normalize_remote(value):
    value = value.strip()
    scp = re.fullmatch(r"(?:git@)?([\w.-]+):([^/].+)", value)
    if scp and "://" not in value:
        value = f"ssh://{scp[1]}/{scp[2]}"
    uri = urlsplit(value)
    if uri.scheme not in {"https", "ssh", "http", "git"} or not uri.hostname:
        raise ValueError("需要有效的 Git 远程地址")
    path = uri.path.strip("/").removesuffix(".git")
    if (
        not path
        or any(part in {"", ".", ".."} for part in path.split("/"))
        or uri.query
        or uri.fragment
    ):
        raise ValueError("无效的仓库路径")
    port = uri.port
    suffix = (
        f":{port}"
        if port
        and port != {"https": 443, "http": 80, "ssh": 22, "git": 9418}[uri.scheme]
        else ""
    )
    return uri.hostname.lower() + suffix + "/" + path


def valid_path(path):
    """Validate any safe repository-relative Markdown path (including legacy files and indexes)."""
    p = PurePosixPath(path)
    return (
        len(path) < 350
        and not p.is_absolute()
        and str(p) == path
        and p.suffix == ".md"
        and all(re.fullmatch(r"[A-Za-z0-9_-]+", x) for x in p.parts[:-1])
        and not p.name.startswith(".")
        and not any(ord(c) < 32 or c in "\\:" for c in path)
    )


def valid_knowledge_path(path):
    """Enforce fixed 4 top-level categories with single-level slugged Markdown filenames."""
    if not valid_path(path):
        return False
    p = PurePosixPath(path)
    if len(p.parts) != 2:
        return False
    category, filename = p.parts
    if category not in KNOWLEDGE_CATEGORIES:
        return False
    if filename == "index.md":
        return False
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,80}\.md", filename))


def git_dir(project):
    return DATA / "repos" / (str(UUID(str(project))) + ".git")


def git(project, *args, data=None, env=None):
    return subprocess.run(
        ["git", "--git-dir", str(git_dir(project)), *args],
        input=data,
        capture_output=True,
        check=True,
        env=env,
    ).stdout


def files_at(project, head):
    if not head:
        return {}
    paths = git(project, "ls-tree", "-rz", "--name-only", head).decode().split("\0")
    return {
        path: git(project, "show", f"{head}:{path}").decode() for path in paths if path
    }


def file_at(project, revision, path):
    try:
        return git(project, "show", f"{revision}:{path}").decode()
    except subprocess.CalledProcessError:
        return None


def revision_in_history(project, revision, head):
    if not head or not re.fullmatch(r"[0-9a-f]{40}", revision):
        return False
    try:
        git(project, "merge-base", "--is-ancestor", revision, head)
    except subprocess.CalledProcessError:
        return False
    return True


def file_revisions(project, head, path):
    if not head:
        return []
    return git(project, "log", "--format=%H", head, "--", path).decode().splitlines()


def file_revision_details(project, head, path, limit=20):
    if not head:
        return []
    raw = git(
        project,
        "log",
        f"-n{max(1, min(50, limit))}",
        "--format=%H%x09%ct%x09%s",
        head,
        "--",
        path,
    ).decode().splitlines()
    entries = []
    for line in raw:
        parts = line.split("\t", 2)
        if len(parts) == 3:
            entries.append(
                {"revision": parts[0], "timestamp": int(parts[1]), "subject": parts[2]}
            )
    return entries


KNOWLEDGE_CATEGORY_LABELS = {
    "deployment": "部署与域名",
    "external": "外部依赖",
    "decisions": "决策与背景",
    "operations": "运维红线",
}


def _doc_title(path: str, text: str) -> str:
    match = re.search(r"(?m)^#\s+(.+)$", text or "")
    if match and match.group(1).strip():
        return match.group(1).strip()
    return PurePosixPath(path).stem


def update_indexes(remote, docs, changes):
    published = {path: text for path, text in (docs | changes).items() if text is not None}
    grouped: dict[str, list[tuple[str, str]]] = {}
    for path, text in published.items():
        file = PurePosixPath(path)
        if file.name == "index.md":
            continue
        category = file.parts[0] if len(file.parts) > 1 else ""
        grouped.setdefault(category, []).append((_doc_title(path, text), path))

    ordered_categories = [c for c in KNOWLEDGE_CATEGORIES if c in grouped] + sorted(
        c for c in grouped if c not in KNOWLEDGE_CATEGORIES
    )

    sections = []
    for category in ordered_categories:
        label = KNOWLEDGE_CATEGORY_LABELS.get(category, category or "其他")
        heading = f"## {label} (`{category}/`)" if category else f"## {label}"
        lines = [
            f"- [{title}]({quote(path)})"
            for title, path in sorted(grouped[category], key=lambda item: item[1])
        ]
        sections.append(heading + "\n\n" + "\n".join(lines))

    indexes = dict(changes)
    intro = published.get("index.md", "# " + remote).split(INDEX_MARKER, 1)[0].rstrip()
    body = ("\n\n".join(sections) + "\n") if sections else ""
    root_text = f"{intro}\n\n{INDEX_MARKER}\n{body}"
    if docs.get("index.md") != root_text:
        indexes["index.md"] = root_text

    # 清理旧版二级目录 index.md，统一由根 index.md 扁平索引
    for path in published:
        file = PurePosixPath(path)
        if file.name == "index.md" and file.parent != PurePosixPath("."):
            indexes[path] = None
    return indexes


def publish(project, head, changes, message):
    directory = git_dir(project)
    if not directory.exists():
        directory.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "--bare", "-q", str(directory)], check=True)
    with tempfile.TemporaryDirectory() as temp:
        env = dict(
            os.environ,
            GIT_INDEX_FILE=str(Path(temp) / "index"),
            GIT_AUTHOR_NAME="DevContext",
            GIT_COMMITTER_NAME="DevContext",
            GIT_AUTHOR_EMAIL="service@localhost",
            GIT_COMMITTER_EMAIL="service@localhost",
        )
        if head:
            git(project, "read-tree", head, env=env)
        for path, content in changes.items():
            if not valid_path(path):
                raise ValueError("无效的知识文档路径")
            if content is None:
                git(
                    project,
                    "update-index",
                    "-z",
                    "--index-info",
                    data=("0 " + "0" * 40 + "\t" + path + "\0").encode(),
                    env=env,
                )
            else:
                blob = (
                    git(project, "hash-object", "-w", "--stdin", data=content.encode())
                    .decode()
                    .strip()
                )
                git(
                    project,
                    "update-index",
                    "--add",
                    "--cacheinfo",
                    "100644",
                    blob,
                    path,
                    env=env,
                )
        tree = git(project, "write-tree", env=env).decode().strip()
        commit = (
            git(
                project,
                "commit-tree",
                tree,
                *(["-p", head] if head else []),
                "-m",
                message,
                env=env,
            )
            .decode()
            .strip()
        )
        git(project, "update-ref", f"refs/devcontext/revisions/{commit}", commit)
        return commit


def migrate_published_knowledge(db):
    for project in db.execute("SELECT id,remote,head FROM projects WHERE head<>'' FOR UPDATE").fetchall():
        head = project["head"]
        for entry in git(project["id"], "log", "--format=%H%x09%ct%x09%s", head).decode().splitlines():
            revision, timestamp, subject = entry.split("\t", 2)
            run = re.fullmatch(r"Approve ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})", subject)
            if run:
                db.execute(
                    """UPDATE runs SET published_head=%s,approved_at=to_timestamp(%s)
                       WHERE id=%s AND project=%s AND status='approved' AND published_head IS NULL""",
                    (revision, int(timestamp), UUID(run[1]), project["id"]),
                )
        docs = files_at(project["id"], head)
        changes = update_indexes(project["remote"], docs, {})
        if changes:
            revision = publish(project["id"], head, changes, "Generate directory indexes")
            db.execute("UPDATE projects SET head=%s,generation=generation+1 WHERE id=%s", (revision, project["id"]))


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def coverage(c, project):
    if project["remote"] == "@environment":
        return c.execute(
            "SELECT coalesce(max(seq),0) AS n FROM events WHERE org=%s",
            (project["org"],),
        ).fetchone()["n"]
    return c.execute(
        "SELECT coalesce(max(seq),0) AS n FROM event_projects WHERE project=%s",
        (project["id"],),
    ).fetchone()["n"]


def pending_trace_stats(c, project):
    watermark = int(project["cursor"] or 0)
    current_run = project.get("current_run")
    if current_run:
        ready = c.execute(
            "SELECT end_seq FROM runs WHERE id=%s AND status='ready'",
            (current_run,),
        ).fetchone()
        if ready and ready["end_seq"] is not None:
            watermark = max(watermark, int(ready["end_seq"]))
    if project["remote"] == "@environment":
        row = c.execute(
            """SELECT count(*) AS events, count(DISTINCT session_id) AS sessions
               FROM events WHERE org=%s AND seq>%s""",
            (project["org"], watermark),
        ).fetchone()
    else:
        row = c.execute(
            """SELECT count(*) AS events, count(DISTINCT e.session_id) AS sessions
               FROM events e JOIN event_projects ep ON ep.seq=e.seq
               WHERE ep.project=%s AND e.seq>%s""",
            (project["id"], watermark),
        ).fetchone()
    return {"events": int(row["events"]), "sessions": int(row["sessions"])}
