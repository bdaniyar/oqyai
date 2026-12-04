"""Release review gate for Kazakh packs: the backend counterpart of apps/web/src/i18n/review-gate.ts.

Both implementations answer the same questions and are checked against the same
vectors (content/review-gate-vectors.v1.json). A Kazakh pack is published only when
human review or a captain-authorized AI pilot covers every task and is
bound to the exact bytes of the pack and of the interface dictionary. A missing,
unreadable, pending, partial or stale review manifest blocks publication.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

REVIEW_CHECKS = (
    "text_language",
    "single_answer",
    "distractors",
    "hint",
    "explanation",
    "evidence",
    "age_appropriate",
    "skill_and_level",
)
REPO_ROOT = Path(__file__).resolve().parents[3]
DICTIONARY_FILE = REPO_ROOT / "apps/web/src/i18n/kk.ts"
GATED_LANGUAGES = {"kk"}
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}")


@dataclass(frozen=True)
class ReviewInputs:
    pack_id: str
    pack_version: int
    pack_task_ids: tuple[str, ...]
    pack_sha256: str
    dictionary_sha256: str


@dataclass(frozen=True)
class ReviewVerdict:
    approved: bool
    claims_approval: bool
    problems: tuple[str, ...]
    pilot: bool = False


def _same_keys(value: Any, keys: tuple[str, ...]) -> bool:
    return isinstance(value, dict) and len(value) == len(keys) and all(key in value for key in keys)


def _valid_date(value: Any) -> bool:
    if not isinstance(value, str) or not _DATE.match(value):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def verify_review(manifest: Any, inputs: ReviewInputs) -> ReviewVerdict:
    if not isinstance(manifest, dict):
        return ReviewVerdict(False, False, ("manifest is not an object",))
    problems: list[str] = []
    pilot = manifest.get("status") == "pilot_approved"
    claims = pilot or manifest.get("status") == "approved"
    if not claims:
        problems.append(f"status is {manifest.get('status')}")

    if (
        manifest.get("pack_id") != inputs.pack_id
        or type(manifest.get("pack_version")) is not int
        or manifest.get("pack_version") != inputs.pack_version
        or manifest.get("language") != "kk"
    ):
        problems.append("manifest describes a different pack")

    review = manifest.get("review") if isinstance(manifest.get("review"), dict) else {}
    if pilot:
        ai = manifest.get("pilot_review") if isinstance(manifest.get("pilot_review"), dict) else {}
        if (
            ai.get("method") != "ai"
            or not isinstance(ai.get("reviewed_by"), str)
            or not ai["reviewed_by"].strip()
            or not _valid_date(ai.get("reviewed_at"))
        ):
            problems.append("pilot AI review is missing or incomplete")
        if (
            ai.get("authorized_role") != "captain"
            or not isinstance(ai.get("authorized_by"), str)
            or not ai["authorized_by"].strip()
            or not _valid_date(ai.get("authorized_at"))
        ):
            problems.append("pilot release lacks the captain's authorization")
        if any(key not in review or review[key] is not None for key in ("reviewer", "reviewed_at")):
            problems.append("pilot manifest must leave human review unfilled")
    else:
        reviewer = review.get("reviewer")
        if not isinstance(reviewer, str) or not reviewer.strip():
            problems.append("reviewer name is missing")
        if not _valid_date(review.get("reviewed_at")):
            problems.append("review date is missing or invalid")

    if not _same_keys(manifest.get("checklist_items"), REVIEW_CHECKS):
        problems.append("checklist items differ from the eight named checks")

    tasks = manifest.get("tasks") if isinstance(manifest.get("tasks"), list) else []
    ids = [task.get("task_id") if isinstance(task, dict) else None for task in tasks]
    if ids != list(inputs.pack_task_ids):
        problems.append("reviewed tasks do not match the pack tasks exactly")
    for index, task in enumerate(tasks):
        entry = task if isinstance(task, dict) else {}
        if pilot:
            human_checks = entry.get("checks")
            if not _same_keys(human_checks, REVIEW_CHECKS) or any(
                value is not None for value in human_checks.values()
            ):
                problems.append(f"task {ids[index]}: pilot must leave human checks unfilled")
        checks = entry.get("ai_checks" if pilot else "checks")
        if not _same_keys(checks, REVIEW_CHECKS):
            problems.append(f"task #{index + 1}: checks differ from the eight named checks")
        elif not all(checks[key] is True for key in REVIEW_CHECKS):
            problems.append(f"task {ids[index]}: not every check is approved")

    if manifest.get("pack_sha256") != inputs.pack_sha256:
        problems.append("pack bytes changed after the review")
    dictionary = manifest.get("ui_dictionary") if isinstance(manifest.get("ui_dictionary"), dict) else {}
    if dictionary.get("sha256") != inputs.dictionary_sha256:
        problems.append("interface dictionary changed after the review")
    if pilot and ("reviewed" not in dictionary or dictionary["reviewed"] is not None):
        problems.append("pilot must leave human dictionary review unfilled")
    if dictionary.get("ai_reviewed" if pilot else "reviewed") is not True:
        problems.append("interface dictionary is not approved")

    approved = claims and not problems
    return ReviewVerdict(approved, claims, tuple(problems), pilot=approved and pilot)


def review_manifest_path(pack_file: Path, pack: dict[str, Any]) -> Path:
    """content/reviews/<pack_id>.v<version>.review.json next to the pack's content directory."""
    return pack_file.resolve().parent.parent / "reviews" / f"{pack['pack_id']}.v{pack['pack_version']}.review.json"


def review_blocker(pack_file: Path, pack: dict[str, Any], *, dictionary_file: Path = DICTIONARY_FILE) -> str | None:
    """Why this pack must not be published, or None when it may be.

    Gated (Kazakh) packs need complete, current human or authorized pilot review; a missing manifest
    blocks. Other packs are only held back when they carry a review manifest that is
    not approved or no longer matches their bytes.
    """
    label = f"{pack['pack_id']} v{pack['pack_version']}"
    gated = pack.get("language") in GATED_LANGUAGES
    path = review_manifest_path(pack_file, pack)
    if not path.is_file():
        return f"{label} has no Kazakh release review manifest ({path.name})" if gated else None
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return f"{label} has an unreadable review manifest ({path.name})"

    if not gated:
        if not isinstance(manifest, dict) or manifest.get("status") != "approved":
            status = manifest.get("status") if isinstance(manifest, dict) else None
            return f"{label} is not approved by human review ({status})"
        if manifest.get("pack_sha256") != hashlib.sha256(pack_file.read_bytes()).hexdigest():
            return f"{label} changed after its human review"
        return None

    try:
        dictionary_sha = hashlib.sha256(dictionary_file.read_bytes()).hexdigest()
    except OSError:
        return f"{label}: the interface dictionary is not available to verify the review"
    inputs = ReviewInputs(
        pack_id=pack["pack_id"],
        pack_version=int(pack["pack_version"]),
        pack_task_ids=tuple(task["id"] for task in pack["tasks"]),
        pack_sha256=hashlib.sha256(pack_file.read_bytes()).hexdigest(),
        dictionary_sha256=dictionary_sha,
    )
    verdict = verify_review(manifest, inputs)
    if verdict.approved:
        return None
    return f"{label} is not approved for release: " + "; ".join(verdict.problems)
