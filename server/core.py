import hashlib
import os
import re
import subprocess
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(
    os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev")
).resolve()

KNOWLEDGE_CATEGORIES = ("domain", "decisions", "external", "runtime")
KNOWLEDGE_CATEGORY_LABELS = {
    "domain": "业务与产品口径",
    "decisions": "架构与取舍",
    "external": "外部依赖与契约",
    "runtime": "环境与发布运维",
}
ARCHIVE_PREFIX = "archive/"
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,80}$")
SLUG_MD_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,80}\.md$")
SHARED_REMOTE_RE = re.compile(r"^@[a-z0-9][a-z0-9_-]{1,60}$")
MAX_DESCRIPTION_CHARS = 500
MIN_KNOWLEDGE_BYTES = 32 * 1024
MAX_KNOWLEDGE_BYTES = 256 * 1024
DEFAULT_KNOWLEDGE_BYTES = 64 * 1024
ACTIVE_RUN_STATUSES = ("queued", "running", "ready", "applying", "apply_failed")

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


def analysis_failure_message(message, status=None):
    """Convert provider diagnostics into safe, actionable text for project reviewers."""
    text = str(message).lower()
    if any(term in text for term in ("no credits remaining", "insufficient_quota", "exceeded your current quota", "模型服务额度不足")):
        return "模型服务额度不足，请联系平台管理员补充额度。"
    if status in (401, 403) or "模型服务授权失败" in text:
        return "模型服务授权失败，请联系平台管理员检查服务端配置。"
    if status == 429 or "模型服务繁忙" in text:
        return "模型服务繁忙，请稍后重试。"
    if "timeout" in text or "超时" in text:
        return "模型响应超时，请稍后重试。"
    return "本次分析未能完成，请稍后重试。若仍然失败，请联系平台管理员检查服务日志。"


def knowledge_limit():
    return int(os.getenv("DEVCONTEXT_KNOWLEDGE_BYTES") or DEFAULT_KNOWLEDGE_BYTES)


def project_knowledge_limit(db, project: dict) -> int | None:
    if is_global_remote(project.get("remote", "")) or project.get("kind") == "shared":
        return None
    env_override = os.getenv("DEVCONTEXT_KNOWLEDGE_BYTES")
    if env_override:
        return int(env_override)
    if project.get("byte_limit") is not None:
        return int(project["byte_limit"])
    row = db.execute(
        "SELECT default_knowledge_bytes FROM orgs WHERE id=%s", (project["org"],)
    ).fetchone()
    if row and row["default_knowledge_bytes"] is not None:
        return int(row["default_knowledge_bytes"])
    return DEFAULT_KNOWLEDGE_BYTES


def knowledge_bytes(docs):
    return sum(len(text.encode("utf-8")) for text in docs.values() if text is not None)


def is_global_remote(remote: str) -> bool:
    return isinstance(remote, str) and remote.startswith("@")


def valid_shared_remote(remote: str) -> bool:
    return isinstance(remote, str) and bool(SHARED_REMOTE_RE.fullmatch(remote))


def is_archive_path(path: str) -> bool:
    return isinstance(path, str) and path.startswith(ARCHIVE_PREFIX)


def to_archive_path(active_path: str) -> str:
    return f"{ARCHIVE_PREFIX}{active_path}"


def from_archive_path(archive_path: str) -> str:
    return archive_path.removeprefix(ARCHIVE_PREFIX)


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
    """Validate any safe repository-relative Markdown path."""
    if not isinstance(path, str) or not path or len(path) >= 350:
        return False
    p = PurePosixPath(path)
    return (
        not p.is_absolute()
        and str(p) == path
        and p.suffix == ".md"
        and all(re.fullmatch(r"[A-Za-z0-9_-]+", x) for x in p.parts[:-1])
        and not p.name.startswith(".")
        and not any(ord(c) < 32 or c in "\\:" for c in path)
    )


def valid_project_active_path(path: str) -> bool:
    """Enforce project active knowledge: ^(domain|decisions|external|runtime)/<slug>.md$."""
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
    return bool(SLUG_MD_RE.fullmatch(filename))


