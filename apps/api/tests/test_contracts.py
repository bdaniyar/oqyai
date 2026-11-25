import json
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator

CONTRACTS = Path(__file__).resolve().parents[3] / "contracts"
WIRE_PATH = CONTRACTS / "schemas/wire.v1.schema.json"
FIXTURES = CONTRACTS / "fixtures"
PUBLISHED_PACK = "packs/reading-ru-demo.v1.json"
ENGINE_ONLY_PACK = "packs/engine-only.v1.json"

ERROR_CODES = {
    401: "guest_unauthorized",
    404: "pack_unavailable",
    409: "sync_conflict",
    413: "payload_too_large",
    422: "validation_error",
    429: "rate_limited",
    503: "temporarily_unavailable",
}


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def wire_schema():
    schema = read_json(WIRE_PATH)
    Draft202012Validator.check_schema(schema)
    return schema


def validator_for(schema, name):
    return Draft202012Validator(
        {**schema, "$ref": f"#/$defs/{name}"},
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def validate(schema, name, data):
    validator_for(schema, name).validate(data)


def assert_pack_references(pack):
    passages = {passage["id"]: passage for passage in pack["passages"]}
    tasks = {task["id"]: task for task in pack["tasks"]}
    assert len(passages) == len(pack["passages"])
    assert len(tasks) == len(pack["tasks"])
    diagnostics = [tasks[task_id] for task_id in pack["diagnostic_task_ids"]]
    assert [task["skill"] for task in diagnostics] == pack["skills"]
    assert all(task["difficulty"] == 2 for task in diagnostics)
    assert {task["id"] for task in tasks.values() if task["phase"] == "diagnostic"} == set(
        pack["diagnostic_task_ids"]
    )

    for task in tasks.values():
        passage = passages[task["passage_id"]]
        option_ids = {option["id"] for option in task["options"]}
        assert len(option_ids) == len(task["options"])
        assert task["correct_option_id"] in option_ids
        assert task["evidence"]["quote"] in passage["text"]

    return tasks


@pytest.mark.parametrize("pack_file", [PUBLISHED_PACK, ENGINE_ONLY_PACK])
def test_pack_wire_shape_and_publication_invariants(wire_schema, pack_file):
    pack = read_json(FIXTURES / pack_file)
    validate(wire_schema, "Pack", pack)
    tasks = assert_pack_references(pack)
    practice_skills = {task["skill"] for task in tasks.values() if task["phase"] == "practice"}
    if pack_file == PUBLISHED_PACK:
        assert practice_skills == set(pack["skills"])
        assert len((FIXTURES / pack_file).read_bytes()) <= 128 * 1024
    else:
        assert practice_skills < set(pack["skills"])
        assert pack["pack_id"] != read_json(FIXTURES / PUBLISHED_PACK)["pack_id"]


def test_guest_and_ai_contracts(wire_schema):
    guest_request = read_json(FIXTURES / "guest/guest-request.v1.json")
    validate(wire_schema, "GuestRequest", guest_request)
    pack = read_json(FIXTURES / PUBLISHED_PACK)
    assert guest_request == {key: pack[key] for key in ("pack_id", "pack_version")}
    validate(wire_schema, "Guest", read_json(FIXTURES / "guest/guest.v1.json"))

    draft = read_json(FIXTURES / "ai/draft.v1.json")
    validate(wire_schema, "AIDraft", draft)
    option_ids = {option["id"] for option in draft["options"]}
    assert option_ids == {"o-a", "o-b", "o-c", "o-d"}
    assert draft["correct_option_id"] in option_ids
    assert draft["evidence"]["quote"] in draft["passage"]["text"]


def test_schema_rejects_shared_negative_vectors(wire_schema):
    cases = read_json(FIXTURES / "schema-invalid.v1.json")
    assert cases
    for case in cases:
        assert not validator_for(wire_schema, case["schema"]).is_valid(case["body"]), case["name"]


@pytest.mark.parametrize(
    ("field", "invalid"),
    [
        ("guest_id", "not-a-uuid"),
        ("expires_at", "2026-02-30T18:00:00Z"),
        ("expires_at", "2026-11-30T18:00:00"),
    ],
)
def test_guest_formats_are_enforced(wire_schema, field, invalid):
    guest = read_json(FIXTURES / "guest/guest.v1.json")
    errors = validator_for(wire_schema, "Guest").iter_errors({**guest, field: invalid})
    assert any(error.validator == "format" for error in errors)


def test_adaptive_input_and_expected_traces_are_consistent(wire_schema):
    cases = read_json(FIXTURES / "adaptive/cases.v1.json")
    assert {case["pack_file"] for case in cases} == {PUBLISHED_PACK, ENGINE_ONLY_PACK}
    for case in cases:
        pack = read_json(FIXTURES / case["pack_file"])
        tasks = {task["id"]: task for task in pack["tasks"]}
        expected = case["expected"]
        events = case["events"]
        if events:
            validate(wire_schema, "SyncRequest", {"events": events})
        assert expected["skill_order"] == pack["skills"], case["name"]
        assert expected["columns"] == ["e", "n", "level", "correct_streak", "incorrect_streak"]
        assert len(expected["steps"]) == len(events) + 1, case["name"]
        assert [step["sequence"] for step in expected["steps"]] == list(range(len(events) + 1))
        seen = set()
        for step, event in zip(expected["steps"][:-1], events, strict=True):
            task = tasks[event["task_id"]]
            assert step["next_task_id"] == task["id"], case["name"]
            assert task["id"] not in seen, case["name"]
            assert event["selected_option_id"] in {option["id"] for option in task["options"]}
            assert (event["pack_id"], event["pack_version"]) == (pack["pack_id"], pack["pack_version"])
            assert event["sequence"] == step["sequence"] + 1
            seen.add(task["id"])
        final_next = expected["steps"][-1]["next_task_id"]
        assert final_next is None or (final_next in tasks and final_next not in seen), case["name"]


def assert_sync_exchanges(wire_schema, case):
    pack = read_json(FIXTURES / case["pack_file"])
    tasks = {task["id"] for task in pack["tasks"]}
    committed = {}
    for exchange in case["exchanges"]:
        request = exchange["request"]
        response = exchange["response"]
        validate(wire_schema, "SyncRequest", request)
        events = request["events"]
        if exchange["status"] == 200:
            validate(wire_schema, "SyncReceipt", response)
            assert len(response["acknowledgements"]) == len(events)
            for event, ack in zip(events, response["acknowledgements"], strict=True):
                identity = event["attempt_id"]
                assert ack["attempt_id"] == identity
                assert (event["pack_id"], event["pack_version"]) == (pack["pack_id"], pack["pack_version"])
                assert event["task_id"] in tasks
                if ack["status"] == "duplicate":
                    assert committed[identity] == event
                else:
                    assert identity not in committed
                    assert event["sequence"] == len(committed) + 1
                    committed[identity] = event
            assert response["last_sequence"] == len(committed)
        else:
            validate(wire_schema, "ApiError", response)
            assert response["error"]["code"] == ERROR_CODES[exchange["status"]]
            if exchange["status"] == 409:
                details = response["error"]["details"]
                assert details["expected_sequence"] == len(committed) + 1
                assert details["event_index"] < len(events)
        assert exchange["committed_sequences"] == [event["sequence"] for event in committed.values()]


def test_lost_ack_fixture_retries_exactly_once(wire_schema):
    case = read_json(FIXTURES / "sync/lost-ack.v1.json")
    assert_sync_exchanges(wire_schema, case)
    lost = [exchange for exchange in case["exchanges"] if exchange["receipt_lost"]]
    assert len(lost) == 1 and lost[0]["status"] == 200
    repeated = case["exchanges"][-1]
    assert not repeated["receipt_lost"]
    assert "duplicate" in {ack["status"] for ack in repeated["response"]["acknowledgements"]}


def test_rejected_sync_fixtures_leave_commits_intact(wire_schema):
    cases = read_json(FIXTURES / "sync/conflicts.v1.json")
    assert cases
    for case in cases:
        assert any(exchange["status"] >= 400 for exchange in case["exchanges"]), case["name"]
        assert_sync_exchanges(wire_schema, case)


def test_malformed_receipts_fail_ack_invariants(wire_schema):
    cases = read_json(FIXTURES / "sync/malformed-receipts.v1.json")
    assert cases
    for case in cases:
        validate(wire_schema, "SyncRequest", case["request"])
        validate(wire_schema, "SyncReceipt", case["response"])
        events = case["request"]["events"]
        receipt = case["response"]
        sent_ids = [event["attempt_id"] for event in events]
        acknowledged_ids = [ack["attempt_id"] for ack in receipt["acknowledgements"]]
        assert sent_ids != acknowledged_ids or receipt["last_sequence"] < max(
            event["sequence"] for event in events
        ), case["name"]


def test_openapi_components_reference_canonical_schemas(wire_schema):
    document = yaml.safe_load((CONTRACTS / "openapi.yaml").read_text(encoding="utf-8"))
    components = document["components"]["schemas"]
    names = {"Pack", "GuestRequest", "Guest", "SyncRequest", "SyncReceipt", "ApiError", "Health", "Ready"}
    assert names <= components.keys()
    for name in names:
        filename, pointer = components[name]["$ref"].split("#", maxsplit=1)
        assert (CONTRACTS / filename).resolve() == WIRE_PATH
        assert pointer == f"/$defs/{name}"
        assert name in wire_schema["$defs"]
