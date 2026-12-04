"""publish: approved drafts + valid base pack -> new immutable pack version + review manifest."""

from __future__ import annotations

import copy
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .common import (
    CANONICAL_PACKS,
    PACKS_DIR,
    REPO_ROOT,
    REVIEWS_DIR,
    ContentError,
    dump_json,
    read_json,
    sha256_text,
    write_json,
)
from .packcheck import engine_walk_errors, pack_bytes, pack_errors
from .review import CHECKLIST, load_draft, task_id_for


class PublishError(ContentError):
    exit_code = 6


def _existing_versions(pack_id: str, *dirs: Path) -> set[int]:
    versions = set()
    for directory in dirs:
        if not directory.exists():
            continue
        for path in directory.glob("*.json"):
            try:
                data = read_json(path)
            except (ValueError, OSError):
                continue
            if isinstance(data, dict) and data.get("pack_id") == pack_id and isinstance(data.get("pack_version"), int):
                versions.add(data["pack_version"])
    return versions


def approved_task(review_path: Path, *, allow_test_provider: bool, catalog_path: Path | None) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    review = read_json(review_path)
    if review.get("decision") != "approved":
        raise PublishError(f"{review_path.name}: decision is {review.get('decision')!r}, not approved")
    if set(review.get("checklist", {})) != {key for key, _ in CHECKLIST} or not all(review["checklist"].values()):
        raise PublishError(f"{review_path.name}: editorial checklist is incomplete")
    if not str(review.get("reviewer", "")).strip():
        raise PublishError(f"{review_path.name}: reviewer is missing")
    draft_path = Path(review["draft_file"])
    draft_path = draft_path if draft_path.is_absolute() else REPO_ROOT / draft_path
    loaded = load_draft(draft_path, catalog_path)
    if loaded.draft_sha256 != review["draft_sha256"]:
        raise PublishError(f"{review_path.name}: draft changed after approval; it must be reviewed again")
    if task_id_for(loaded.envelope) != review["task_id"]:
        raise PublishError(f"{review_path.name}: task id does not match the draft")
    if not loaded.report.ok:
        raise PublishError(f"{review_path.name}: draft no longer passes validation: {loaded.report.errors}")
    if not loaded.envelope["generation"]["live"] and not allow_test_provider:
        raise PublishError(f"{review_path.name}: draft comes from a test provider and cannot be published")
    return review, loaded.envelope, {"review_file": review_path, "draft_file": draft_path}


