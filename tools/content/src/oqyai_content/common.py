"""Shared paths, JSON helpers and the canonical hashing used to bind reviews to drafts."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[4]
CONTRACTS = REPO_ROOT / "contracts"
WIRE_SCHEMA = CONTRACTS / "schemas" / "wire.v1.schema.json"
CONTENT = REPO_ROOT / "content"
PACKS_DIR = CONTENT / "packs"
REVIEWS_DIR = CONTENT / "reviews"
DRAFTS_DIR = CONTENT / "drafts"
SOURCES_DIR = CONTENT / "sources"
CANONICAL_PACKS = CONTRACTS / "fixtures" / "packs"

SKILLS = ("locate_information", "main_idea", "inference")
SKILL_CODES = {"locate_information": "li", "main_idea": "mi", "inference": "in"}
MAX_PACK_BYTES = 128 * 1024


class ContentError(Exception):
    """A user-facing failure with a stable exit code."""

    exit_code = 1


def canonical_json(value: Any) -> str:
    """Key-order independent serialization used for hashes."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_json(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def read_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def dump_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def write_json(path: Path, value: Any, *, overwrite: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = "w" if overwrite else "x"
    try:
        with path.open(mode, encoding="utf-8") as handle:
            handle.write(dump_json(value))
    except FileExistsError as error:
        raise ContentError(f"{path} already exists; artifacts are immutable") from error
