"""Read only the task snapshot prepared by the worker, in bounded pages."""

import json
import sys
from pathlib import Path

SOURCES = [
    "task.json",
    "events.json",
    "analysis-events.json",
    "libraries.json",
    "history.json",
    "developer-inputs.json",
    "conversation.json",
]
TOOL = {
    "name": "read_evidence",
    "description": "Page through an organization's frozen evidence snapshot. Filter rows by a substring if helpful.",
    "inputSchema": {
        "type": "object",
        "properties": {
            "source": {"type": "string", "enum": SOURCES},
            "query": {"type": "string"},
            "offset": {"type": "integer", "minimum": 0},
            "limit": {"type": "integer", "minimum": 1, "maximum": 25},
        },
        "required": ["source"],
    },
}


def read(args):
    source = args["source"]
    if source not in SOURCES:
        raise ValueError("unknown source")
    path = Path.cwd() / source
    data = json.loads(path.read_text()) if path.is_file() else []
    rows = data if isinstance(data, list) else [data]
    query = args.get("query", "").casefold()
    if query:
        rows = [
            r for r in rows if query in json.dumps(r, ensure_ascii=False).casefold()
        ]
    offset = max(0, int(args.get("offset", 0)))
    limit = max(1, min(25, int(args.get("limit", 5))))
    return {"total": len(rows), "rows": rows[offset : offset + limit]}


def serve():
    for line in sys.stdin:
        req = json.loads(line)
        if "id" not in req:
            continue
        method = req.get("method")
        if method == "initialize":
            result = {
                "protocolVersion": req.get("params", {}).get(
                    "protocolVersion", "2025-03-26"
                ),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "devcontext-evidence", "version": "0.1.0"},
            }
        elif method == "tools/list":
            result = {"tools": [TOOL]}
        elif method == "tools/call" and req["params"]["name"] == TOOL["name"]:
            try:
                result = {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(
                                read(req["params"]["arguments"]), ensure_ascii=False
                            ),
                        }
                    ]
                }
            except (KeyError, TypeError, ValueError) as e:
                result = {
                    "isError": True,
                    "content": [{"type": "text", "text": str(e)}],
                }
        elif method == "ping":
            result = {}
        else:
            print(
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": req["id"],
                        "error": {"code": -32601, "message": "Unknown method"},
                    }
                ),
                flush=True,
            )
            continue
        print(
            json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": result}),
            flush=True,
        )


if __name__ == "__main__":
    serve()
