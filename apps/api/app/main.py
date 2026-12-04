import logging
import os
import re
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from itertools import pairwise
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.coach import Coach
from app.coach import router as coach_router
from app.db.models import Guest, PackVersion
from app.db.session import make_engine
from app.http import NO_STORE, ApiError, RateLimit, api_error_response, read_wire_body
from app.packs import get_demo_pack
from app.spa import mount_spa
from app.sync import sync_attempts

logger = logging.getLogger(__name__)
router = APIRouter()
REQUIRED_LANGUAGE = "ru"
GUEST_TTL = timedelta(days=7)
BEARER_TOKEN = re.compile(r"(?i:Bearer) +([A-Za-z0-9_-]{43})")


class Health(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["ok"]


class Ready(BaseModel):
    status: Literal["ready"]


class GuestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    guest_id: UUID
    access_token: str
    expires_at: datetime


@asynccontextmanager
async def database(request: Request) -> AsyncIterator[AsyncSession]:
    factory = request.app.state.session_factory
    if factory is None:
        raise ApiError("temporarily_unavailable")
    try:
        async with factory() as session:
            yield session
    except (SQLAlchemyError, OSError, TimeoutError):
        raise ApiError("temporarily_unavailable") from None


def client_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def token_digest(token: str) -> bytes:
    return sha256(token.encode("ascii")).digest()


@router.get("/healthz")
def health() -> Health:
    return Health(status="ok")


@router.get("/readyz")
async def ready(request: Request) -> Ready:
    async with database(request) as session:
        pack_id = await session.scalar(
            select(PackVersion.pack_id)
            .where(PackVersion.language == REQUIRED_LANGUAGE, PackVersion.published)
            .limit(1)
        )
    if pack_id is None:
        raise ApiError("temporarily_unavailable")
    return Ready(status="ready")


@router.get("/api/v1/demo/pack")
async def demo_pack(request: Request, language: Annotated[Literal["ru", "kk"], Query()]) -> dict:
    async with database(request) as session:
        pack = await get_demo_pack(session, language)
    if pack is None:
        raise ApiError("pack_unavailable")
    return pack


@router.post("/api/v1/guest", status_code=201)
async def issue_guest(request: Request, response: Response) -> GuestResponse:
    request.app.state.guest_rate_limit.check(client_address(request))
    body = await read_wire_body(request, "GuestRequest")
    pack_key = (body["pack_id"], int(body["pack_version"]))

    async with database(request) as session, session.begin():
        pack = await session.get(PackVersion, pack_key)
        if pack is None or not pack.published:
            raise ApiError("pack_unavailable")
        token = secrets.token_urlsafe(32)
        issued_at = datetime.now(UTC)
        guest = Guest(
            guest_id=uuid4(),
            token_hash=token_digest(token),
            pack_id=pack.pack_id,
            pack_version=pack.pack_version,
            issued_at=issued_at,
            expires_at=issued_at + GUEST_TTL,
            last_sequence=0,
        )
        session.add(guest)
        result = GuestResponse(
            guest_id=guest.guest_id, access_token=token, expires_at=guest.expires_at
        )
    response.headers.update(NO_STORE)
    return result


@router.post("/api/v1/sync")
async def sync(request: Request, response: Response) -> dict:
    bearer = BEARER_TOKEN.fullmatch(request.headers.get("Authorization", ""))
    if bearer is None:
        raise ApiError("guest_unauthorized")
    digest = token_digest(bearer[1])
    request.app.state.sync_rate_limit.check(client_address(request))

    # Authenticate without holding a connection while the client sends the body.
    async with database(request) as session:
        guest_id = await session.scalar(
            select(Guest.guest_id).where(
                Guest.token_hash == digest, Guest.expires_at > datetime.now(UTC)
            )
        )
    if guest_id is None:
        raise ApiError("guest_unauthorized")

    body = await read_wire_body(request, "SyncRequest", oversize_error="payload_too_large")
    events = body["events"]
    if any(before["sequence"] >= after["sequence"] for before, after in pairwise(events)):
        raise ApiError("validation_error")

    async with database(request) as session, session.begin():
        receipt = await sync_attempts(session, digest, events)
    response.headers.update(NO_STORE)
    return receipt


async def validation_error_response(request: Request, exc: RequestValidationError) -> JSONResponse:
    return await api_error_response(request, ApiError("validation_error"))


def create_app(database_url: str | None = None, web_dist: str | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(instance: FastAPI) -> AsyncIterator[None]:
        url = database_url if database_url is not None else os.environ.get("DATABASE_URL")
        engine = None
        if url:
            try:
                engine = make_engine(url)
            except (SQLAlchemyError, ValueError, ImportError):
                logger.warning("Database configuration unavailable")
        instance.state.session_factory = (
            async_sessionmaker(engine, expire_on_commit=False) if engine is not None else None
        )
        instance.state.coach = Coach.from_environment()
        instance.state.guest_rate_limit = RateLimit(60)
        instance.state.sync_rate_limit = RateLimit(120)
        try:
            yield
        finally:
            await instance.state.coach.close()
            if engine is not None:
                await engine.dispose()

    instance = FastAPI(title="OqyAI API", version="0.1.0", lifespan=lifespan)
    instance.add_exception_handler(ApiError, api_error_response)
    instance.add_exception_handler(RequestValidationError, validation_error_response)
    instance.include_router(router)
    instance.include_router(coach_router)
    dist = web_dist if web_dist is not None else os.environ.get("OQYAI_WEB_DIST")
    if dist:
        # Same-origin PWA: SPA routes and static files after all API routes.
        mount_spa(instance, Path(dist))
    return instance


app = create_app()
