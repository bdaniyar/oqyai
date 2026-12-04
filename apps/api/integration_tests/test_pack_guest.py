from copy import deepcopy
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, inspect, select
from sqlalchemy.engine import make_url

from app.db.models import Guest, PackVersion, Passage, Skill, Task
from app.main import create_app
from app.packs import PackValidationError, PackVersionConflict, get_pack, import_pack


def assert_error(response, status, code, validate_wire):
    assert response.status_code == status, response.text
    validate_wire("ApiError", response.json())
    assert response.json() == {"error": {"code": code}}


def test_initial_migration_creates_core_constraints(postgres_database_url, run_in_session):
    async def inspect_schema(session):
        def read_schema(sync_session):
            inspector = inspect(sync_session.connection())
            tables = set(inspector.get_table_names())
            expected = {
                "alembic_version", "skills", "pack_versions", "passages", "tasks",
                "guests", "attempts", "skill_progress",
            }
            assert expected <= tables

            def foreign_keys(table):
                return {
                    (item["referred_table"], tuple(item["constrained_columns"]),
                     tuple(item["referred_columns"]))
                    for item in inspector.get_foreign_keys(table)
                }

            def unique_keys(table):
                constraints = inspector.get_unique_constraints(table)
                primary_key = inspector.get_pk_constraint(table)["constrained_columns"]
                return {tuple(primary_key), *(tuple(item["column_names"]) for item in constraints)}

            pack_key = ("pack_id", "pack_version")
            assert pack_key in unique_keys("pack_versions")
            assert ("pack_versions", pack_key, pack_key) in foreign_keys("passages")
            passage_key = (*pack_key, "passage_id")
            assert ("passages", passage_key, passage_key) in foreign_keys("tasks")
            assert ("pack_versions", pack_key, pack_key) in foreign_keys("guests")
            assert ("token_hash",) in unique_keys("guests")
            task_key = (*pack_key, "task_id")
            guest_pack_key = ("guest_id", *pack_key)
            assert ("tasks", task_key, task_key) in foreign_keys("attempts")
            assert ("guests", guest_pack_key, guest_pack_key) in foreign_keys("attempts")
            assert {("guest_id", "attempt_id"), ("guest_id", "sequence")} <= unique_keys("attempts")
            assert ("guest_id", "skill") in unique_keys("skill_progress")

        await session.run_sync(read_schema)

    run_in_session(postgres_database_url, inspect_schema)


def test_seed_replays_without_changes(seeded_database_url, run_seed, run_in_session, published_pack):
    key = (published_pack["pack_id"], published_pack["pack_version"])

    async def counts_and_pack(session):
        counts = []
        for model in (Skill, PackVersion, Passage, Task):
            counts.append(await session.scalar(select(func.count()).select_from(model)))
        return counts, await get_pack(session, *key)

    expected_counts = [len(published_pack["skills"]), 1, len(published_pack["passages"]),
                       len(published_pack["tasks"])]
    before = run_in_session(seeded_database_url, counts_and_pack)
    assert before == (expected_counts, published_pack)
    run_seed(seeded_database_url)
    assert run_in_session(seeded_database_url, counts_and_pack) == before


def test_import_protects_published_version(
    seeded_database_url, run_in_session, published_pack, read_fixture,
):
    changed = deepcopy(published_pack)
    changed["passages"][0]["title"] += " — новая редакция"
    with pytest.raises(PackVersionConflict):
        run_in_session(seeded_database_url, import_pack, changed)

    engine_only = read_fixture("packs/engine-only.v1.json")
    with pytest.raises(PackValidationError):
        run_in_session(seeded_database_url, import_pack, engine_only)

    existing_key = (published_pack["pack_id"], published_pack["pack_version"])
    engine_key = (engine_only["pack_id"], engine_only["pack_version"])
    assert run_in_session(seeded_database_url, get_pack, *existing_key) == published_pack
    assert run_in_session(seeded_database_url, get_pack, *engine_key) is None


def test_readiness_requires_the_published_pack(fresh_database, validate_wire):
    with fresh_database() as url, TestClient(create_app(database_url=url)) as client:
        health = client.get("/healthz")
        assert health.status_code == 200
        validate_wire("Health", health.json())
        assert_error(client.get("/readyz"), 503, "temporarily_unavailable", validate_wire)
        assert_error(
            client.get("/api/v1/demo/pack", params={"language": "ru"}),
            404,
            "pack_unavailable",
            validate_wire,
        )


def test_unavailable_database_uses_the_service_error(seeded_database_url, validate_wire):
    missing = make_url(seeded_database_url).set(database=f"missing_{uuid4().hex}")
    url = missing.render_as_string(hide_password=False)
    with TestClient(create_app(database_url=url), raise_server_exceptions=False) as client:
        assert_error(client.get("/readyz"), 503, "temporarily_unavailable", validate_wire)


def test_demo_pack_and_readiness(api_client, validate_wire, published_pack):
    ready = api_client.get("/readyz")
    assert ready.status_code == 200
    validate_wire("Ready", ready.json())
    assert ready.json() == {"status": "ready"}

    endpoint = "/api/v1/demo/pack"
    response = api_client.get(endpoint, params={"language": "ru"})
    assert response.status_code == 200
    validate_wire("Pack", response.json())
    assert response.json() == published_pack

    assert_error(api_client.get(endpoint, params={"language": "kk"}), 404, "pack_unavailable", validate_wire)
    assert_error(api_client.get(endpoint, params={"language": "en"}), 422, "validation_error", validate_wire)
    assert_error(api_client.get(endpoint), 422, "validation_error", validate_wire)


def test_guest_keeps_only_the_hash_and_exact_pack_binding(
    api_client, seeded_database_url, run_in_session, validate_wire, read_fixture,
):
    request = read_fixture("guest/guest-request.v1.json")

    async def load_guest(session, guest_id):
        return await session.get(Guest, UUID(guest_id))

    issued = []
    for _ in range(2):
        response = api_client.post("/api/v1/guest", json=request)
        assert response.status_code == 201, response.text
        assert response.headers["Cache-Control"] == "no-store"
        guest = response.json()
        validate_wire("Guest", guest)
        row = run_in_session(seeded_database_url, load_guest, guest["guest_id"])

        assert (row.pack_id, row.pack_version) == (request["pack_id"], request["pack_version"])
        assert row.last_sequence == 0
        assert row.token_hash == sha256(guest["access_token"].encode("ascii")).digest()
        assert row.expires_at == datetime.fromisoformat(guest["expires_at"])
        assert row.expires_at - row.issued_at == timedelta(days=7)
        assert abs(datetime.now(UTC) - row.issued_at) < timedelta(seconds=10)
        issued.append(guest)

    assert issued[0]["guest_id"] != issued[1]["guest_id"]
    assert issued[0]["access_token"] != issued[1]["access_token"]


@pytest.mark.parametrize(
    ("updates", "status", "code"),
    [
        ({"pack_version": 2}, 404, "pack_unavailable"),
        ({"pack_version": "1"}, 422, "validation_error"),
        ({"pack_version": True}, 422, "validation_error"),
        ({"pack_version": 9007199254740992}, 422, "validation_error"),
        ({"email": "not-a-contract-field"}, 422, "validation_error"),
    ],
)
def test_guest_contract_errors(api_client, read_fixture, validate_wire, updates, status, code):
    request = read_fixture("guest/guest-request.v1.json")
    response = api_client.post("/api/v1/guest", json={**request, **updates})
    assert_error(response, status, code, validate_wire)
    assert response.headers["Cache-Control"] == "no-store"
