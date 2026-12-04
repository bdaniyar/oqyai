import json
import math
import time
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from jsonschema import ValidationError
from starlette.requests import ClientDisconnect

from app.wire import validate_wire

ERROR_STATUS = {
    "guest_unauthorized": 401,
    "pack_unavailable": 404,
    "sync_conflict": 409,
    "payload_too_large": 413,
    "validation_error": 422,
    "rate_limited": 429,
    "temporarily_unavailable": 503,
}
NO_STORE = {"Cache-Control": "no-store"}
PRIVATE_PATHS = {"/api/v1/guest", "/api/v1/sync", "/api/v1/coach/recommendation"}
BODY_LIMIT = 64 * 1024


class ApiError(Exception):
    def __init__(
        self,
        code: str,
        *,
        details: dict[str, Any] | None = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.details = details
        self.retry_after = retry_after


async def api_error_response(request: Request, exc: ApiError) -> JSONResponse:
    error: dict[str, Any] = {"code": exc.code}
    if exc.details is not None:
        error["details"] = exc.details
    headers = dict(NO_STORE) if request.url.path in PRIVATE_PATHS else {}
    if exc.retry_after is not None:
        headers["Retry-After"] = str(exc.retry_after)
    return JSONResponse(
        {"error": error},
        status_code=ERROR_STATUS[exc.code],
        headers=headers,
    )


def _reject_json_constant(value: str) -> None:
    raise ValueError(f"Invalid JSON constant: {value}")


async def read_wire_body(
    request: Request,
    schema: str,
    *,
    oversize_error: str = "validation_error",
    body_limit: int = BODY_LIMIT,
) -> dict[str, Any]:
    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(body) + len(chunk) > body_limit:
                raise ApiError(oversize_error)
            body.extend(chunk)
        value = json.loads(body.decode("utf-8"), parse_constant=_reject_json_constant)
        validate_wire(schema, value)
    except (ValueError, ValidationError, RecursionError, ClientDisconnect):
        raise ApiError("validation_error") from None
    return value


class RateLimit:
    """One bounded fixed window, scoped to a worker and reset every minute."""

    def __init__(self, limit: int, *, max_keys: int = 4096) -> None:
        self.limit = limit
        self.max_keys = max_keys
        self.window = -1
        self.counts: dict[str, int] = {}

    def check(self, key: str) -> None:
        now = time.monotonic()
        window = int(now // 60)
        if self.window != window:
            self.window = window
            self.counts.clear()

        count = self.counts.get(key, 0)
        if count >= self.limit or (count == 0 and len(self.counts) >= self.max_keys):
            raise ApiError("rate_limited", retry_after=math.ceil((window + 1) * 60 - now))
        self.counts[key] = count + 1
