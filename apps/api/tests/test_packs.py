import json

import pytest
from jsonschema import ValidationError

from app.packs import DEFAULT_PACK, PackValidationError, validate_pack


@pytest.fixture
def pack():
    return json.loads(DEFAULT_PACK.read_text(encoding="utf-8"))


def test_valid_publication_accepts_canonical_pack(pack):
    validate_pack(pack)


def test_publication_rejects_engine_only_pack():
    engine_only = DEFAULT_PACK.with_name("engine-only.v1.json")
    with pytest.raises(PackValidationError, match="practice task"):
        validate_pack(json.loads(engine_only.read_text(encoding="utf-8")))


def test_publication_requires_wire_shape(pack):
    pack["pack_version"] = "1"
    with pytest.raises(ValidationError):
        validate_pack(pack)


def test_publication_requires_diagnostic_skill_order(pack):
    pack["diagnostic_task_ids"].reverse()
    with pytest.raises(PackValidationError, match="skill order"):
        validate_pack(pack)


def test_publication_requires_diagnostic_difficulty(pack):
    pack["tasks"][0]["difficulty"] = 1
    with pytest.raises(PackValidationError, match="level 2"):
        validate_pack(pack)


def test_publication_rejects_task_with_unknown_passage(pack):
    pack["tasks"][0]["passage_id"] = "missing"
    with pytest.raises(PackValidationError, match="reference a passage"):
        validate_pack(pack)


def test_publication_requires_unique_option_ids(pack):
    options = pack["tasks"][0]["options"]
    options[0]["id"] = options[1]["id"]
    with pytest.raises(PackValidationError, match="Option IDs must be unique"):
        validate_pack(pack)


def test_publication_requires_evidence_from_referenced_passage(pack):
    pack["tasks"][0]["evidence"]["quote"] = "This text is absent from the passage."
    with pytest.raises(PackValidationError, match="evidence quote"):
        validate_pack(pack)


def test_publication_limits_utf8_bytes_not_character_count(pack):
    passage = pack["passages"][0]
    pack["passages"].extend(
        {**passage, "id": f"long-{index}", "text": "ә" * 1800} for index in range(40)
    )
    with pytest.raises(PackValidationError, match="128 KiB"):
        validate_pack(pack)
