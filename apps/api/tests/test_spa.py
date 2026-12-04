from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import create_app

pytestmark = [pytest.mark.anyio, pytest.mark.parametrize("anyio_backend", ["asyncio"])]


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>OqyAI</title>", encoding="utf-8")
    (tmp_path / "sw.js").write_text("self.addEventListener('fetch', () => {});", encoding="utf-8")
    (tmp_path / "manifest.webmanifest").write_text("{}", encoding="utf-8")
    (tmp_path / "assets" / "index-abc123.js").write_text("console.log(1)", encoding="utf-8")
    (tmp_path.parent / "secret.txt").write_text("nope", encoding="utf-8")
    return tmp_path


def client(dist: Path | None) -> AsyncClient:
    app = create_app(database_url="", web_dist=str(dist) if dist else "")
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.mark.parametrize("route", ["/", "/learn", "/progress"])
async def test_spa_routes_return_the_shell_with_revalidation(dist, route, anyio_backend):
    async with client(dist) as http:
        response = await http.get(route)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-cache"
    assert "<title>OqyAI</title>" in response.text


async def test_hashed_assets_are_immutable_and_sw_revalidates(dist, anyio_backend):
    async with client(dist) as http:
        asset = await http.get("/assets/index-abc123.js")
        sw = await http.get("/sw.js")
        manifest = await http.get("/manifest.webmanifest")
        head = await http.head("/sw.js")
    assert asset.status_code == 200
    assert asset.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert asset.headers["content-type"].startswith("text/javascript")
    assert sw.headers["cache-control"] == "no-cache"
    assert sw.headers["content-type"].startswith("text/javascript")
    assert manifest.headers["content-type"].startswith("application/manifest+json")
    assert head.status_code == 200
    assert asset.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("path", ["/assets/missing-123.js", "/missing.png", "/learn/deeper", "/index.htm"])
async def test_missing_static_files_never_fall_back_to_html(dist, path, anyio_backend):
    async with client(dist) as http:
        response = await http.get(path)
    assert response.status_code == 404
    assert not response.headers["content-type"].startswith("text/html")


async def test_api_and_health_do_not_fall_back_to_html(dist, anyio_backend):
    async with client(dist) as http:
        unknown_api = await http.get("/api/v1/unknown")
        health = await http.get("/healthz")
    assert unknown_api.status_code == 404
    assert unknown_api.headers["content-type"].startswith("application/json")
    assert health.json() == {"status": "ok"}


async def test_path_traversal_is_rejected(dist, anyio_backend):
    async with client(dist) as http:
        response = await http.get("/assets/../../secret.txt")
        encoded = await http.get("/%2e%2e/secret.txt")
    assert response.status_code == 404
    assert encoded.status_code == 404


async def test_without_a_web_build_the_api_is_unchanged(anyio_backend):
    async with client(None) as http:
        root = await http.get("/")
        health = await http.get("/healthz")
    assert root.status_code == 404
    assert health.status_code == 200


def test_missing_build_fails_fast(tmp_path, anyio_backend):
    with pytest.raises(RuntimeError, match="Web build not found"):
        create_app(database_url="", web_dist=str(tmp_path / "nope"))
