#!/usr/bin/env bash
# Real full-stack server for Playwright: fresh PostgreSQL database, real-mode
# production build, FastAPI serving API + PWA on one origin. No mock anywhere.
set -euo pipefail

: "${E2E_ADMIN_DATABASE_URL:?set E2E_ADMIN_DATABASE_URL, e.g. postgresql://oqyai:oqyai@127.0.0.1:55432/postgres}"
: "${E2E_DB_NAME:?}"
: "${E2E_PORT:=4176}"

web_dir="$(cd "$(dirname "$0")/../.." && pwd)"
repo_dir="$(cd "$web_dir/../.." && pwd)"
server_url="${E2E_ADMIN_DATABASE_URL%/*}"

# Isolated data per run.
psql "$E2E_ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -q \
  -c "DROP DATABASE IF EXISTS \"$E2E_DB_NAME\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$E2E_DB_NAME\""

# Production build exactly as deployed: explicit real mode.
(cd "$web_dir" && VITE_API_MODE=real VITE_KK_PREVIEW=0 npx vite build --outDir dist-e2e-fullstack --emptyOutDir >/dev/null)
if ls "$web_dir"/dist-e2e-fullstack/assets/mock-client-* >/dev/null 2>&1; then
  echo "mock chunk found in a real build" >&2
  exit 1
fi

cd "$repo_dir"
export DATABASE_URL="$server_url/$E2E_DB_NAME"
export OQYAI_SEED_PACKS="${OQYAI_SEED_PACKS-$repo_dir/content/packs/reading-ru-demo.v2.json,$repo_dir/content/packs/reading-kk-demo.v1.json}"
export OQYAI_WEB_DIST="$web_dir/dist-e2e-fullstack"
export PORT="$E2E_PORT"
export COACH_FREE_TIER_CONFIRMED=0
exec uv run --locked --directory apps/api python -m app.serve
