"""Strict validation against the frozen v1 wire schema (JSON Schema Draft 2020-12)."""

from __future__ import annotations

from functools import lru_cache
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

from .common import WIRE_SCHEMA, read_json


@lru_cache(maxsize=1)
def _wire() -> dict[str, Any]:
    return read_json(WIRE_SCHEMA)


@lru_cache(maxsize=None)
def validator(definition: str) -> Draft202012Validator:
    wire = _wire()
    registry = Registry().with_resource(wire["$id"], Resource.from_contents(wire))
    return Draft202012Validator(
        {"$ref": f"{wire['$id']}#/$defs/{definition}"},
        registry=registry,
        format_checker=FormatChecker(),
    )


def schema_errors(definition: str, value: Any) -> list[str]:
    """Human-readable schema violations; empty when valid. No coercion is applied."""
    errors = sorted(validator(definition).iter_errors(value), key=lambda error: list(error.absolute_path))
    return [f"{'/'.join(str(part) for part in error.absolute_path) or '<root>'}: {error.message}" for error in errors]
