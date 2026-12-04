"""Pack checks: canonical schema, publication invariants and an engine walk-through.

The engine replica follows contracts/adaptive-engine.md and is verified against
the shared golden traces in the test suite.
"""

from __future__ import annotations

import json
from typing import Any

from .common import MAX_PACK_BYTES, SKILLS
from .schema import schema_errors


def pack_bytes(pack: dict[str, Any]) -> int:
    pretty = len((json.dumps(pack, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    compact = len(json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return max(pretty, compact)


def pack_errors(pack: Any) -> list[str]:
    errors = [f"schema: {error}" for error in schema_errors("Pack", pack)]
    if errors:
        return errors
    passages = {passage["id"]: passage for passage in pack["passages"]}
    if len(passages) != len(pack["passages"]):
        errors.append("duplicate passage ids")
    tasks: dict[str, dict[str, Any]] = {}
    for task in pack["tasks"]:
        if task["id"] in tasks:
            errors.append(f"duplicate task id {task['id']}")
        tasks[task["id"]] = task
        option_ids = [option["id"] for option in task["options"]]
        if len(set(option_ids)) != len(option_ids):
            errors.append(f"{task['id']}: duplicate option ids")
        if task["correct_option_id"] not in option_ids:
            errors.append(f"{task['id']}: correct option missing")
        passage = passages.get(task["passage_id"])
        if passage is None:
            errors.append(f"{task['id']}: unknown passage {task['passage_id']}")
        elif task["evidence"]["quote"] not in passage["text"]:
            errors.append(f"{task['id']}: evidence quote not found in passage")
    diagnostic = pack["diagnostic_task_ids"]
    for index, task_id in enumerate(diagnostic):
        task = tasks.get(task_id)
        if not task or task["phase"] != "diagnostic" or task["skill"] != SKILLS[index] or task["difficulty"] != 2:
            errors.append("diagnostic_task_ids must list one level-2 diagnostic task per skill in skill order")
            break
    listed = set(diagnostic)
    if any(task["phase"] == "diagnostic" and task["id"] not in listed for task in tasks.values()):
        errors.append("every diagnostic task must be listed in diagnostic_task_ids")
    for skill in SKILLS:
        if not any(task["phase"] == "practice" and task["skill"] == skill for task in tasks.values()):
            errors.append(f"skill {skill} has no practice task")
    size = pack_bytes(pack)
    if size > MAX_PACK_BYTES:
        errors.append(f"pack is {size} bytes, limit {MAX_PACK_BYTES}")
    return errors


# ---------------------------------------------------------------- engine v1


def initial_state() -> dict[str, Any]:
    return {
        "skills": {skill: {"e": 0, "n": 0, "level": 2, "correct_streak": 0, "incorrect_streak": 0} for skill in SKILLS},
        "solved": [],
    }


def _weaker(a: dict[str, int], b: dict[str, int]) -> bool:
    if a["n"] == 0 or b["n"] == 0:
        return a["n"] == 0 and b["n"] != 0
    return a["e"] * b["n"] < b["e"] * a["n"]


def next_task_id(pack: dict[str, Any], state: dict[str, Any]) -> str | None:
    solved = set(state["solved"])
    pending = [task_id for task_id in pack["diagnostic_task_ids"] if task_id not in solved]
    if pending:
        return pending[0]
    best = None
    for skill in SKILLS:
        if any(t["phase"] == "practice" and t["skill"] == skill and t["id"] not in solved for t in pack["tasks"]):
            if best is None or _weaker(state["skills"][skill], state["skills"][best]):
                best = skill
    if best is None:
        return None
    level = state["skills"][best]["level"]
    candidates = [t for t in pack["tasks"] if t["phase"] == "practice" and t["skill"] == best and t["id"] not in solved]
    # str comparison in Python is by code point, i.e. ASCII order for valid ids.
    candidates.sort(key=lambda t: (abs(t["difficulty"] - level), t["difficulty"], t["id"]))
    return candidates[0]["id"]


def apply_answer(pack: dict[str, Any], state: dict[str, Any], task_id: str, option_id: str, hint_used: bool) -> dict[str, Any]:
    if next_task_id(pack, state) != task_id:
        raise ValueError(f"unexpected task {task_id}")
    task = next(t for t in pack["tasks"] if t["id"] == task_id)
    if option_id not in {option["id"] for option in task["options"]}:
        raise ValueError(f"unknown option {option_id}")
    new = json.loads(json.dumps(state))
    skill = new["skills"][task["skill"]]
    correct = option_id == task["correct_option_id"]
    skill["e"] += (1 if hint_used else 2) if correct else 0
    skill["n"] += 1
    if task["phase"] == "diagnostic":
        skill["level"] = 2 if correct else 1
        skill["correct_streak"] = skill["incorrect_streak"] = 0
    elif task["difficulty"] != skill["level"]:
        skill["correct_streak"] = skill["incorrect_streak"] = 0
    elif correct and not hint_used:
        skill["correct_streak"] += 1
        skill["incorrect_streak"] = 0
        if skill["correct_streak"] >= 2:
            skill["level"] = min(3, skill["level"] + 1)
            skill["correct_streak"] = 0
    elif correct:
        skill["correct_streak"] = skill["incorrect_streak"] = 0
    else:
        skill["incorrect_streak"] += 1
        skill["correct_streak"] = 0
        if skill["incorrect_streak"] >= 2:
            skill["level"] = max(1, skill["level"] - 1)
            skill["incorrect_streak"] = 0
    new["solved"].append(task_id)
    return new


def engine_walk_errors(pack: dict[str, Any]) -> list[str]:
    """Plays all-correct, all-wrong and hinted routes; each must visit every task and end."""
    errors = []
    tasks = {task["id"]: task for task in pack["tasks"]}
    strategies = {
        "all-correct": lambda t, i: (t["correct_option_id"], False),
        "all-wrong": lambda t, i: (next(o["id"] for o in t["options"] if o["id"] != t["correct_option_id"]), False),
        "hinted-alternating": lambda t, i: (t["correct_option_id"] if i % 2 else t["options"][0]["id"], i % 3 == 0),
    }
    for name, choose in strategies.items():
        state = initial_state()
        for step in range(len(tasks) + 1):
            task_id = next_task_id(pack, state)
            if task_id is None:
                break
            option, hint = choose(tasks[task_id], step)
            state = apply_answer(pack, state, task_id, option, hint)
        if set(state["solved"]) != set(tasks) or next_task_id(pack, state) is not None:
            errors.append(f"engine route {name} did not visit every task exactly once")
    return errors
