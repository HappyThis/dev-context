FROM ghcr.io/astral-sh/uv:0.11.8 AS uv
FROM docker:26.1.3-cli AS docker-cli

FROM python:3.11-slim-bookworm AS backend
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
COPY pyproject.toml uv.lock ./
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv \
    uv sync --locked --no-dev --no-install-project
COPY server/ server/
COPY analysis/ analysis/

FROM backend AS worker
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["python", "-m", "server.worker"]

FROM backend AS api
COPY apps/gateway/ui/app-shell.css apps/gateway/ui/app-shell.css
CMD ["python", "-m", "uvicorn", "server.api:api", "--host", "0.0.0.0", "--port", "17865"]
