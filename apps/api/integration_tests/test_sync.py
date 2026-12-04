import asyncio
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from httpx import ASGITransport, AsyncClient
from sqlalchemy import pool, select, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.models import Attempt, Guest, SkillProgress
from app.main import create_app

GUEST_ENDPOINT = "/api/v1/guest"
SYNC_ENDPOINT = "/api/v1/sync"


def authorization(token):
    return {"Authorization": f"Bearer {token}"}


def issue_guest(client, pack):
    response = client.post(
        GUEST_ENDPOINT, json={key: pack[key] for key in ("pack_id", "pack_version")}
    )
    assert response.status_code == 201, response.text
    return response.json()


def send_sync(client, guest, request):
    return client.post(SYNC_ENDPOINT, headers=authorization(guest["access_token"]), json=request)


def check_response(response, status, expected, validate_wire, *, case=""):
    assert response.status_code == status, (case, response.text)
    assert response.headers["Cache-Control"] == "no-store", case
    result = response.json()
    validate_wire("SyncReceipt" if status == 200 else "ApiError", result)
    assert result == expected, case


def check_error(response, status, code, validate_wire):
    check_response(response, status, {"error": {"code": code}}, validate_wire)


async def load_state(session, guest_id):
    profile = await session.get(Guest, guest_id)
    attempts = (
        await session.scalars(
            select(Attempt).where(Attempt.guest_id == guest_id).order_by(Attempt.sequence)
        )
    ).all()
    progress = (
        await session.scalars(select(SkillProgress).where(SkillProgress.guest_id == guest_id))
    ).all()
    return (
        profile.last_sequence,
        [
            (
                row.sequence, str(row.attempt_id), row.task_id, row.selected_option_id,
                row.hint_used, row.correct,
            )
            for row in attempts
        ],
        {
            row.skill: (
                row.e, row.n, row.level, row.correct_streak, row.incorrect_streak, row.last_sequence
            )
            for row in progress
        },
    )