def valid_project_archive_path(path: str) -> bool:
    """Enforce project archive knowledge: ^archive/(domain|decisions|external|runtime)/<slug>.md$."""
    if not is_archive_path(path):
        return False
    return valid_project_active_path(from_archive_path(path))


def valid_global_path(path: str) -> bool:
    """Global library allows arbitrary directory depth, but every segment & filename must be lowercase English slug."""
    if not valid_path(path):
        return False
    p = PurePosixPath(path)
    if not p.parts or p.name == "index.md":
        return False
    if any(not SLUG_RE.fullmatch(seg) for seg in p.parts[:-1]):
        return False
    return bool(SLUG_MD_RE.fullmatch(p.name))


def valid_knowledge_path(path: str, *, is_global: bool = False, allow_archive: bool = False) -> bool:
    if is_global:
        return valid_global_path(path)
    if valid_project_active_path(path):
        return True
    if allow_archive and valid_project_archive_path(path):
        return True
    return False


def _unquote_yaml_scalar(raw: str) -> str:
    val = raw.strip()
    if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
        inner = val[1:-1]
        return (
            inner.replace('\\"', '"')
            .replace("\\n", "\n")
            .replace("\\t", "\t")
            .replace("\\\\", "\\")
        )
    if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
        return val[1:-1].replace("''", "'")
    return val


def parse_frontmatter(markdown: str) -> dict:
    """Parse strict YAML Frontmatter from Markdown. Raises ValueError on invalid format."""
    if not isinstance(markdown, str):
        raise ValueError("文档内容必须是字符串")
    normalized = markdown.replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        raise ValueError("文档顶部必须包含合法的 YAML Frontmatter（以 `---` 开头）")
    lines = normalized.split("\n")
    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        raise ValueError("YAML Frontmatter 缺少结束分隔线 `---`")

    fm_lines = lines[1:end_idx]
    fields: dict[str, str] = {}
    i = 0
    while i < len(fm_lines):
        line = fm_lines[i]
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            i += 1
            continue
        if line[0].isspace():
            raise ValueError(f"YAML Frontmatter 缩进错误：{line!r}")
        if ":" not in line:
            raise ValueError(f"YAML Frontmatter 语法无效：{line!r}")
        key, rest = line.split(":", 1)
        key = key.strip()
        if not key or not re.fullmatch(r"[A-Za-z0-9_-]+", key):
            raise ValueError(f"YAML Frontmatter 键名非法：{key!r}")
        rest_stripped = rest.strip()
        if rest_stripped in {"|", ">", "|-", ">-", "|+", ">+"}:
            block_style = rest_stripped[0]
            block_lines = []
            i += 1
            indent = None
            while i < len(fm_lines):
                sub = fm_lines[i]
                if not sub.strip():
                    block_lines.append("")
                    i += 1
                    continue
                leading = len(sub) - len(sub.lstrip(" "))
                if leading == 0:
                    break
                if indent is None:
                    indent = leading
                block_lines.append(sub[min(indent, leading):])
                i += 1
            if block_style == ">":
                value = " ".join(part.strip() for part in block_lines if part.strip())
            else:
                value = "\n".join(block_lines).strip()
            fields[key] = value
        else:
            fields[key] = _unquote_yaml_scalar(rest)
            i += 1

    body = "\n".join(lines[end_idx + 1:]).lstrip("\n")
    return {"fields": fields, "body": body}


def _extract_h1(body: str, fallback: str) -> str:
    match = re.search(r"(?m)^#\s+(.+)$", body or "")
    if match and match.group(1).strip():
        return match.group(1).strip()
    return fallback


