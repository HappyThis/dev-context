"""Build this host's Gateway sidecar, then package the Tauri desktop app."""

import argparse
import os
from pathlib import Path
import platform
import shutil
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--debug", action="store_true")
args = parser.parse_args()
# Only the final Tauri packaging step needs the signing credentials.
signing = {
    name: os.environ.pop(name)
    for name in ("TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD")
    if name in os.environ
}
if not args.debug and signing and not signing.get("TAURI_SIGNING_PRIVATE_KEY"):
    parser.error("TAURI_SIGNING_PRIVATE_KEY must be set for a signed build")
root = Path(__file__).resolve().parent.parent
system = platform.system()
if system not in ("Darwin", "Windows"):
    parser.error("Desktop packages target macOS and Windows")
suffix = ".exe" if system == "Windows" else ""
host = next(
    line.split(": ", 1)[1]
    for line in subprocess.check_output(["rustc", "-vV"], text=True).splitlines()
    if line.startswith("host:")
)
gateway = root / "apps/gateway"
desktop = root / "apps/desktop"
frontend = root / "frontend"
profile = "debug" if args.debug else "release"
npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
if not npm:
    parser.error("Install Node.js and npm to build the Gateway frontend")
if not (frontend / "node_modules").exists():
    subprocess.run([npm, "ci"], cwd=frontend, check=True)
subprocess.run([npm, "run", "build:gateway"], cwd=frontend, check=True)
subprocess.run(
    ["cargo", "build", "--locked"] + ([] if args.debug else ["--release"]),
    cwd=gateway,
    check=True,
)
sidecar = desktop / "binaries" / ("devcontext-gateway-" + host + suffix)
sidecar.parent.mkdir(exist_ok=True)
shutil.copy2(gateway / "target" / profile / ("devcontext-gateway" + suffix), sidecar)
npx = shutil.which("npx.cmd" if os.name == "nt" else "npx")
if not npx:
    parser.error("Install Node.js and npx for the Tauri build")
cmd = [
    npx,
    "--yes",
    "--package=@tauri-apps/cli@2.13.0",
    "tauri",
    "build",
    "--bundles",
    "nsis" if system == "Windows" else "app",
]
if args.debug:
    cmd.append("--debug")
    signing.clear()
elif signing:
    cmd.extend(["--config", "tauri.signed.conf.json"])
subprocess.run(cmd, cwd=desktop, check=True, env={**os.environ, **signing})
