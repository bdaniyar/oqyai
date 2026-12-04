# syntax=docker/dockerfile:1.7
# OqyAI single-origin image: FastAPI serves /api, health checks and the PWA.

# ---- 1. Production PWA build (real API only, never mock) ----
FROM node:22.12.0-bookworm-slim AS web
WORKDIR /src
COPY contracts contracts
COPY content/reviews content/reviews
COPY content/packs content/packs
# Type-checked by `npm run build` (tests import the shared review-gate vectors).
COPY content/review-gate-vectors.v1.json content/review-gate-vectors.v1.json
COPY apps/web/package.json apps/web/package-lock.json apps/web/
RUN npm ci --prefix apps/web --no-audit --no-fund
COPY apps/web apps/web
# Release: real API only; the unreviewed KK preview is never enabled.
ENV VITE_API_MODE=real \
    VITE_KK_PREVIEW=0
RUN npm run build --prefix apps/web \
 && if ls apps/web/dist/assets/mock-client-* >/dev/null 2>&1; then echo "mock chunk in real build" >&2; exit 1; fi

# ---- 2. Runtime ----
FROM python:3.12-slim-bookworm AS app
COPY --from=ghcr.io/astral-sh/uv:0.11.24 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1
WORKDIR /app
COPY apps/api/pyproject.toml apps/api/uv.lock apps/api/
RUN uv sync --project apps/api --locked --no-dev --no-install-project
COPY contracts contracts
COPY content/packs content/packs
COPY content/reviews content/reviews
COPY apps/api apps/api
# The Kazakh review is bound to these bytes; the backend gate verifies them at seed time.
COPY apps/web/src/i18n/kk.ts apps/web/src/i18n/kk.ts
COPY --from=web /src/apps/web/dist apps/web/dist

RUN useradd --system --uid 10001 --no-create-home oqyai
USER 10001
ENV OQYAI_WEB_DIST=/app/apps/web/dist \
    PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=4s --start-period=60s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/healthz', timeout=3)"
WORKDIR /app/apps/api
# Waits for PostgreSQL, migrates, seeds the reviewed RU pack (idempotent), then starts uvicorn.
CMD ["python", "-m", "app.serve"]
