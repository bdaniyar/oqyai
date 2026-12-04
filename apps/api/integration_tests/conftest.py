import asyncio
import json
import os
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from sqlalchemy import pool
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

API = Path(__file__).resolve().parents[1]
CONTRACTS = API.parents[1] / "contracts"


def pytest_configure():
    value = os.environ.get("TEST_DATABASE_URL")
    if not value:
        raise pytest.UsageError(
            "Set TEST_DATABASE_URL for PostgreSQL integration tests. "
            "Use a test instance and a role with CREATEDB."
        )
    try:
        url = make_url(value)
    except ArgumentError:
        raise pytest.UsageError("TEST_DATABASE_URL is not a valid SQLAlchemy URL.") from None
    if url.drivername != "postgresql+asyncpg" or not url.database:
        raise pytest.UsageError(
            "TEST_DATABASE_URL must use postgresql+asyncpg and name an existing test database."
        )


async def run_database_command(url, statement):
    engine = create_async_engine(
        url,
        isolation_level="AUTOCOMMIT",
        poolclass=pool.NullPool,
    )
    try:
        async with engine.connect() as connection:
            await connection.exec_driver_sql(statement)
    finally:
        await engine.dispose()


@pytest.fixture(scope="session")
def fresh_database():
    admin_url = make_url(os.environ["TEST_DATABASE_URL"])

    @contextmanager
    def create_database():
        name = f"oqyai_test_{uuid4().hex}"
        target_url = admin_url.set(database=name).render_as_string(hide_password=False)
        asyncio.run(run_database_command(admin_url, f"CREATE DATABASE {name} TEMPLATE template0"))
        try:
            with pytest.MonkeyPatch.context() as env:
                env.setenv("DATABASE_URL", target_url)
                command.upgrade(Config(str(API / "alembic.ini")), "head")
            yield target_url
        finally:
            asyncio.run(run_database_command(admin_url, f"DROP DATABASE {name}"))

    return create_database


@pytest.fixture(scope="session")
def postgres_database_url(fresh_database):
    with fresh_database() as url:
        yield url


@pytest.fixture(scope="session")
def run_seed():
    def seed(url):
        subprocess.run(
            [sys.executable, "-m", "app.packs"],
            env={**os.environ, "DATABASE_URL": url},
            cwd=API,
            check=True,
        )

    return seed


@pytest.fixture(scope="session")
def seeded_database_url(postgres_database_url, run_seed):
    run_seed(postgres_database_url)
    return postgres_database_url


@pytest.fixture
def run_in_session():
    async def with_session(url, operation, *args):
        engine = create_async_engine(url, poolclass=pool.NullPool)
        try:
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            async with sessions.begin() as session:
                return await operation(session, *args)
        finally:
            await engine.dispose()

    def run(url, operation, *args):
        return asyncio.run(with_session(url, operation, *args))

    return run


@pytest.fixture
def api_client(seeded_database_url):
    from app.main import create_app

    with TestClient(create_app(database_url=seeded_database_url)) as client:
        yield client


@pytest.fixture(scope="session")
def read_fixture():
    def read(name):
        path = CONTRACTS / "fixtures" / name
        return json.loads(path.read_text(encoding="utf-8"))

    return read


@pytest.fixture(scope="session")
def published_pack(read_fixture):
    return read_fixture("packs/reading-ru-demo.v1.json")


@pytest.fixture(scope="session")
def validate_wire():
    path = CONTRACTS / "schemas" / "wire.v1.schema.json"
    schema = json.loads(path.read_text(encoding="utf-8"))

    def validate(name, payload):
        Draft202012Validator(
            {**schema, "$ref": f"#/$defs/{name}"},
            format_checker=Draft202012Validator.FORMAT_CHECKER,
        ).validate(payload)

    return validate
