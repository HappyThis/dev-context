FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep ca-certificates python3 && rm -rf /var/lib/apt/lists/* && npm install -g @openai/codex@0.166.0
COPY evidence_mcp.py /opt/devcontext/evidence_mcp.py
ENTRYPOINT ["codex"]
