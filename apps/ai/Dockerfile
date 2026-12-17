FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS base
WORKDIR /app

# Install system git for GitPython and curl for container healthchecks
RUN apt-get update && apt-get install -y --no-install-recommends git curl \
    && rm -rf /var/lib/apt/lists/*

ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy

COPY apps/ai/pyproject.toml apps/ai/uv.lock apps/ai/README.md ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/ai/src ./src
RUN uv sync --frozen --no-dev

ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8000

CMD ["uvicorn", "src.web.app:app", "--host", "0.0.0.0", "--port", "8000"]
