"""Read published releases once per server, without storing or proxying packages."""

import json
import re
import threading
import time
from urllib.request import Request, urlopen

VERSION = r"(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})"
TAG = re.compile(rf"(client|plugin)-v({VERSION})")
API = "https://api.github.com/repos/HappyThis/dev-context/releases"
_lock = threading.Lock()
_cache = {"client": None, "plugin": None, "stale": True}
_deadline = 0.0


def releases():
    for page in range(1, 11):
        req = Request(f"{API}?per_page=100&page={page}", headers={"User-Agent": "DevContext"})
        with urlopen(req, timeout=4) as response:
            batch = json.load(response)
        if not isinstance(batch, list):
            raise ValueError("Invalid GitHub response")
        yield from batch
        if len(batch) < 100:
            break


def latest(rows):
    result = {"client": None, "plugin": None, "stale": False}
    versions = {}
    for row in rows:
        tag = TAG.fullmatch(row.get("tag_name", ""))
        if not tag or row.get("draft") or row.get("prerelease"):
            continue
        product, version = tag.groups()
        rank = tuple(map(int, version.split(".")))
        assets = {a["name"]: a["size"] for a in row["assets"] if a.get("state") == "uploaded"}
        required = ({"latest.json"} if product == "client"
                    else {"devcontext.zip", "devcontext.zip.sig"})
        if rank <= versions.get(product, ()) or not required.issubset(assets):
            continue
        versions[product] = rank
        result[product] = {
            "version": version,
            "notes": (row.get("body") or "")[:4000],
            "published": row.get("published_at"),
            "sizes": {name: size for name, size in assets.items()
                      if name.endswith((".exe", ".tar.gz", ".zip"))},
        }
    return result


def catalog():
    global _cache, _deadline
    with _lock:
        if time.monotonic() >= _deadline:
            try:
                _cache = latest(releases())
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                _cache = {**_cache, "stale": True}
            _deadline = time.monotonic() + (60 if _cache["stale"] else 300)
        return _cache