def publish(
    base_path: Path,
    review_paths: list[Path],
    *,
    out_dir: Path = PACKS_DIR,
    reviews_dir: Path = REVIEWS_DIR,
    version: int | None = None,
    allow_test_provider: bool = False,
    catalog_path: Path | None = None,
    now: datetime | None = None,
) -> tuple[Path, Path, dict[str, Any]]:
    if allow_test_provider and out_dir.resolve() == PACKS_DIR.resolve():
        raise PublishError("test-provider packs may not be written to content/packs")
    base = read_json(base_path)
    base_errors = pack_errors(base)
    if base_errors:
        raise PublishError(f"base pack is invalid: {base_errors[:3]}")
    if base["pack_id"] == "engine-only":
        raise PublishError("engine-only fixture must never be published")
    if not review_paths:
        raise PublishError("no approved reviews given")

    new_version = version if version is not None else base["pack_version"] + 1
    if new_version <= base["pack_version"]:
        raise PublishError(f"version {new_version} must be greater than base version {base['pack_version']}")
    taken = _existing_versions(base["pack_id"], out_dir, CANONICAL_PACKS)
    if new_version in taken:
        raise PublishError(f"{base['pack_id']} v{new_version} already exists; published versions are immutable")
    out_path = out_dir / f"{base['pack_id']}.v{new_version}.json"
    if out_path.exists():
        raise PublishError(f"{out_path} already exists")

    pack = copy.deepcopy(base)
    pack["pack_version"] = new_version
    passages_by_text = {passage["text"]: passage for passage in pack["passages"]}
    passage_ids = {passage["id"] for passage in pack["passages"]}
    task_ids = {task["id"] for task in pack["tasks"]}
    seen_questions = {(task["passage_id"], task["question"].strip().casefold()) for task in pack["tasks"]}
    manifest_tasks = []
    new_tasks = []

    for review_path in review_paths:
        review, envelope, files = approved_task(review_path, allow_test_provider=allow_test_provider, catalog_path=catalog_path)
        draft = envelope["draft"]
        if draft["language"] != pack["language"]:
            raise PublishError(f"{review_path.name}: language {draft['language']} differs from pack {pack['language']}")
        task_id = review["task_id"]
        if task_id in task_ids:
            raise PublishError(f"duplicate task id {task_id}")
        passage = passages_by_text.get(draft["passage"]["text"])
        if passage is None:
            passage_id = draft["passage"]["source_id"]
            if passage_id in passage_ids:
                raise PublishError(f"passage id {passage_id} already used for a different text")
            passage = {
                "id": passage_id,
                "title": draft["passage"]["title"],
                "text": draft["passage"]["text"],
                "source": {"kind": envelope["source"]["kind"], "reference": envelope["source"]["reference"]},
            }
            pack["passages"].append(passage)
            passages_by_text[passage["text"]] = passage
            passage_ids.add(passage_id)
        question_key = (passage["id"], draft["question"].strip().casefold())
        if question_key in seen_questions:
            raise PublishError(f"{task_id}: duplicate question for passage {passage['id']}")
        seen_questions.add(question_key)
        task_ids.add(task_id)
        new_tasks.append(
            {
                "id": task_id,
                "passage_id": passage["id"],
                "phase": "practice",
                "skill": draft["skill"],
                "difficulty": draft["difficulty"],
                "question": draft["question"],
                "options": draft["options"],
                "correct_option_id": draft["correct_option_id"],
                "hint": draft["hint"],
                "explanation": draft["explanation"],
                "evidence": draft["evidence"],
            }
        )
        manifest_tasks.append(
            {
                "task_id": task_id,
                "skill": draft["skill"],
                "difficulty": draft["difficulty"],
                "review_file": _relative(files["review_file"]),
                "draft_file": _relative(files["draft_file"]),
                "draft_sha256": review["draft_sha256"],
                "edited_after_generation": review["edited_after_generation"],
                "reviewer": review["reviewer"],
                "reviewed_at": review["reviewed_at"],
                "provenance": review["provenance"],
            }
        )

    pack["tasks"].extend(sorted(new_tasks, key=lambda task: task["id"]))
    if pack["diagnostic_task_ids"] != base["diagnostic_task_ids"]:
        raise PublishError("diagnostic order changed")
    errors = pack_errors(pack) + engine_walk_errors(pack)
    if errors:
        raise PublishError(f"published pack would be invalid: {errors}")

    manifest_path = reviews_dir / f"{pack['pack_id']}.v{new_version}.manifest.json"
    if manifest_path.exists():
        raise PublishError(f"{manifest_path} already exists")
    text = dump_json(pack)
    out_dir.mkdir(parents=True, exist_ok=True)
    with out_path.open("x", encoding="utf-8") as handle:
        handle.write(text)
    manifest = {
        "manifest_version": 1,
        "pack_id": pack["pack_id"],
        "pack_version": new_version,
        "language": pack["language"],
        "pack_file": _relative(out_path),
        "pack_sha256": sha256_text(text),
        "pack_bytes": pack_bytes(pack),
        "task_count": len(pack["tasks"]),
        "base": {
            "pack_file": _relative(base_path),
            "pack_version": base["pack_version"],
            "pack_sha256": sha256_text(base_path.read_text(encoding="utf-8")),
        },
        "published_at": (now or datetime.now(UTC)).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "test_provider_allowed": allow_test_provider,
        "ai_tasks": manifest_tasks,
    }
    write_json(manifest_path, manifest)
    return out_path, manifest_path, manifest


def _relative(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()
