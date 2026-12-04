"""review / approve: explicit human editorial decision bound to the draft hash."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any

from .common import REPO_ROOT, REVIEWS_DIR, SKILL_CODES, ContentError, read_json, sha256_json, sha256_text, write_json
from .generate import load_source
from .prompt import GenerationRequest
from .validate import ValidationReport, validate_draft

CHECKLIST: list[tuple[str, str]] = [
    ("single_answer", "Ровно один вариант однозначно верен и доказывается текстом"),
    ("distractors", "Неверные варианты правдоподобны, но опровергаются текстом"),
    ("skill_difficulty", "Задание проверяет заявленный навык и соответствует уровню сложности"),
    ("hint_explanation", "Подсказка помогает, не выдавая ответ; объяснение верное и понятное"),
    ("evidence", "Цитата точная и действительно подтверждает ответ"),
    ("age_language", "Язык грамотный, содержание уместно для учеников 7–9 классов"),
    ("source_rights", "Права на текст подтверждены (оригинал, лицензия или общественное достояние)"),
]


@dataclass
class LoadedDraft:
    path: Path
    envelope: dict[str, Any]
    draft_sha256: str
    report: ValidationReport


def draft_sha256(envelope: dict[str, Any]) -> str:
    return sha256_json({"draft": envelope["draft"], "request": envelope["request"]})


def task_id_for(envelope: dict[str, Any]) -> str:
    return f"ai-{SKILL_CODES[envelope['request']['skill']]}-{draft_sha256(envelope)[:8]}"


def _verify_editorial_revision(path: Path, envelope: dict[str, Any], revision: Any) -> None:
    if (
        not isinstance(revision, dict)
        or type(revision.get("revision_version")) is not int
        or revision["revision_version"] != 1
        or revision.get("approval_status") != "pending"
        or not isinstance(revision.get("changes"), list)
        or not revision["changes"]
        or not all(isinstance(change, str) and change.strip() for change in revision["changes"])
    ):
        raise ContentError("invalid editorial revision metadata")
    original_name = revision.get("original_file")
    if (
        not isinstance(original_name, str)
        or Path(original_name).name != original_name
        or Path(original_name).suffix != ".json"
        or original_name == path.name
    ):
        raise ContentError("editorial revision must point to an original JSON file beside it")
    try:
        original_bytes = path.with_name(original_name).read_bytes()
    except OSError:
        raise ContentError("editorial revision's original draft could not be read") from None
    if sha256(original_bytes).hexdigest() != revision.get("original_file_sha256"):
        raise ContentError("editorial revision's original file checksum has changed")
    try:
        original = json.loads(original_bytes)
        original_hash = draft_sha256(original)
        revised_hash = draft_sha256(envelope)
    except (KeyError, TypeError, ValueError):
        raise ContentError("editorial revision cannot resolve its draft hashes") from None

    generation = original.get("generation")
    if (
        original.get("envelope_version") != 1
        or "editorial_revision" in original
        or not isinstance(generation, dict)
        or original_hash != revision.get("original_draft_sha256")
        or original_hash != generation.get("model_output_sha256")
        or any(original.get(key) != envelope.get(key) for key in ("generation", "request", "source"))
    ):
        raise ContentError("editorial revision does not match the original generation provenance")
    if revised_hash == original_hash or revised_hash != revision.get("revised_draft_sha256"):
        raise ContentError("editorial revision's draft does not match its recorded checksum")


def load_draft(path: Path, catalog_path: Path | None = None) -> LoadedDraft:
    """Loads a draft envelope and re-runs every deterministic check against the source."""
    envelope = read_json(path)
    if not isinstance(envelope, dict) or envelope.get("envelope_version") != 1 or "draft" not in envelope:
        raise ContentError(f"{path} is not a draft envelope")
    if "editorial_revision" in envelope:
        _verify_editorial_revision(path, envelope, envelope["editorial_revision"])
    request = envelope["request"]
    source = load_source(request["source_id"], catalog_path)
    if sha256_text(source.text) != request["source_sha256"]:
        raise ContentError(f"source {source.source_id!r} changed since generation; regenerate the draft")
    generation_request = GenerationRequest(
        source.source_id, source.title, source.text, request["language"], request["grade"], request["skill"], request["difficulty"]
    )
    report = validate_draft(envelope["draft"], generation_request)
    return LoadedDraft(path, envelope, draft_sha256(envelope), report)


def render(loaded: LoadedDraft) -> str:
    env = loaded.envelope
    draft = env["draft"]
    gen = env["generation"]
    lines = [
        f"Черновик: {loaded.path.name}",
        f"Источник: {env['request']['source_id']} ({env['source']['kind']}) — {env['source']['reference']}",
        f"Навык: {draft['skill']} · сложность {draft['difficulty']} · класс {draft['grade']} · язык {draft['language']}",
        f"Генерация: {gen['provider']} / {gen['model']} · prompt {gen['prompt_version']} · "
        f"{'LIVE' if gen['live'] else 'ТЕСТОВЫЙ ПРОВАЙДЕР — не для публикации'}",
        "",
        f"Текст «{draft['passage']['title']}»:",
        draft["passage"]["text"],
        "",
        f"Вопрос: {draft['question']}",
    ]
    for option in draft["options"]:
        mark = "✓" if option["id"] == draft["correct_option_id"] else " "
        lines.append(f"  [{mark}] {option['id']}: {option['text']}")
    lines += [
        f"Подсказка: {draft['hint']}",
        f"Объяснение: {draft['explanation']}",
        f"Цитата: «{draft['evidence']['quote']}»",
        "",
        "Автоматическая проверка: " + ("пройдена" if loaded.report.ok else "НЕ ПРОЙДЕНА"),
    ]
    lines += [f"  ошибка: {error}" for error in loaded.report.errors]
    lines += [f"  предупреждение: {warning}" for warning in loaded.report.warnings]
    if revision := env.get("editorial_revision"):
        lines += [
            "",
            f"Редакторская версия от {revision['original_file']}",
            f"SHA-256 исходного файла: {revision['original_file_sha256']}",
            "При сохранении версия ожидала отдельного решения редактора.",
        ]
        lines.extend(f"  правка: {change}" for change in revision["changes"])
    elif loaded.draft_sha256 != gen["model_output_sha256"]:
        lines.append("  внимание: черновик изменён после генерации")
    return "\n".join(lines)


def _yes(answer: str) -> bool:
    return answer.strip().casefold() in {"y", "yes", "д", "да"}


def approve(
    path: Path,
    *,
    reviewer: str,
    ask: Callable[[str], str],
    say: Callable[[str], None] = print,
    reviews_dir: Path = REVIEWS_DIR,
    catalog_path: Path | None = None,
    now: datetime | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Interactive editorial review. Every checklist answer comes from the human via `ask`."""
    if not reviewer.strip():
        raise ContentError("reviewer name is required")
    loaded = load_draft(path, catalog_path)
    say(render(loaded))
    if not loaded.report.ok:
        raise ContentError("draft fails automatic validation and cannot be approved")

    say("")
    checklist: dict[str, bool] = {}
    for key, question in CHECKLIST:
        checklist[key] = _yes(ask(f"{question}? [да/нет] "))
    notes = ask("Комментарий редактора (Enter — пропустить): ").strip()
    if all(checklist.values()):
        decision = "approved" if _yes(ask("Одобрить задание для публикации? [да/нет] ")) else "rejected"
    else:
        decision = "rejected"
    if decision == "rejected" and not notes:
        notes = ask("Причина отклонения: ").strip() or "not specified"

    env = loaded.envelope
    gen = env["generation"]
    task_id = task_id_for(env)
    record = {
        "review_version": 1,
        "task_id": task_id,
        "decision": decision,
        "reviewer": reviewer.strip(),
        "reviewed_at": (now or datetime.now(UTC)).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "draft_file": _relative(path),
        "draft_sha256": loaded.draft_sha256,
        "edited_after_generation": loaded.draft_sha256 != gen["model_output_sha256"],
        "checklist": checklist,
        "notes": notes,
        "validation": loaded.report.to_dict(),
        "provenance": {
            "provider": gen["provider"],
            "model": gen["model"],
            "live": gen["live"],
            "prompt_version": gen["prompt_version"],
            "generated_at": gen["created_at"],
            "latency_ms": gen["latency_ms"],
            "usage": gen["usage"],
            "request_id": gen["request_id"],
            "source_id": env["request"]["source_id"],
            "source_kind": env["source"]["kind"],
            "source_reference": env["source"]["reference"],
        },
    }
    if revision := env.get("editorial_revision"):
        record["provenance"]["editorial_revision"] = {
            **revision,
            "original_file": _relative(path.with_name(revision["original_file"])),
        }
    out = reviews_dir / f"{task_id}.review.json"
    write_json(out, record)
    say(f"\nРешение «{decision}» сохранено: {out}")
    return out, record


def _relative(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()
