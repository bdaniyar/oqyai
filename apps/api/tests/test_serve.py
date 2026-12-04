import pytest

from app.serve import normalize_database_url, seed_files, uvicorn_args


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("postgres://u:p@host:5432/db", "postgresql+asyncpg://u:p@host:5432/db"),
        ("postgresql://u:p@host/db", "postgresql+asyncpg://u:p@host/db"),
        ("postgresql+asyncpg://u:p@127.0.0.1:55432/oqyai", "postgresql+asyncpg://u:p@127.0.0.1:55432/oqyai"),
        (
            "postgresql://u:p@ep-x.neon.tech/db?sslmode=require&channel_binding=require",
            "postgresql+asyncpg://u:p@ep-x.neon.tech/db?ssl=require",
        ),
        ("  postgres://u:p@h/db?application_name=oqyai ", "postgresql+asyncpg://u:p@h/db?application_name=oqyai"),
    ],
)
def test_normalizes_provider_urls_for_asyncpg(raw, expected):
    assert normalize_database_url(raw) == expected


@pytest.mark.parametrize("raw", ["mysql://u:p@h/db", "sqlite:///x.db", "postgresql://u:p@h/db?sslmode=bogus"])
def test_rejects_non_postgres_urls(raw):
    with pytest.raises(ValueError):
        normalize_database_url(raw)


def test_seed_files_start_with_the_canonical_pack(monkeypatch, tmp_path):
    extra = tmp_path / "reviewed.json"
    monkeypatch.setenv("OQYAI_SEED_PACKS", f" {extra} , ")
    files = seed_files()
    assert files[0].name == "reading-ru-demo.v1.json"
    assert files[1:] == [extra]


def test_uvicorn_trusts_only_configured_proxies(monkeypatch):
    monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)
    monkeypatch.setenv("PORT", "10000")
    args = uvicorn_args()
    assert args[args.index("--port") + 1] == "10000"
    assert args[args.index("--forwarded-allow-ips") + 1] == "127.0.0.1"
    assert "--proxy-headers" in args
    assert args[args.index("--workers") + 1] == "1"

