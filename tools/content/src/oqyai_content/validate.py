"""Deterministic checks of an AI draft. Semantic correctness is left to the human editor.

Errors block approval and publication. Warnings are shown to the editor.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .prompt import GenerationRequest
from .schema import schema_errors

MIN_QUOTE_CHARS = 12


@dataclass
class ValidationReport:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors

    def to_dict(self) -> dict[str, Any]:
        return {"ok": self.ok, "errors": self.errors, "warnings": self.warnings}


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().casefold().rstrip(".!?…")


def validate_draft(draft: Any, request: GenerationRequest) -> ValidationReport:
    report = ValidationReport()
    errors = schema_errors("AIDraft", draft)
    if errors:
        # Shape is unknown: report schema problems only, nothing else is safe to read.
        report.errors.extend(f"schema: {error}" for error in errors)
        return report

    passage = draft["passage"]
    if passage["source_id"] != request.source_id:
        report.errors.append(f"source_id changed: {passage['source_id']!r} != {request.source_id!r}")
    if passage["text"] != request.text:
        report.errors.append("passage.text differs from the supplied source text")
    if passage["title"] != request.title:
        report.errors.append(f"passage.title differs from the supplied title: {passage['title']!r}")
    for key in ("skill", "difficulty", "grade", "language"):
        if draft[key] != getattr(request, key):
            report.errors.append(f"{key} mismatch: draft {draft[key]!r}, requested {getattr(request, key)!r}")

    options = draft["options"]
    ids = [option["id"] for option in options]
    if len(set(ids)) != len(ids):
        report.errors.append(f"duplicate option ids: {ids}")
    texts = [_norm(option["text"]) for option in options]
    if len(set(texts)) != len(texts):
        report.errors.append("duplicate option texts")
    correct = next((option for option in options if option["id"] == draft["correct_option_id"]), None)
    if correct is None:
        report.errors.append(f"correct_option_id {draft['correct_option_id']!r} is not among the options")

    quote = draft["evidence"]["quote"]
    if quote not in passage["text"]:
        report.errors.append("evidence.quote is not an exact substring of passage.text")
    elif len(quote.strip()) < MIN_QUOTE_CHARS:
        report.errors.append("evidence.quote is too short to support an answer")

    if correct is not None:
        answer = _norm(correct["text"])
        if len(answer) >= 4 and answer in _norm(draft["question"]):
            report.errors.append("answer leakage: the correct option text appears in the question")
        if len(answer) >= 4 and answer in _norm(draft["hint"]):
            report.errors.append("answer leakage: the hint contains the correct option text")
        distractors = [len(option["text"]) for option in options if option is not correct]
        if distractors and len(correct["text"]) > 1.8 * (sum(distractors) / len(distractors)):
            report.warnings.append("the correct option is much longer than the distractors")
        if all(len(correct["text"]) >= length for length in distractors) and len(correct["text"]) > max(distractors) + 25:
            report.warnings.append("the correct option is the longest by a wide margin")
    if _norm(draft["question"]) in _norm(passage["text"]):
        report.warnings.append("the question is copied from the passage")
    return report
