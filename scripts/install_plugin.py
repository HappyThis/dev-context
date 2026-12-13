"""Install the local plugin with the same Gateway installer used for signed updates."""

import argparse
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--binary", type=Path, required=True)
parser.add_argument("--gateway-home", type=Path, help="Use the running Gateway data directory")
args = parser.parse_args()
env = os.environ.copy()
if args.gateway_home:
    env["DEVCONTEXT_GATEWAY_HOME"] = str(args.gateway_home.expanduser().resolve())
source = Path(__file__).resolve().parents[1] / "integrations/codex"
subprocess.run([str(args.binary.expanduser().resolve(strict=True)), "install-plugin", str(source)],
               env=env, check=True)
print("Restart Codex and review changed plugin Hooks in /hooks.")
