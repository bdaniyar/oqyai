from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from oqyai_content.common import CONTRACTS
from oqyai_content.generate import CallBudget, Source, generate_one
from oqyai_content.providers import FakeProvider

FIXTURE_DRAFT = json.loads((CONTRACTS / "fixtures" / "ai" / "draft.v1.json").read_text(encoding="utf-8"))
DEMO_PACK_PATH = CONTRACTS / "fixtures" / "packs" / "reading-ru-demo.v1.json"
ENGINE_PACK_PATH = CONTRACTS / "fixtures" / "packs" / "engine-only.v1.json"


@pytest.fixture
def draft() -> dict[str, Any]:
    return copy.deepcopy(FIXTURE_DRAFT)


@pytest.fixture
def workspace(tmp_path: Path) -> dict[str, Path]:
    """Isolated catalog, drafts, reviews and packs directories."""
    sources = tmp_path / "sources"
    sources.mkdir()
    passage = FIXTURE_DRAFT["passage"]
    (sources / "library.txt").write_text(passage["text"] + "\n", encoding="utf-8")
    catalog = {
        "catalog_version": 1,
        "sources": [
            {
                "source_id": passage["source_id"],
                "title": passage["title"],
                "file": "library.txt",
                "language": "ru",
                "kind": "original",
                "reference": "Test fixture text",
            }
        ],
    }
    (sources / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    dirs = {"catalog": sources / "catalog.json", "drafts": tmp_path / "drafts", "reviews": tmp_path / "reviews", "packs": tmp_path / "packs"}
    for key in ("drafts", "reviews", "packs"):
        dirs[key].mkdir()
    return dirs


@pytest.fixture
def source(workspace: dict[str, Path]) -> Source:
    from oqyai_content.generate import load_source

    return load_source(FIXTURE_DRAFT["passage"]["source_id"], workspace["catalog"])


def make_draft_file(workspace: dict[str, Path], source: Source, draft: dict[str, Any]) -> Path:
    outcome = generate_one(
        FakeProvider([draft]),
        source,
        skill=draft["skill"],
        difficulty=draft["difficulty"],
        grade=draft["grade"],
        out_dir=workspace["drafts"],
        budget=CallBudget(5),
    )
    assert outcome.accepted, outcome.envelope
    return outcome.path


def answers(*values: str):
    queue = list(values)

    def ask(_prompt: str) -> str:
        return queue.pop(0)

    return ask
