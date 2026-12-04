import json

import pytest

from app.adaptive import AdaptiveEngine, InvalidOption, SkillState, UnexpectedTask
from app.wire import REPO_ROOT

FIXTURES = REPO_ROOT / "contracts/fixtures"
PUBLISHED_PACK = FIXTURES / "packs/reading-ru-demo.v1.json"
CASES = json.loads((FIXTURES / "adaptive/cases.v1.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_adaptive_engine_replays_every_golden_transition(case):
    pack = json.loads((FIXTURES / case["pack_file"]).read_text(encoding="utf-8"))
    tasks = {task["id"]: task for task in pack["tasks"]}
    engine = AdaptiveEngine(pack)
    state = engine.initial_state()
    expected = case["expected"]
    solved = []

    for event, step in zip([None, *case["events"]], expected["steps"], strict=True):
        if event is not None:
            task_id = event["task_id"]
            previous_state = state
            state, correct = engine.apply(state, task_id, event["selected_option_id"], event["hint_used"])
            assert correct == (event["selected_option_id"] == tasks[task_id]["correct_option_id"])
            assert previous_state.solved_task_ids == tuple(solved)
            solved.append(task_id)

        assert state.solved_task_ids == tuple(solved)
        assert engine.next_task_id(state) == step["next_task_id"]
        assert [
            [getattr(state.skills[skill], column) for column in expected["columns"]]
            for skill in expected["skill_order"]
        ] == step["skills"]


def test_failed_and_replayed_answers_leave_original_state_intact():
    engine = AdaptiveEngine(json.loads(PUBLISHED_PACK.read_text(encoding="utf-8")))
    initial = engine.initial_state()

    with pytest.raises(UnexpectedTask):
        engine.apply(initial, "d-02", "missing", False)
    with pytest.raises(InvalidOption):
        engine.apply(initial, "d-01", "missing", False)

    updated, correct = engine.apply(initial, "d-01", "o-b", False)
    assert correct
    with pytest.raises(UnexpectedTask):
        engine.apply(updated, "d-01", "o-b", False)

    assert initial == engine.initial_state()
    assert initial.skills["locate_information"] == SkillState()
    assert updated.skills["locate_information"] == SkillState(e=2, n=1)
    assert engine.next_task_id(updated) == "d-02"


@pytest.mark.parametrize("level", [1, 3])
def test_streak_resets_when_level_is_already_at_the_boundary(level):
    pack = json.loads((FIXTURES / "packs/engine-only.v1.json").read_text(encoding="utf-8"))
    template = pack["tasks"][-1]
    for task_id in ("p-li-04", "p-li-05"):
        pack["tasks"].append({**template, "id": task_id, "difficulty": level})

    engine = AdaptiveEngine(pack)
    state = engine.initial_state()
    route = [("d-01", "o-a" if level == 1 else "o-b"), ("d-02", "o-a"), ("d-03", "o-c")]
    if level == 3:
        route.extend([("p-li-01", "o-a"), ("p-li-02", "o-c"), ("p-li-03", "o-d"), ("p-li-04", "o-d")])
    else:
        route.extend([("p-li-04", "o-a"), ("p-li-05", "o-a")])

    for task_id, option_id in route:
        state, _ = engine.apply(state, task_id, option_id, False)

    progress = state.skills["locate_information"]
    assert progress.level == level
    assert progress.correct_streak == progress.incorrect_streak == 0
