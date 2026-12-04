from __future__ import annotations

import copy
import json

import pytest

from oqyai_content.common import CONTRACTS, MAX_PACK_BYTES, read_json
from oqyai_content.packcheck import apply_answer, engine_walk_errors, initial_state, next_task_id, pack_bytes, pack_errors

from .conftest import DEMO_PACK_PATH, ENGINE_PACK_PATH

CASES = read_json(CONTRACTS / "fixtures" / "adaptive" / "cases.v1.json")


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_engine_replica_reproduces_shared_golden_traces(case):
    pack = read_json(CONTRACTS / "fixtures" / case["pack_file"])
    expected = case["expected"]
    state = initial_state()

    def project(current):
        return [[current["skills"][skill][column] for column in expected["columns"]] for skill in expected["skill_order"]]

    assert project(state) == expected["steps"][0]["skills"]
    assert next_task_id(pack, state) == expected["steps"][0]["next_task_id"]
    for event, step in zip(case["events"], expected["steps"][1:], strict=True):
        state = apply_answer(pack, state, event["task_id"], event["selected_option_id"], event["hint_used"])
        assert project(state) == step["skills"], f"after sequence {event['sequence']}"
        assert next_task_id(pack, state) == step["next_task_id"]


def test_published_canonical_pack_passes_and_walks():
    pack = read_json(DEMO_PACK_PATH)
    assert pack_errors(pack) == []
    assert engine_walk_errors(pack) == []


def test_engine_only_fixture_is_not_publishable():
    errors = pack_errors(read_json(ENGINE_PACK_PATH))
    assert any("no practice task" in error for error in errors)


@pytest.mark.parametrize(
    ("name", "mutate", "fragment"),
    [
        ("unknown field", lambda p: p.update(provenance={}), "schema"),
        ("duplicate task id", lambda p: p["tasks"][5].update(id=p["tasks"][4]["id"]), "duplicate task id"),
        ("dangling passage", lambda p: p["tasks"][4].update(passage_id="text-99"), "unknown passage"),
        ("quote not in passage", lambda p: p["tasks"][4]["evidence"].update(quote="Нет такого текста здесь."), "quote"),
        ("diagnostic order", lambda p: p.update(diagnostic_task_ids=["d-02", "d-01", "d-03"]), "diagnostic"),
        ("unlisted diagnostic", lambda p: p["tasks"][9].update(phase="diagnostic"), "listed"),
        ("missing correct option", lambda p: p["tasks"][4].update(correct_option_id="o-z"), "correct option"),
    ],
)
def test_invalid_packs_are_rejected(name, mutate, fragment):
    pack = copy.deepcopy(read_json(DEMO_PACK_PATH))
    mutate(pack)
    assert any(fragment in error for error in pack_errors(pack)), name


def test_size_limit_is_enforced():
    pack = copy.deepcopy(read_json(DEMO_PACK_PATH))
    filler = [t for t in pack["tasks"] if t["phase"] == "practice"]
    while len(pack["tasks"]) < 50:
        clone = copy.deepcopy(filler[len(pack["tasks"]) % len(filler)])
        clone.update(id=f"f-{len(pack['tasks'])}", question="в" * 240, explanation="о" * 400, hint="п" * 220)
        clone["options"] = [{**option, "text": "т" * 160} for option in clone["options"]]
        pack["tasks"].append(clone)
    assert pack_bytes(pack) > MAX_PACK_BYTES
    assert any("limit" in error for error in pack_errors(pack))
    assert json.loads(json.dumps(pack))  # still well-formed JSON
