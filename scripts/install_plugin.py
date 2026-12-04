"""Register the plugin locally after installing or building the Gateway binary."""

import argparse, json, os, shlex, shutil, subprocess
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--binary", type=Path, required=True)
args = parser.parse_args()
exe = args.binary.expanduser().resolve(strict=True)
root = Path(__file__).resolve().parent.parent
market = (
    Path(os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev"))
    / "marketplace"
)
plugin = market / "integrations/codex"
shutil.copytree(root / "integrations/codex", plugin, dirs_exist_ok=True)
shutil.copytree(root / ".agents", market / ".agents", dirs_exist_ok=True)
(plugin / ".mcp.json").write_text(
    json.dumps(
        {"mcpServers": {"devcontext": {"command": str(exe), "args": ["mcp"]}}}, indent=2
    )
)
hookfile = plugin / "hooks/hooks.json"
config = json.loads(hookfile.read_text())
for groups in config["hooks"].values():
    for group in groups:
        for hook in group["hooks"]:
            hook["command"] = shlex.quote(str(exe)) + " hook"
            hook["commandWindows"] = "& " + "'" + str(exe).replace("'", "''") + "' hook"
hookfile.write_text(json.dumps(config, indent=2))
subprocess.run(["codex", "plugin", "marketplace", "add", str(market)], check=True)
subprocess.run(["codex", "plugin", "add", "devcontext@devcontext"], check=True)
print("Start a new Codex session and review the plugin Hooks in /hooks.")
