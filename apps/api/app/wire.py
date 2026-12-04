import json
from functools import cache
from pathlib import Path

from jsonschema import Draft202012Validator

REPO_ROOT = Path(__file__).resolve().parents[3]


@cache
def _wire_validator(name: str) -> Draft202012Validator:
    path = REPO_ROOT / "contracts/schemas/wire.v1.schema.json"
    schema = json.loads(path.read_text(encoding="utf-8"))
    return Draft202012Validator(
        {**schema, "$ref": f"#/$defs/{name}"},
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def validate_wire(name: str, value: object) -> None:
    _wire_validator(name).validate(value)
