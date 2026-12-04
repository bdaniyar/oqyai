# OqyAI Backend Core

Run the commands below from the repository root. The Compose service exposes local PostgreSQL on loopback port 55432. The connection string uses development-only defaults from `.env.example`.

```sh
docker compose up -d --wait db
export DATABASE_URL=postgresql+asyncpg://oqyai:oqyai@127.0.0.1:55432/oqyai
uv sync --project apps/api --locked
uv run --project apps/api --locked alembic -c apps/api/alembic.ini upgrade head
uv run --locked --directory apps/api python -m app.packs
uv run --project apps/api --locked uvicorn app.main:app --app-dir apps/api --port 8000
```

The seed command publishes the canonical RU pack. Running it again on the same database reports `Already published reading-ru-demo version 1.` To publish a reviewed JSON pack, pass `--file /path/to/pack.json` to the seed command. Changed content requires a new version. Publication checks run before insertion, including the 128 KiB serialized UTF-8 limit and practice for all three skills. The engine-only fixture is unsuitable for publication. Review the content before importing it.

## Production entrypoint and same-origin PWA

`python -m app.serve` (run from `apps/api`) normalizes `DATABASE_URL` (`postgres://`, `postgresql://` and `sslmode` become asyncpg form), waits for the database, runs `alembic upgrade head`, publishes the canonical RU pack plus any reviewed files in `OQYAI_SEED_PACKS` (idempotent), then starts one uvicorn worker with `--proxy-headers` and `FORWARDED_ALLOW_IPS`. When `OQYAI_WEB_DIST` points at a real-mode web build, the app serves `/`, `/learn` and `/progress` as the SPA shell with `Cache-Control: no-cache`, hashed `/assets/*` as immutable, `/sw.js` and other unhashed files with revalidation, and returns 404 (never HTML) for missing files and unknown `/api` paths. Kazakh packs pass a human-review gate first (`app/review_gate.py`, also applied by `python -m app.packs`): a missing, unreadable, pending or partial review manifest, a missing reviewer or date, any unchecked item, a task list that differs from the pack, or changed pack/dictionary bytes blocks publication. The rules match the frontend build gate and both are tested against `content/review-gate-vectors.v1.json`. The [Dockerfile](../../Dockerfile) and [deployment guide](../../docs/DEPLOY.md) use exactly this entrypoint.

## Pack and guest API

```sh
curl -fsS http://127.0.0.1:8000/healthz
curl -fsS http://127.0.0.1:8000/readyz
curl -fsS 'http://127.0.0.1:8000/api/v1/demo/pack?language=ru'
curl -i -X POST http://127.0.0.1:8000/api/v1/guest \
  -H 'Content-Type: application/json' \
  -d '{"pack_id":"reading-ru-demo","pack_version":1}'
```

- Liveness returns `200 {"status":"ok"}`. Readiness returns `200 {"status":"ready"}` after the database and a published RU pack are available.
- Pack returns `200` with the [canonical RU fixture](../../contracts/fixtures/packs/reading-ru-demo.v1.json). The server picks the highest published version for the requested language, breaking ties by ascending pack ID.
- Guest returns `201` with `Cache-Control: no-store`. The returned token is valid for seven days and bound to the exact pack version. Store it securely and avoid logging it. The database stores its SHA-256 hash. Sample shape with the token redacted:

```json
{
  "guest_id": "b966c0e0-5853-40cc-a2fb-d4ca3b150e62",
  "access_token": "<redacted>",
  "expires_at": "2026-12-02T16:28:41Z"
}
```

An unavailable pack returns `404 {"error":{"code":"pack_unavailable"}}`. A missing or invalid language or body returns `422 {"error":{"code":"validation_error"}}`. The [frozen OpenAPI document](../../contracts/openapi.yaml) defines the HTTP contract. The local frontend can use a same-origin proxy to this service.

## Sync API

Set `OQYAI_GUEST_TOKEN` to the token returned by guest creation. The first attempt for a fresh guest in the demo pack can be submitted with:

```sh
curl -fsS -X POST http://127.0.0.1:8000/api/v1/sync \
  -H "Authorization: Bearer ${OQYAI_GUEST_TOKEN}" \
  -H 'Content-Type: application/json' \
  -d '{"events":[{"attempt_id":"a0983861-c987-4207-a8fd-637347ef1231","sequence":1,"pack_id":"reading-ru-demo","pack_version":1,"task_id":"d-01","selected_option_id":"o-b","hint_used":false}]}'
```

```json
{
  "acknowledgements": [
    {"attempt_id": "a0983861-c987-4207-a8fd-637347ef1231", "status": "accepted"}
  ],
  "last_sequence": 1
}
```

An exact replay returns `duplicate` and leaves the committed progress as it was. Reusing the attempt ID with a changed field returns a `409` with `error.code=sync_conflict` and `details.reason=attempt_id_reused`. The server reports the first sequence expected before the rolled-back batch. The [shared sync fixtures](../../contracts/fixtures/sync/) contain the exact response examples for repair and retry.

### Runtime limits

- Sync accepts 1–25 events with strictly increasing sequence numbers and a JSON body of at most 64 KiB. Guest creation uses the same buffering limit and returns `422` for invalid bodies. Sync sends `413` when its stream exceeds the limit.
- Guest creation and authenticated-header sync requests are limited to 60 and 120 per remote address per minute respectively, per application worker. Limits return `429` with `Retry-After`. Each worker tracks at most 4,096 addresses per endpoint per window, in memory. A proxy deployment should configure trusted forwarding explicitly.
- PostgreSQL serializes sync by guest row. The engine replays the guest's committed attempt history, bounded by the tasks in one pack, and stores attempts, skill progress and the sequence watermark in one commit. `/readyz` checks storage and the required RU pack. Connection or query failure returns `503 temporarily_unavailable`.

## Tests

```sh
uv run --project apps/api --locked pytest apps/api/tests
TEST_DATABASE_URL=postgresql+asyncpg://oqyai:oqyai@127.0.0.1:55432/oqyai \
  uv run --project apps/api --locked pytest apps/api/integration_tests
```

The integration suite requires a reachable PostgreSQL server and a test role with `CREATEDB`. It creates and migrates disposable databases with generated names, then drops only those databases. An explicit integration run fails if `TEST_DATABASE_URL` is missing. The Backend Core workflow runs the suite on PostgreSQL 16 independently of the Foundation checks.