def test_replay_conflicts_and_rollback(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    scenarios = [
        {"name": "lost-ack", **read_fixture("sync/lost-ack.v1.json")},
        *read_fixture("sync/conflicts.v1.json"),
    ]
    tasks = {task["id"]: task for task in published_pack["tasks"]}

    for case in scenarios:
        guest = issue_guest(api_client, published_pack)
        guest_id = UUID(guest["guest_id"])
        previous = run_in_session(seeded_database_url, load_state, guest_id)
        for exchange in case["exchanges"]:
            response = send_sync(api_client, guest, exchange["request"])
            check_response(
                response, exchange["status"], exchange["response"], validate_wire, case=case["name"]
            )

            state = run_in_session(seeded_database_url, load_state, guest_id)
            last_sequence, attempts, progress = state
            assert [row[0] for row in attempts] == exchange["committed_sequences"], case["name"]
            assert last_sequence == len(attempts)
            assert sum(row[1] for row in progress.values()) == len(attempts)
            assert all(row[5] == (row[3] == tasks[row[2]]["correct_option_id"]) for row in attempts)

            if exchange["status"] != 200 or len(attempts) == previous[0]:
                assert state == previous, case["name"]
            previous = state


def test_projection_matches_a_complete_published_trace(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    case = next(
        case for case in read_fixture("adaptive/cases.v1.json")
        if case["name"] == "publication-run-visits-all-skills-and-exhausts"
    )
    guest = issue_guest(api_client, published_pack)
    guest_id = UUID(guest["guest_id"])
    for event, step in zip(case["events"], case["expected"]["steps"][1:], strict=True):
        await_ack = {
            "acknowledgements": [{"attempt_id": event["attempt_id"], "status": "accepted"}],
            "last_sequence": event["sequence"],
        }
        response = send_sync(api_client, guest, {"events": [event]})
        check_response(response, 200, await_ack, validate_wire)
        sequence, attempts, progress = run_in_session(seeded_database_url, load_state, guest_id)

        assert sequence == len(attempts) == step["sequence"]
        expected = {skill: tuple(row) for skill, row in zip(
            case["expected"]["skill_order"], step["skills"], strict=True
        )}
        assert expected == {skill: progress.get(skill, (0, 0, 2, 0, 0, 0))[:5] for skill in expected}


def test_wire_errors_commit_no_attempts(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    guest = issue_guest(api_client, published_pack)
    for case in read_fixture("schema-invalid.v1.json"):
        match case["schema"]:
            case "Attempt":
                request = {"events": [case["body"]]}
            case "SyncRequest":
                request = case["body"]
            case _:
                continue
        response = send_sync(api_client, guest, request)
        check_error(response, 422, "validation_error", validate_wire)

    guest_id = UUID(guest["guest_id"])
    assert run_in_session(seeded_database_url, load_state, guest_id) == (0, [], {})


def test_unknown_or_expired_tokens_leave_state_unchanged(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    guest = issue_guest(api_client, published_pack)
    guest_id = UUID(guest["guest_id"])
    request = read_fixture("sync/lost-ack.v1.json")["exchanges"][0]["request"]

    check_error(api_client.post(SYNC_ENDPOINT, json=request), 401, "guest_unauthorized", validate_wire)
    unknown = {**guest, "access_token": uuid4().hex}
    check_error(send_sync(api_client, unknown, request), 401, "guest_unauthorized", validate_wire)

    async def expire(session, identity):
        profile = await session.get(Guest, identity)
        profile.issued_at = datetime.now(UTC) - timedelta(days=8)
        profile.expires_at = profile.issued_at + timedelta(days=7)

    run_in_session(seeded_database_url, expire, guest_id)
    check_error(send_sync(api_client, guest, request), 401, "guest_unauthorized", validate_wire)
    assert run_in_session(seeded_database_url, load_state, guest_id) == (0, [], {})


def test_same_attempt_id_scoped_to_authorized_guest(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    first_guest = issue_guest(api_client, published_pack)
    second_guest = issue_guest(api_client, published_pack)
    event = read_fixture("sync/lost-ack.v1.json")["exchanges"][0]["request"]["events"][0]
    other_event = {**event, "hint_used": not event["hint_used"]}
    expected = {
        "acknowledgements": [{"attempt_id": event["attempt_id"], "status": "accepted"}],
        "last_sequence": 1,
    }
    check_response(send_sync(api_client, first_guest, {"events": [event]}), 200, expected, validate_wire)

    first_id = UUID(first_guest["guest_id"])
    second_id = UUID(second_guest["guest_id"])
    before = run_in_session(seeded_database_url, load_state, first_id)
    assert run_in_session(seeded_database_url, load_state, second_id) == (0, [], {})
    check_response(
        send_sync(api_client, second_guest, {"events": [other_event]}), 200, expected, validate_wire
    )

    assert run_in_session(seeded_database_url, load_state, first_id) == before
    second_state = run_in_session(seeded_database_url, load_state, second_id)
    assert before[1][0][4] != second_state[1][0][4]
    assert before[2] != second_state[2]


@asynccontextmanager
async def async_client(database_url):
    app = create_app(database_url=database_url)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client,
    ):
        yield client


def test_body_byte_limit_accepts_boundary_and_rejects_oversize_stream(
    seeded_database_url, read_fixture, validate_wire,
):
    request_fixture = read_fixture("sync/lost-ack.v1.json")["exchanges"][0]["request"]
    request = json.dumps(request_fixture).encode().ljust(64 * 1024, b" ")

    async def run():
        async with async_client(seeded_database_url) as client:
            guest_request = read_fixture("guest/guest-request.v1.json")
            issued = await client.post(GUEST_ENDPOINT, json=guest_request)
            assert issued.status_code == 201
            headers = {
                **authorization(issued.json()["access_token"]),
                "Content-Type": "application/json",
            }

            async def chunks():
                yield request[:32 * 1024]
                yield request[32 * 1024:]
                yield b" "

            rejected = await client.post(SYNC_ENDPOINT, headers=headers, content=chunks())
            assert "Content-Length" not in rejected.request.headers
            check_error(rejected, 413, "payload_too_large", validate_wire)

            accepted = await client.post(SYNC_ENDPOINT, headers=headers, content=request)
            expected = {
                "acknowledgements": [
                    {"attempt_id": event["attempt_id"], "status": "accepted"}
                    for event in request_fixture["events"]
                ],
                "last_sequence": 2,
            }
            check_response(accepted, 200, expected, validate_wire)

    asyncio.run(run())


def test_sync_rate_limit_emits_stable_response(
    api_client, read_fixture, validate_wire, published_pack, monkeypatch,
):
    monkeypatch.setattr("app.http.time", SimpleNamespace(monotonic=lambda: 100))
    guest = issue_guest(api_client, published_pack)
    api_client.app.state.sync_rate_limit.limit = 1
    request = read_fixture("sync/lost-ack.v1.json")["exchanges"][0]["request"]
    assert send_sync(api_client, guest, request).status_code == 200
    response = send_sync(api_client, guest, request)
    check_error(response, 429, "rate_limited", validate_wire)
    assert int(response.headers["Retry-After"]) > 0


def test_concurrent_identical_retries_lock_guest_and_do_not_double_count(
    api_client, read_fixture, validate_wire, seeded_database_url, run_in_session, published_pack,
):
    guest = issue_guest(api_client, published_pack)
    guest_id = UUID(guest["guest_id"])
    request = read_fixture("sync/lost-ack.v1.json")["exchanges"][0]["request"]
    lock_waiters = text(
        "SELECT count(DISTINCT pid) FROM pg_stat_activity "
        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )

    async def race():
        engine = create_async_engine(seeded_database_url, poolclass=pool.NullPool)
        try:
            async with async_client(seeded_database_url) as client, engine.connect() as observer:
                requests = []
                try:
                    async with engine.begin() as blocker:
                        await blocker.execute(
                            select(Guest.guest_id).where(Guest.guest_id == guest_id).with_for_update()
                        )
                        headers = authorization(guest["access_token"])
                        requests = [
                            asyncio.create_task(client.post(SYNC_ENDPOINT, headers=headers, json=request))
                            for _ in range(2)
                        ]
                        # The two connections must contend while the test holds the guest row lock.
                        async with asyncio.timeout(4):
                            while await observer.scalar(lock_waiters) < 2:
                                await observer.commit()
                                await asyncio.sleep(0.01)
                finally:
                    results = await asyncio.gather(*requests)
                return results
        finally:
            await engine.dispose()

    responses = asyncio.run(race())
    receipts = []
    for response in responses:
        assert response.status_code == 200, response.text
        assert response.headers["Cache-Control"] == "no-store"
        receipt = response.json()
        validate_wire("SyncReceipt", receipt)
        assert [ack["attempt_id"] for ack in receipt["acknowledgements"]] == [
            event["attempt_id"] for event in request["events"]
        ]
        assert receipt["last_sequence"] == 2
        receipts.append(tuple(ack["status"] for ack in receipt["acknowledgements"]))

    assert set(receipts) == {("accepted", "accepted"), ("duplicate", "duplicate")}
    sequence, attempts, progress = run_in_session(seeded_database_url, load_state, guest_id)
    assert sequence == len(attempts) == sum(row[1] for row in progress.values()) == 2
