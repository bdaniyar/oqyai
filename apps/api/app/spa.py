"""Serve the built PWA from the same origin as the API.

- SPA routes (/, /learn, /progress) return index.html; nothing else falls back to it.
- Missing static files and unknown /api paths return 404, never HTML.
- /index.html, /sw.js and other unhashed files must be revalidated; hashed /assets
  are immutable. API responses keep their own no-store headers.
"""

import mimetypes
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response

SPA_ROUTES = ("/", "/learn", "/progress")
REVALIDATE = "no-cache"
IMMUTABLE = "public, max-age=31536000, immutable"
SECURITY_HEADERS = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin"}

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")


def _file(path: Path, cache_control: str) -> FileResponse:
    return FileResponse(path, headers={"Cache-Control": cache_control, **SECURITY_HEADERS})


def mount_spa(app: FastAPI, dist: Path) -> None:
    dist = dist.resolve()
    index = dist / "index.html"
    if not index.is_file():
        raise RuntimeError(f"Web build not found: {index}")

    async def spa_shell() -> FileResponse:
        return _file(index, REVALIDATE)

    for route in SPA_ROUTES:
        app.add_api_route(route, spa_shell, methods=["GET", "HEAD"], include_in_schema=False)

    async def static_file(request: Request, path: str) -> Response:
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        candidate = (dist / path).resolve()
        if not candidate.is_relative_to(dist) or not candidate.is_file():
            return PlainTextResponse("Not Found", status_code=404, headers=SECURITY_HEADERS)
        hashed = candidate.is_relative_to(dist / "assets")
        return _file(candidate, IMMUTABLE if hashed else REVALIDATE)

    # Registered last, after every API route.
    app.add_api_route("/{path:path}", static_file, methods=["GET", "HEAD"], include_in_schema=False)
