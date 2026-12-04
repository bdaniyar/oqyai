import argparse
import asyncio
import json
import os
from pathlib import Path
from typing import Any

from jsonschema import ValidationError
from sqlalchemy import insert, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import PackVersion, Passage, Skill, Task
from app.db.session import make_engine
from app.review_gate import review_blocker
from app.wire import REPO_ROOT, validate_wire

PACK_LIMIT_BYTES = 128 * 1024
DEFAULT_PACK = REPO_ROOT / "contracts/fixtures/packs/reading-ru-demo.v1.json"


class PackValidationError(ValueError):
    """The pack cannot be published."""


class PackVersionConflict(ValueError):
    """A different snapshot already owns this pack ID and version."""


def validate_pack(pack: dict[str, Any]) -> None:
    validate_wire("Pack", pack)
    try:
        size = len(json.dumps(pack, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise PackValidationError("Pack contains text that cannot be encoded as UTF-8.") from exc
    if size > PACK_LIMIT_BYTES:
        raise PackValidationError("Pack exceeds the 128 KiB UTF-8 publication limit.")

    passages = {passage["id"]: passage for passage in pack["passages"]}
    tasks = {task["id"]: task for task in pack["tasks"]}
    if len(passages) != len(pack["passages"]) or len(tasks) != len(pack["tasks"]):
        raise PackValidationError("Passage and task IDs must each be unique within a pack.")

    diagnostic_ids = pack["diagnostic_task_ids"]
    diagnostic_tasks = {task_id: task for task_id, task in tasks.items() if task["phase"] == "diagnostic"}
    if set(diagnostic_ids) != diagnostic_tasks.keys():
        raise PackValidationError("Diagnostic order must reference exactly the diagnostic tasks.")
    if [diagnostic_tasks[task_id]["skill"] for task_id in diagnostic_ids] != pack["skills"]:
        raise PackValidationError("Diagnostic tasks must follow the pack skill order.")
    if any(task["difficulty"] != 2 for task in diagnostic_tasks.values()):
        raise PackValidationError("Each diagnostic task must be level 2.")

    practice_skills = {task["skill"] for task in tasks.values() if task["phase"] == "practice"}
    if practice_skills != set(pack["skills"]):
        raise PackValidationError("Each skill must have at least one practice task.")

    for task in tasks.values():
        passage = passages.get(task["passage_id"])
        if passage is None:
            raise PackValidationError("Each task must reference a passage in the same pack.")
        options = {option["id"] for option in task["options"]}
        if len(options) != len(task["options"]) or task["correct_option_id"] not in options:
            raise PackValidationError("Option IDs must be unique and include the correct option.")
        if task["evidence"]["quote"] not in passage["text"]:
            raise PackValidationError("Each evidence quote must occur in its referenced passage.")


async def _snapshot(session: AsyncSession, version: PackVersion) -> dict[str, Any]:
    passages = await session.scalars(
        select(Passage)
        .where(Passage.pack_id == version.pack_id, Passage.pack_version == version.pack_version)
        .order_by(Passage.position)
    )
    task_rows = await session.scalars(
        select(Task)
        .where(Task.pack_id == version.pack_id, Task.pack_version == version.pack_version)
        .order_by(Task.position)
    )
    tasks = list(task_rows)
    skills_by_task = {task.task_id: task.skill for task in tasks}
    return {
        "schema_version": version.schema_version,
        "engine_version": version.engine_version,
        "pack_id": version.pack_id,
        "pack_version": version.pack_version,
        "language": version.language,
        "grade_band": version.grade_band,
        "skills": [skills_by_task[task_id] for task_id in version.diagnostic_task_ids],
        "diagnostic_task_ids": version.diagnostic_task_ids,
        "passages": [
            {"id": passage.passage_id, "title": passage.title, "text": passage.text, "source": passage.source}
            for passage in passages
        ],
        "tasks": [
            {
                "id": task.task_id,
                "passage_id": task.passage_id,
                "phase": task.phase,
                "skill": task.skill,
                "difficulty": task.difficulty,
                "question": task.question,
                "options": task.options,
                "correct_option_id": task.correct_option_id,
                "hint": task.hint,
                "explanation": task.explanation,
                "evidence": task.evidence,
            }
            for task in tasks
        ],
    }


async def get_pack(session: AsyncSession, pack_id: str, pack_version: int) -> dict[str, Any] | None:
    version = await session.get(PackVersion, (pack_id, pack_version))
    if version is None or not version.published:
        return None
    return await _snapshot(session, version)


async def get_demo_pack(session: AsyncSession, language: str) -> dict[str, Any] | None:
    version = await session.scalar(
        select(PackVersion)
        .where(PackVersion.language == language, PackVersion.published.is_(True))
        .order_by(PackVersion.pack_version.desc(), PackVersion.pack_id)
        .limit(1)
    )
    return await _snapshot(session, version) if version is not None else None


async def import_pack(session: AsyncSession, pack: dict[str, Any]) -> bool:
    """Publish once, or confirm an identical version; the caller owns the transaction."""

    validate_pack(pack)
    identity = {"pack_id": pack["pack_id"], "pack_version": int(pack["pack_version"])}
    inserted = await session.scalar(
        pg_insert(PackVersion)
        .values(
            **identity,
            schema_version=int(pack["schema_version"]),
            engine_version=int(pack["engine_version"]),
            language=pack["language"],
            grade_band=pack["grade_band"],
            diagnostic_task_ids=pack["diagnostic_task_ids"],
            published=True,
        )
        .on_conflict_do_nothing(index_elements=[PackVersion.pack_id, PackVersion.pack_version])
        .returning(PackVersion.pack_id)
    )
    if inserted is None:
        existing = await get_pack(session, **identity)
        if existing == pack:
            return False
        raise PackVersionConflict("Pack version already exists. Publish different content under a new version.")

    await session.execute(
        pg_insert(Skill).on_conflict_do_nothing(index_elements=[Skill.skill]),
        [{"skill": skill} for skill in pack["skills"]],
    )
    await session.execute(
        insert(Passage),
        [
            {
                **identity,
                "position": position,
                "passage_id": passage["id"],
                "title": passage["title"],
                "text": passage["text"],
                "source": passage["source"],
            }
            for position, passage in enumerate(pack["passages"])
        ],
    )
    await session.execute(
        insert(Task),
        [
            {
                **identity,
                "position": position,
                "task_id": task["id"],
                "passage_id": task["passage_id"],
                "phase": task["phase"],
                "skill": task["skill"],
                "difficulty": int(task["difficulty"]),
                "question": task["question"],
                "options": task["options"],
                "correct_option_id": task["correct_option_id"],
                "hint": task["hint"],
                "explanation": task["explanation"],
                "evidence": task["evidence"],
            }
            for position, task in enumerate(pack["tasks"])
        ],
    )
    return True


async def _seed(database_url: str, pack: dict[str, Any]) -> bool:
    engine = make_engine(database_url)
    try:
        async with AsyncSession(engine) as session, session.begin():
            return await import_pack(session, pack)
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish a validated, immutable OqyAI pack.")
    parser.add_argument("--file", type=Path, default=DEFAULT_PACK, help="Reviewed Pack JSON file")
    args = parser.parse_args()
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        parser.error("Set DATABASE_URL before importing a pack.")

    try:
        pack = json.loads(args.file.read_text(encoding="utf-8"))
        blocker = review_blocker(args.file, pack)
        if blocker:
            parser.exit(1, f"Refusing to publish: {blocker}.\n")
        inserted = asyncio.run(_seed(database_url, pack))
    except ValidationError as exc:
        parser.exit(1, f"Invalid Pack schema at {exc.json_path}.\n")
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Pack import failed: {exc}\n")
    except SQLAlchemyError as exc:
        parser.exit(1, f"Pack import failed with a database error ({type(exc).__name__}).\n")

    result = "Published" if inserted else "Already published"
    print(f"{result} {pack['pack_id']} version {pack['pack_version']}.")


if __name__ == "__main__":
    main()
