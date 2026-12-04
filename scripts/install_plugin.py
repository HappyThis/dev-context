"""Register the plugin locally after installing or building the Gateway binary."""

import argparse, json, os, shlex, shutil, subprocess
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--binary", type=Path, required=True)
parser.add_argument(
    "--gateway-home",
    type=Path,
    default=os.environ.get("DEVCONTEXT_GATEWAY_HOME"),
    help="Use the same local data directory as the running Gateway",
)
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
client_env = {}
if args.gateway_home:
    client_env["DEVCONTEXT_GATEWAY_HOME"] = str(args.gateway_home.expanduser().resolve())
if os.environ.get("DEVCONTEXT_PORT"):
    client_env["DEVCONTEXT_PORT"] = str(int(os.environ["DEVCONTEXT_PORT"]))
mcp = {"command": str(exe), "args": ["mcp"]}
if client_env:
    mcp["env"] = client_env
(plugin / ".mcp.json").write_text(
    json.dumps({"mcpServers": {"devcontext": mcp}}, indent=2)
)
hookfile = plugin / "hooks/hooks.json"
config = json.loads(hookfile.read_text())
command_args = [str(exe), "hook"]
if client_env:
    assignments = [f"{k}={v}" for k, v in client_env.items()]
    command_args = ["env", *assignments, *command_args]
command = shlex.join(command_args)


def powershell_literal(value):
    return "'" + value.replace("'", "''") + "'"


windows = "".join(f"$env:{k}={powershell_literal(v)}; " for k, v in client_env.items())
windows += "& " + powershell_literal(str(exe)) + " hook"
for groups in config["hooks"].values():
    for group in groups:
        for hook in group["hooks"]:
            hook["command"] = command
            hook["commandWindows"] = windows
hookfile.write_text(json.dumps(config, indent=2))
subprocess.run(["codex", "plugin", "marketplace", "add", str(market)], check=True)
subprocess.run(["codex", "plugin", "add", "devcontext@devcontext"], check=True)
print("Start a new Codex session and review the plugin Hooks in /hooks.")