def validate_skill_markdown(markdown: str) -> dict:
    """Validate V2 flat Skill Markdown: Frontmatter (name + description) + non-empty body + no secrets."""
    parsed = parse_frontmatter(markdown)
    fields = parsed["fields"]
    body = parsed["body"]

    name = (fields.get("name") or "").strip()
    if not name or not SLUG_RE.fullmatch(name):
        raise ValueError(
            "YAML Frontmatter 的 `name` 必须为非空小写英文 slug（匹配 ^[a-z0-9][a-z0-9_-]{0,80}$）"
        )
    description = (fields.get("description") or "").strip()
    if not description:
        raise ValueError("YAML Frontmatter 的 `description` 不能为空，请写清主题范围与触发阅读场景")
    if len(description) > MAX_DESCRIPTION_CHARS:
        raise ValueError(
            f"YAML Frontmatter 的 `description` 不能超过 {MAX_DESCRIPTION_CHARS} 字符（当前 {len(description)} 字符）"
        )
    if not body.strip():
        raise ValueError("Frontmatter 之后的 Markdown 正文不能为空")
    secret_err = detect_secret(markdown)
    if secret_err:
        raise ValueError(secret_err)

    return {
        "name": name,
        "description": description,
        "body": body,
        "title": _extract_h1(body, name),
    }


def extract_doc_meta(path: str, markdown: str) -> dict:
    """Best-effort metadata extraction for reading/listing docs."""
    try:
        meta = validate_skill_markdown(markdown)
        name = meta["name"]
        description = meta["description"]
        title = meta["title"]
        body = meta["body"]
    except ValueError:
        stem = PurePosixPath(path).stem
        name = stem
        description = ""
        title = _extract_h1(markdown, stem)
        body = markdown
    p = PurePosixPath(path)
    if is_archive_path(path):
        rel = PurePosixPath(from_archive_path(path))
        category = rel.parts[0] if len(rel.parts) > 1 else ""
    else:
        category = p.parts[0] if len(p.parts) > 1 else ""
    return {
        "path": path,
        "name": name,
        "description": description,
        "title": title,
        "category": category,
        "bytes": len((markdown or "").encode("utf-8")),
        "body": body,
    }


def active_docs(docs: dict[str, str], *, is_global: bool = False) -> dict[str, str]:
    return {
        path: text
        for path, text in docs.items()
        if text is not None
        and (
            valid_global_path(path)
            if is_global
            else (not is_archive_path(path) and valid_project_active_path(path))
        )
    }


def archive_docs(docs: dict[str, str]) -> dict[str, str]:
    return {
        path: text
        for path, text in docs.items()
        if text is not None and valid_project_archive_path(path)
    }


def active_knowledge_bytes(docs: dict[str, str], *, is_global: bool = False) -> int:
    return knowledge_bytes(active_docs(docs, is_global=is_global))


def build_manifest(docs: dict[str, str], *, is_global: bool = False, pinned: set[str] | None = None) -> list[dict]:
    pinned = pinned or set()
    items = []
    for path, text in sorted(active_docs(docs, is_global=is_global).items()):
        meta = extract_doc_meta(path, text)
        entry = {
            "path": path,
            "name": meta["name"],
            "description": meta["description"],
            "title": meta["title"],
            "category": meta["category"],
            "bytes": meta["bytes"],
        }
        if not is_global:
            entry["pinned"] = path in pinned
        items.append(entry)
    return items


def format_session_manifest(entries: list[dict]) -> str:
    """Format active manifest entries (path, name, description) for SessionStart injection."""
    lines = []
    for item in entries:
        lines.append(f"- `{item['path']}` (`{item['name']}`): {item['description']}")
    return "\n".join(lines)


