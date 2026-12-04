"""Run development commands using credentials stored outside Git."""

import os
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
envfile = (
    Path(os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev"))
    / "dev.env"
)
for line in envfile.read_text().splitlines():
    key, value = line.split("=", 1)
    os.environ.setdefault(key, value)
os.environ.setdefault(
    "DATABASE_URL",
    "postgresql://devcontext:"
    + os.environ["POSTGRES_PASSWORD"]
    + "@127.0.0.1:17866/devcontext",
)
os.execvp(sys.argv[1], sys.argv[1:])
