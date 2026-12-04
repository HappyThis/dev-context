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


def connect():
    return psycopg.connect(os.environ.get("DATABASE_URL", ""), row_factory=dict_row)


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