def search_archive_docs(
    docs: dict[str, str],
    archive_meta: dict[str, dict] | None = None,
    *,
    query: str = "",
    category: str | None = None,
    limit: int = 10,
) -> list[dict]:
    """Lightweight structured keyword + category search over project archive/ docs."""
    archive_meta = archive_meta or {}
    archived = archive_docs(docs)
    terms = [t for t in (query or "").casefold().split() if t]
    cap = max(1, min(50, int(limit or 10)))
    matches = []

    for path, text in sorted(archived.items()):
        meta = extract_doc_meta(path, text)
        if category and meta["category"] != category:
            continue
        info = archive_meta.get(path, {})
        reason = info.get("reason", "")
        haystack = "\n".join(
            [path, meta["name"], meta["title"], meta["description"], reason, meta["body"]]
        ).casefold()
        if terms and not all(term in haystack for term in terms):
            continue
        score = 0
        for term in terms:
            if term in meta["name"].casefold() or term in path.casefold():
                score += 4
            if term in meta["description"].casefold() or term in meta["title"].casefold():
                score += 3
            if term in reason.casefold():
                score += 2
            score += min(3, meta["body"].casefold().count(term))
        # Build concise snippet around first hit in body
        snippet = ""
        body_text = meta["body"].strip()
        if terms and body_text:
            body_cf = body_text.casefold()
            pos = min((body_cf.find(t) for t in terms if body_cf.find(t) >= 0), default=-1)
            if pos >= 0:
                start = max(0, pos - 120)
                end = min(len(body_text), pos + 240)
                prefix = "…" if start > 0 else ""
                suffix = "…" if end < len(body_text) else ""
                snippet = prefix + body_text[start:end].strip() + suffix
        if not snippet and body_text:
            snippet = body_text[:240].strip() + ("…" if len(body_text) > 240 else "")

        matches.append(
            {
                "path": path,
                "active_path": from_archive_path(path),
                "name": meta["name"],
                "title": meta["title"],
                "description": meta["description"],
                "category": meta["category"],
                "bytes": meta["bytes"],
                "archived_at": info.get("archived_at"),
                "reason": reason,
                "snippet": snippet,
                "_score": score,
            }
        )

    matches.sort(
        key=lambda item: (
            -item["_score"],
            -(item["archived_at"].timestamp() if hasattr(item.get("archived_at"), "timestamp") else 0),
            item["path"],
        )
    )
    results = []
    for item in matches[:cap]:
        item.pop("_score", None)
        results.append(item)
    return results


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


def commit_diff_files(project, revision: str) -> list[dict]:
    """Return structured file-level diffs (before/after) for a published Git commit."""
    if not revision or not re.fullmatch(r"[0-9a-f]{40}", revision):
        return []
    try:
        parents = git(project, "rev-list", "--parents", "-n1", revision).decode().strip().split()
    except subprocess.CalledProcessError:
        return []
    parent = parents[1] if len(parents) > 1 else ""
    before_files = files_at(project, parent) if parent else {}
    after_files = files_at(project, revision)
    all_paths = sorted(set(before_files) | set(after_files))
    diffs = []
    for path in all_paths:
        before = before_files.get(path)
        after = after_files.get(path)
        if before == after:
            continue
        if before is None:
            change = "added"
        elif after is None:
            change = "deleted"
        else:
            change = "modified"
        diffs.append(
            {
                "path": path,
                "change": change,
                "is_archive": is_archive_path(path),
                "before": before or "",
                "after": after or "",
            }
        )
    return diffs


def update_indexes(remote, docs, changes):
    """V2 removes index.md completely; return changes directly without generating index.md."""
    return dict(changes)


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


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def coverage(c, project):
    if is_global_remote(project["remote"]):
        return 0
    return c.execute(
        "SELECT coalesce(max(seq),0) AS n FROM event_projects WHERE project=%s",
        (project["id"],),
    ).fetchone()["n"]


def pending_trace_stats(c, project):
    if is_global_remote(project["remote"]):
        return {"events": 0, "sessions": 0}
    watermark = int(project["cursor"] or 0)
    current_run = project.get("current_run")
    if current_run:
        in_flight = c.execute(
            "SELECT end_seq FROM runs WHERE id=%s AND status IN ('ready','applying','apply_failed')",
            (current_run,),
        ).fetchone()
        if in_flight and in_flight["end_seq"] is not None:
            watermark = max(watermark, int(in_flight["end_seq"]))
    row = c.execute(
        """SELECT count(*) AS events, count(DISTINCT e.session_id) AS sessions
           FROM events e JOIN event_projects ep ON ep.seq=e.seq
           WHERE ep.project=%s AND e.seq>%s""",
        (project["id"], watermark),
    ).fetchone()
    return {"events": int(row["events"]), "sessions": int(row["sessions"])}
