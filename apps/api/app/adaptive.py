from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any


class UnexpectedTask(ValueError):
    """The answer is for a task other than the next one in the route."""


class InvalidOption(ValueError):
    """The selected option is absent from the expected task."""


@dataclass(frozen=True)
class SkillState:
    e: int = 0
    n: int = 0
    level: int = 2
    correct_streak: int = 0
    incorrect_streak: int = 0


@dataclass(frozen=True)
class EngineState:
    skills: Mapping[str, SkillState]
    solved_task_ids: tuple[str, ...] = ()


@dataclass(frozen=True)
class _Task:
    task_id: str
    skill: str
    difficulty: int
    phase: str
    correct_option_id: str
    option_ids: frozenset[str]


class AdaptiveEngine:
    """Version 1 of the route and scoring rules for a validated pack."""

    def __init__(self, pack: dict[str, Any]):
        self._skill_order = tuple(pack["skills"])
        self._diagnostic_ids = tuple(pack["diagnostic_task_ids"])
        self._tasks = {
            task["id"]: _Task(
                task_id=task["id"],
                skill=task["skill"],
                difficulty=int(task["difficulty"]),
                phase=task["phase"],
                correct_option_id=task["correct_option_id"],
                option_ids=frozenset(option["id"] for option in task["options"]),
            )
            for task in pack["tasks"]
        }

    def initial_state(self) -> EngineState:
        return EngineState(MappingProxyType({skill: SkillState() for skill in self._skill_order}))

    def next_task_id(self, state: EngineState) -> str | None:
        if len(state.solved_task_ids) < len(self._diagnostic_ids):
            return self._diagnostic_ids[len(state.solved_task_ids)]

        solved = set(state.solved_task_ids)
        weakest: SkillState | None = None
        selected: _Task | None = None
        for skill in self._skill_order:
            candidates = [
                task
                for task in self._tasks.values()
                if task.skill == skill and task.phase == "practice" and task.task_id not in solved
            ]
            if not candidates:
                continue
            progress = state.skills[skill]
            # Diagnostics guarantee a nonzero denominator. Cross products keep the comparison exact.
            if weakest is not None and progress.e * weakest.n >= weakest.e * progress.n:
                continue
            weakest = progress
            selected = min(
                candidates,
                key=lambda task: (abs(task.difficulty - progress.level), task.difficulty, task.task_id),
            )
        return selected.task_id if selected is not None else None

    def apply(
        self, state: EngineState, task_id: str, selected_option_id: str, hint_used: bool
    ) -> tuple[EngineState, bool]:
        if self.next_task_id(state) != task_id:
            raise UnexpectedTask("Answer does not match the next task.")
        task = self._tasks[task_id]
        if selected_option_id not in task.option_ids:
            raise InvalidOption("Selected option does not belong to this task.")

        correct = selected_option_id == task.correct_option_id
        progress = _score(state.skills[task.skill], task, correct, hint_used)
        return EngineState(
            skills=MappingProxyType({**state.skills, task.skill: progress}),
            solved_task_ids=(*state.solved_task_ids, task_id),
        ), correct


def _score(progress: SkillState, task: _Task, correct: bool, hint_used: bool) -> SkillState:
    level = progress.level
    correct_streak = incorrect_streak = 0

    if task.phase == "diagnostic":
        level = 2 if correct else 1
    elif task.difficulty == level:
        if correct and not hint_used:
            correct_streak = progress.correct_streak + 1
        elif not correct:
            incorrect_streak = progress.incorrect_streak + 1

        if correct_streak == 2:
            level = min(3, level + 1)
            correct_streak = 0
        elif incorrect_streak == 2:
            level = max(1, level - 1)
            incorrect_streak = 0

    points = 2 - int(hint_used) if correct else 0
    return SkillState(
        e=progress.e + points,
        n=progress.n + 1,
        level=level,
        correct_streak=correct_streak,
        incorrect_streak=incorrect_streak,
    )
