"""Start the local DevContext stack. Run: python3 dev.py up"""

import argparse
import os
import secrets
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(
    os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev")
).resolve()
DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
envfile = DATA / "dev.env"
if not envfile.exists():
    with os.fdopen(
        os.open(envfile, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w"
    ) as out:
        out.write(
            "POSTGRES_PASSWORD="
            + secrets.token_hex(24)
            + "\nDEVCONTEXT_ADMIN_PASSWORD="
            + secrets.token_urlsafe(24)
            + "\n"
        )
env = dict(os.environ, DEVCONTEXT_DATA=str(DATA))
for line in envfile.read_text().splitlines():
    key, value = line.split("=", 1)
    env.setdefault(key, value)
env.setdefault(
    "DATABASE_URL",
    "postgresql://devcontext:"
    + env["POSTGRES_PASSWORD"]
    + "@127.0.0.1:17866/devcontext",
)
compose = ["docker", "compose", "-p", "devcontext", "--env-file", str(envfile)]
gateway = (
    ROOT
    / "apps/gateway/target/debug"
    / ("devcontext-gateway.exe" if os.name == "nt" else "devcontext-gateway")
)
python = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def cmd(args):
    subprocess.run(args, env=env, cwd=ROOT, check=True)


def ready():
    for _ in range(100):
        try:
            with urllib.request.urlopen(
                "http://127.0.0.1:17865/openapi.json", timeout=1
            ) as r:
                if r.status == 200:
                    return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("API startup timed out")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["up", "test", "db-stop", "runner-image"])
    parser.add_argument(
        "--trusted-local-codex",
        action="store_true",
        help="Use developer Codex login for trusted local data only",
    )
    opts = parser.parse_args()
    if opts.command == "db-stop":
        return cmd(compose + ["stop", "db"])
    if opts.command == "runner-image":
        return cmd(
            [
                "docker",
                "build",
                "-t",
                "devcontext-codex:local",
                "-f",
                "server/Codex.Dockerfile",
                "server",
            ]
        )
    cmd(compose + ["up", "-d", "--wait", "db"])
    cmd(["uv", "sync", "--frozen"])
    cmd(["cargo", "build", "--locked", "--manifest-path", "apps/gateway/Cargo.toml"])
    if opts.command == "test":
        cmd(["cargo", "test", "--locked", "--manifest-path", "apps/gateway/Cargo.toml"])
        return cmd([str(python), "-m", "pytest", "-q"])
    if opts.trusted_local_codex:
        env["DEVCONTEXT_TRUSTED_LOCAL_RUNNER"] = "1"
    elif not env.get("CODEX_API_KEY"):
        parser.error(
            "Set CODEX_API_KEY for the container runner or use --trusted-local-codex with local test data"
        )
    children = []

    def launch(args):
        children.append(subprocess.Popen(args, cwd=ROOT, env=env))

    try:
        launch(
            [
                str(python),
                "-m",
                "uvicorn",
                "server.api:api",
                "--port",
                "17865",
                "--host",
                "127.0.0.1",
            ]
        )
        ready()
        launch([str(python), "-m", "server.worker"])
        launch([str(gateway), "serve"])
        print(
            "User: http://127.0.0.1:17865/user/\nAdmin: http://127.0.0.1:17865/admin/\nGateway: http://127.0.0.1:17867/\nAdmin credentials: admin@localhost in",
            envfile,
            flush=True,
        )
        while all(p.poll() is None for p in children):
            time.sleep(1)
        raise RuntimeError("A DevContext process exited")
    except KeyboardInterrupt:
        pass
    finally:
        for p in reversed(children):
            if p.poll() is None:
                p.terminate()
        for p in children:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()


if __name__ == "__main__":
    main()
