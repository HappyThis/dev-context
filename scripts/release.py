"""Build GitHub Release assets. Nothing in this module creates or publishes a release."""

import argparse
import base64
import json
import os
from pathlib import Path
import shutil
import sys
import tomllib
from zipfile import ZipFile, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server.releases import TAG

PLUGIN = ROOT / "integrations/codex"
DESKTOP = ROOT / "apps/desktop"
TARGETS = {
    "windows-x86_64": ".exe",
    "darwin-x86_64": ".app.tar.gz",
    "darwin-aarch64": ".app.tar.gz",
}
REPO = "HappyThis/dev-context"


def validate(tag):
    match = TAG.fullmatch(tag)
    if not match:
        raise ValueError("Expected client-vX.Y.Z or plugin-vX.Y.Z")
    product, version = match.groups()
    config = json.loads((DESKTOP / "tauri.conf.json").read_bytes())
    public_key = os.getenv("DEVCONTEXT_UPDATE_PUBLIC_KEY")
    if public_key is not None and public_key != config["plugins"]["updater"]["pubkey"]:
        raise ValueError("Update key differs from the key pinned in the desktop app")
    if product == "plugin":
        info = json.loads((PLUGIN / ".codex-plugin/plugin.json").read_bytes())
        if info["name"] != "devcontext" or info["version"] != version:
            raise ValueError("Plugin manifest/tag mismatch")
    else:
        versions = [config["version"]]
        for path in [DESKTOP, ROOT / "apps/gateway"]:
            versions.append(tomllib.loads((path / "Cargo.toml").read_text())["package"]["version"])
        if set(versions) != {version}:
            raise ValueError("Client, gateway and tag versions must agree")
    return product, version


def package_plugin(out):
    names = [".codex-plugin/plugin.json", ".mcp.json", "hooks/hooks.json"]
    names.extend(sorted(p.relative_to(PLUGIN).as_posix() for p in (PLUGIN / "skills").rglob("*.md")))
    if not any(name.endswith("/SKILL.md") for name in names):
        raise ValueError("No plugin skills")
    with ZipFile(out / "devcontext.zip", "w", ZIP_STORED) as archive:
        for name in names:
            path = PLUGIN / name
            if not path.resolve().is_relative_to(PLUGIN.resolve()) or path.is_symlink():
                raise ValueError(f"Invalid plugin file {name}")
            if name.endswith(".json"):
                json.loads(path.read_bytes())
            archive.write(path, name)


def collect(out, target):
    bundle = DESKTOP / "target/release/bundle"
    suffix = TARGETS[target]
    (package,) = bundle.glob(("nsis/*" if suffix == ".exe" else "macos/*") + suffix)
    name = "devcontext-" + target + suffix
    shutil.copyfile(package, out / name)
    shutil.copyfile(str(package) + ".sig", out / (name + ".sig"))


def check_signature(path, version):
    value = path.read_text(encoding="utf-8").strip()
    comment = base64.b64decode(value, validate=True).decode().splitlines()[2]
    if f"version:{version}" not in comment.split("\t"):
        raise ValueError(f"Missing signed version in {path}")
    return value


def finish(out, product, version):
    if product == "plugin":
        check_signature(out / "devcontext.zip.sig", version)
        return
    platforms = {}
    for target, suffix in TARGETS.items():
        name = "devcontext-" + target + suffix
        if not (out / name).stat().st_size:
            raise ValueError(name)
        platforms[target] = {
            "signature": check_signature(out / (name + ".sig"), version),
            "url": f"https://github.com/{REPO}/releases/download/client-v{version}/{name}",
        }
    (out / "latest.json").write_text(json.dumps({"version": version, "platforms": platforms}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["validate", "plugin", "collect", "finish"])
    parser.add_argument("--target", choices=TARGETS)
    args = parser.parse_args()
    product, version = validate(os.environ["GITHUB_REF_NAME"])
    out = ROOT / "dist/release"
    out.mkdir(parents=True, exist_ok=True)
    if args.action == "plugin":
        package_plugin(out)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            print(f"version={version}", file=f)
    elif args.action == "collect":
        collect(out, args.target)
    elif args.action == "finish":
        finish(out, product, version)
