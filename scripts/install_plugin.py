"""Register the plugin locally after installing or building the Gateway binary."""

import argparse, json, os, shlex, shutil, subprocess, tempfile
from pathlib import Path


def check_gateway(exe):
    # The plugin's MCP tools are served by the binary, not the manifest.
    # Probe in a disposable home so installation cannot migrate a live queue.
    with tempfile.TemporaryDirectory() as home:
        result = subprocess.run(
            [str(exe), "mcp"],
            input='{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
            env={**os.environ, "DEVCONTEXT_GATEWAY_HOME": home},
            text=True,
            encoding="utf-8",
            stdout=subprocess.PIPE,
            check=True,
            timeout=15,
        )
    tools = {t["name"] for t in json.loads(result.stdout)["result"]["tools"]}
    missing = {"read_knowledge", "write_knowledge", "search_archive"} - tools
    if missing:
        raise SystemExit(
            f"Gateway lacks {', '.join(sorted(missing))}. Rebuild apps/gateway "
            "from this checkout before installing the plugin."
        )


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
check_gateway(exe)
codex = shutil.which("codex.exe" if os.name == "nt" else "codex") or shutil.which("codex")
if not codex:
    parser.error("Codex CLI was not found on PATH")
root = Path(__file__).resolve().parent.parent
market = (
    Path(os.environ.get("DEVCONTEXT_DATA", Path.home() / ".local/share/devcontext-dev"))
    / "marketplace"
)
plugin = market / "integrations/codex"
shutil.copytree(root / "integrations/codex", plugin, dirs_exist_ok=True)
manifest = market / ".agents/plugins/marketplace.json"
manifest.parent.mkdir(parents=True, exist_ok=True)
manifest.write_text(
    json.dumps(
        {
            "name": "devcontext",
            "interface": {"displayName": "DevContext"},
            "plugins": [
                {
                    "name": "devcontext",
                    "source": {"source": "local", "path": "./integrations/codex"},
                    "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
                    "category": "Developer Tools",
                }
            ],
        },
        indent=2,
    ) + "\n",
    encoding="utf-8",
)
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
subprocess.run([codex, "plugin", "marketplace", "add", str(market)], check=True)
subprocess.run([codex, "plugin", "add", "devcontext@devcontext"], check=True)
print("Start a new Codex session and review the plugin Hooks in /hooks.")
