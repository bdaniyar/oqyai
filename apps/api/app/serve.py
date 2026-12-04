"""Production entrypoint: wait for PostgreSQL, migrate, seed reviewed packs, start uvicorn.

Single-instance deployments (free hosting tiers) run this once per start. Seeding
is idempotent: an identical published version is left untouched and changed
content under an existing version fails the start instead of overwriting it.

Environment:
  DATABASE_URL           postgres:// / postgresql:// / postgresql+asyncpg:// URL (required)
  PORT                   listen port (default 8000)
  OQYAI_WEB_DIST         built PWA directory served on the same origin
  OQYAI_SEED_PACKS       extra reviewed Pack JSON files, comma-separated
  FORWARDED_ALLOW_IPS    proxies trusted for X-Forwarded-For (default 127.0.0.1)
  OQYAI_DB_WAIT_SECONDS  how long to wait for the database (default 60)
"""

import asyncio
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

API_DIR = Path(__file__).resolve().parents[1]
SSL_MODES = {"require", "verify-ca", "verify-full", "prefer", "allow", "disable"}


def normalize_database_url(url: str) -> str:
    """Hosting providers hand out libpq URLs; SQLAlchemy asyncpg needs its own form."""
    parts = urlsplit(url.strip())
    scheme = parts.scheme
    if scheme in {"postgres", "postgresql", "postgresql+psycopg", "postgresql+psycopg2"}:
        scheme = "postgresql+asyncpg"
    if scheme != "postgresql+asyncpg":
        raise ValueError("DATABASE_URL must be a PostgreSQL URL")
    query = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        if key == "sslmode":
            if value not in SSL_MODES:
                raise ValueError("unsupported sslmode in DATABASE_URL")
            query.append(("ssl", value))
        elif key in {"channel_binding", "options", "target_session_attrs"}:
            continue  # libpq-only parameters asyncpg does not accept
        else:
            query.append((key, value))
    return urlunsplit((scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


async def _ping(url: str) -> None:
    from sqlalchemy import text

    from app.db.session import make_engine

    engine = make_engine(url)
    try:
        async with engine.connect() as connection:
            await connection.execute(text("SELECT 1"))
    finally:
        await engine.dispose()


def wait_for_database(url: str, timeout_s: float) -> None:
    deadline = time.monotonic() + timeout_s
    delay = 1.0
    while True:
        try:
            asyncio.run(_ping(url))
            return
        except Exception as error:  # noqa: BLE001 - report the class only, never the URL
            if time.monotonic() >= deadline:
                raise SystemExit(f"Database not reachable after {timeout_s:.0f}s ({type(error).__name__}).") from None
            print(f"Waiting for database ({type(error).__name__})…", flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 5.0)


def migrate() -> None:
    from alembic import command
    from alembic.config import Config

    command.upgrade(Config(str(API_DIR / "alembic.ini")), "head")


def seed(url: str, files: list[Path]) -> None:
    from app.packs import _seed

    for file in files:
        pack = json.loads(file.read_text(encoding="utf-8"))
        from app.review_gate import review_blocker

        blocker = review_blocker(file, pack)
        if blocker:
            raise SystemExit(f"Refusing to publish: {blocker}.")
        inserted = asyncio.run(_seed(url, pack))
        state = "Published" if inserted else "Already published"
        print(f"{state} {pack['pack_id']} version {pack['pack_version']}.", flush=True)


def seed_files() -> list[Path]:
    from app.packs import DEFAULT_PACK

    extra = [Path(item.strip()) for item in os.environ.get("OQYAI_SEED_PACKS", "").split(",") if item.strip()]
    return [DEFAULT_PACK, *extra]


def uvicorn_args() -> list[str]:
    args = [
        "uvicorn",
        "app.main:app",
        "--app-dir",
        str(API_DIR),
        "--host",
        "0.0.0.0",
        "--port",
        os.environ.get("PORT", "8000"),
        "--workers",
        "1",
        "--proxy-headers",
        "--forwarded-allow-ips",
        os.environ.get("FORWARDED_ALLOW_IPS", "127.0.0.1"),
        "--no-server-header",
    ]
    return args


def main() -> None:
    raw = os.environ.get("DATABASE_URL")
    if not raw:
        raise SystemExit("Set DATABASE_URL.")
    url = normalize_database_url(raw)
    os.environ["DATABASE_URL"] = url
    wait_for_database(url, float(os.environ.get("OQYAI_DB_WAIT_SECONDS", "60")))
    migrate()
    seed(url, seed_files())
    args = uvicorn_args()
    sys.stdout.flush()
    os.execvp(args[0], args)


if __name__ == "__main__":
    main()
