from __future__ import annotations

from typing import Any

import pytest

from oqyai_content.prompt import GenerationRequest
from oqyai_content.validate import validate_draft

from .conftest import FIXTURE_DRAFT


def request(**overrides: Any) -> GenerationRequest:
    passage = FIXTURE_DRAFT["passage"]
    values = {
        "source_id": passage["source_id"],
        "title": passage["title"],
        "text": passage["text"],
        "language": "ru",
        "grade": 7,
        "skill": "locate_information",
        "difficulty": 1,
    }
    values.update(overrides)
    return GenerationRequest(**values)


def test_shared_fixture_draft_is_valid(draft):
    report = validate_draft(draft, request())
    assert report.ok, report.errors


@pytest.mark.parametrize(
    ("name", "mutate"),
    [
        ("unknown top-level key", lambda d: d.update(extra=1)),
        ("missing hint", lambda d: d.pop("hint")),
        ("difficulty as string (no coercion)", lambda d: d.update(difficulty="1")),
        ("grade outside 7-9", lambda d: d.update(grade=10)),
        ("three options", lambda d: d["options"].pop()),
        ("unknown option id", lambda d: d["options"][0].update(id="o-z")),
        ("option with extra key", lambda d: d["options"][0].update(correct=True)),
        ("empty question", lambda d: d.update(question="")),
        ("question too long", lambda d: d.update(question="а" * 241)),
        ("hint too long", lambda d: d.update(hint="а" * 221)),
        ("draft schema version 2", lambda d: d.update(draft_schema_version=2)),
        ("passage source_id with newline", lambda d: d["passage"].update(source_id="demo\n")),
        ("not an object", None),
    ],
)
def test_malformed_drafts_fail_schema(draft, name, mutate):
    if mutate is None:
        draft = ["not", "a", "draft"]
    else:
        mutate(draft)
    report = validate_draft(draft, request())
    assert not report.ok
    assert all(error.startswith("schema:") for error in report.errors), name


def test_missing_correct_option_and_duplicate_ids(draft):
    draft["options"][3]["id"] = "o-a"  # o-d disappears, o-a duplicated
    draft["correct_option_id"] = "o-d"
    errors = validate_draft(draft, request()).errors
    assert any("duplicate option ids" in error for error in errors)
    assert any("not among the options" in error for error in errors)


def test_wrong_but_existing_answer_key_is_left_to_the_editor(draft):
    # o-c exists, so the draft is structurally valid even though the key is wrong.
    # Deterministic checks cannot prove semantics: the human checklist does.
    draft["correct_option_id"] = "o-c"
    assert validate_draft(draft, request()).ok


def test_duplicate_option_text_is_normalized(draft):
    draft["options"][2]["text"] = "  в 13:30. "
    assert any("duplicate option texts" in e for e in validate_draft(draft, request()).errors)


@pytest.mark.parametrize(
    ("field", "value", "fragment"),
    [
        ("source_id", "another-source", "source_id changed"),
        ("text", "Другой текст.", "passage.text differs"),
        ("title", "Другой заголовок", "passage.title differs"),
    ],
)
def test_wrong_source_is_rejected(draft, field, value, fragment):
    draft["passage"][field] = value
    assert any(fragment in e for e in validate_draft(draft, request()).errors)


@pytest.mark.parametrize(
    ("override", "fragment"),
    [
        ({"skill": "inference"}, "skill mismatch"),
        ({"difficulty": 2}, "difficulty mismatch"),
        ({"grade": 9}, "grade mismatch"),
        ({"language": "kk"}, "language mismatch"),
    ],
)
def test_wrong_metadata_is_rejected(draft, override, fragment):
    assert any(fragment in e for e in validate_draft(draft, request(**override)).errors)


def test_quote_must_be_exact_substring(draft):
    draft["evidence"]["quote"] = "Библиотека открывается в 13:00."  # paraphrase
    assert any("not an exact substring" in e for e in validate_draft(draft, request()).errors)


def test_quote_too_short(draft):
    draft["evidence"]["quote"] = "13:00"
    assert any("too short" in e for e in validate_draft(draft, request()).errors)


def test_answer_leakage_in_hint_and_question(draft):
    draft["hint"] = "Правильный ответ — в 13:30."
    draft["question"] = "Верно ли, что книгу можно взять в 13:30?"
    errors = validate_draft(draft, request()).errors
    assert any("hint contains" in e for e in errors)
    assert any("appears in the question" in e for e in errors)


def test_conspicuously_long_answer_is_a_warning(draft):
    draft["options"][1]["text"] = "В 13:30, потому что библиотека уже открыта, а занятие ещё не началось"
    report = validate_draft(draft, request())
    assert report.ok
    assert report.warnings
