import copy
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from app.review_gate import REVIEW_CHECKS, ReviewInputs, review_blocker, verify_review

REPO = Path(__file__).resolve().parents[3]
VECTORS = json.loads((REPO / "content/review-gate-vectors.v1.json").read_text(encoding="utf-8"))
KK_PACK = REPO / "content/packs/reading-kk-demo.v1.json"
DICTIONARY = REPO / "apps/web/src/i18n/kk.ts"


def inputs() -> ReviewInputs:
    data = VECTORS["inputs"]
    return ReviewInputs(
        pack_id=data["pack_id"],
        pack_version=data["pack_version"],
        pack_task_ids=tuple(data["pack_task_ids"]),
        pack_sha256=data["pack_sha256"],
        dictionary_sha256=data["dictionary_sha256"],
    )


def apply_ops(manifest, ops):
    for op in ops:
        kind = next(key for key in ("set", "delete", "pop", "reverse", "append") if key in op)
        path = op[kind]
        parent = manifest
        for step in path[:-1] if kind in ("set", "delete") else path:
            parent = parent[step]
        if kind == "set":
            parent[path[-1]] = op["value"]
        elif kind == "delete":
            del parent[path[-1]]
        elif kind == "pop":
            parent.pop()
        elif kind == "reverse":
            parent.reverse()
        else:
            parent.append(op["value"])
    return manifest


@pytest.mark.parametrize("case", VECTORS["cases"], ids=[case["name"] for case in VECTORS["cases"]])
def test_shared_vectors_give_the_same_verdict_as_the_frontend_gate(case):
    manifest = apply_ops(copy.deepcopy(VECTORS[case.get("base", "approved_manifest")]), case["ops"])
    verdict = verify_review(manifest, inputs())
    assert verdict.approved is case["approved"]
    assert verdict.claims_approval is case["claims_approval"]
    assert verdict.pilot is case.get("pilot", False)
    assert (verdict.problems == ()) is case["approved"]


def test_vectors_use_the_eight_named_checks():
    assert tuple(VECTORS["approved_manifest"]["checklist_items"]) == REVIEW_CHECKS


def test_non_object_manifests_are_rejected():
    for value in (None, [], "approved", 1):
        assert verify_review(value, inputs()).approved is False


# ---- file level: what actually blocks publication ----------------------------------


def _layout(tmp_path: Path, *, manifest: dict | None, language: str = "kk", dictionary_text: str = "dictionary v1"):
    packs, reviews = tmp_path / "packs", tmp_path / "reviews"
    packs.mkdir()
    reviews.mkdir()
    pack = {
        "pack_id": "reading-kk-demo",
        "pack_version": 1,
        "language": language,
        "tasks": [{"id": "d-01"}, {"id": "d-02"}],
    }
    file = packs / "reading-kk-demo.v1.json"
    file.write_text(json.dumps(pack), encoding="utf-8")
    dictionary = tmp_path / "kk.ts"
    dictionary.write_text(dictionary_text, encoding="utf-8")
    if manifest is not None:
        manifest = {**manifest}
        (reviews / "reading-kk-demo.v1.review.json").write_text(json.dumps(manifest), encoding="utf-8")
    return file, pack, dictionary


def _approved(file: Path, dictionary: Path) -> dict:
    manifest = copy.deepcopy(VECTORS["approved_manifest"])
    manifest["pack_sha256"] = hashlib.sha256(file.read_bytes()).hexdigest()
    manifest["ui_dictionary"]["sha256"] = hashlib.sha256(dictionary.read_bytes()).hexdigest()
    manifest["tasks"] = [{"task_id": task, "checks": {key: True for key in REVIEW_CHECKS}} for task in ("d-01", "d-02")]
    return manifest


def _write_manifest(file: Path, manifest: dict):
    (file.parent.parent / "reviews" / "reading-kk-demo.v1.review.json").write_text(json.dumps(manifest), encoding="utf-8")


def test_kazakh_pack_without_a_manifest_is_blocked(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest=None)
    assert "no Kazakh release review manifest" in review_blocker(file, pack, dictionary_file=dictionary)


def test_kazakh_pack_with_an_unreadable_manifest_is_blocked(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    (tmp_path / "reviews" / "reading-kk-demo.v1.review.json").write_text("{not json", encoding="utf-8")
    assert "unreadable" in review_blocker(file, pack, dictionary_file=dictionary)


def test_kazakh_pack_with_a_complete_current_approval_may_be_published(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    _write_manifest(file, _approved(file, dictionary))
    assert review_blocker(file, pack, dictionary_file=dictionary) is None


@pytest.mark.parametrize(
    ("ops", "fragment"),
    [
        ([{"set": ["status"], "value": "pending_review"}], "status is pending_review"),
        ([{"delete": ["review", "reviewer"]}], "reviewer name is missing"),
        ([{"delete": ["review", "reviewed_at"]}], "review date is missing"),
        ([{"set": ["tasks", 0, "checks", "hint"], "value": None}], "not every check is approved"),
        ([{"set": ["tasks", 1, "checks"], "value": {}}], "checks differ"),
        ([{"pop": ["tasks"]}], "do not match the pack tasks"),
        ([{"set": ["ui_dictionary", "reviewed"], "value": None}], "dictionary is not approved"),
    ],
)
def test_kazakh_pack_with_an_incomplete_approval_is_blocked(tmp_path, ops, fragment):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    _write_manifest(file, apply_ops(_approved(file, dictionary), ops))
    assert fragment in review_blocker(file, pack, dictionary_file=dictionary)


def test_changing_the_pack_after_approval_blocks_it(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    _write_manifest(file, _approved(file, dictionary))
    pack["tasks"][0]["id"] = "d-01"  # same content, different bytes
    file.write_text(json.dumps(pack, indent=2), encoding="utf-8")
    assert "pack bytes changed" in review_blocker(file, pack, dictionary_file=dictionary)


def test_changing_the_dictionary_after_approval_blocks_it(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    _write_manifest(file, _approved(file, dictionary))
    dictionary.write_text("dictionary v2", encoding="utf-8")
    assert "dictionary changed" in review_blocker(file, pack, dictionary_file=dictionary)


def test_missing_dictionary_blocks_instead_of_skipping_the_check(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={})
    _write_manifest(file, _approved(file, dictionary))
    assert "dictionary is not available" in review_blocker(file, pack, dictionary_file=tmp_path / "missing.ts")


def test_other_languages_are_unaffected_without_a_manifest(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest=None, language="ru")
    assert review_blocker(file, pack, dictionary_file=dictionary) is None


def test_other_languages_with_an_unapproved_manifest_are_still_held_back(tmp_path):
    file, pack, dictionary = _layout(tmp_path, manifest={"status": "pending_review"}, language="ru")
    assert "not approved by human review" in review_blocker(file, pack, dictionary_file=dictionary)


def test_committed_kazakh_release_is_approved():
    pack = json.loads(KK_PACK.read_text(encoding="utf-8"))
    manifest = json.loads((REPO / "content/reviews/reading-kk-demo.v1.review.json").read_text(encoding="utf-8"))
    blocker = review_blocker(KK_PACK, pack)
    assert manifest["status"] == "pilot_approved"
    assert manifest["review"]["reviewer"] is None
    assert blocker is None


def test_the_canonical_ru_packs_are_never_blocked():
    for name in ("contracts/fixtures/packs/reading-ru-demo.v1.json", "content/packs/reading-ru-demo.v2.json"):
        file = REPO / name
        assert review_blocker(file, json.loads(file.read_text(encoding="utf-8"))) is None


@pytest.mark.parametrize("invalid", ["pending", "stale"])
def test_the_packs_cli_refuses_a_gated_pack_without_touching_the_database(tmp_path, invalid):
    pack_file = tmp_path / "packs" / KK_PACK.name
    pack_file.parent.mkdir()
    pack_file.write_bytes(KK_PACK.read_bytes())
    manifest_dir = tmp_path / "reviews"
    manifest_dir.mkdir()
    manifest_name = "reading-kk-demo.v1.review.json"
    manifest = json.loads((REPO / "content/reviews" / manifest_name).read_text(encoding="utf-8"))
    if invalid == "pending":
        manifest["status"] = "pending_review"
    else:
        manifest["pack_sha256"] = "0" * 64
    (manifest_dir / manifest_name).write_text(json.dumps(manifest), encoding="utf-8")
    # No DATABASE_URL reachable: the gate must refuse before any connection is attempted.
    result = subprocess.run(
        [sys.executable, "-m", "app.packs", "--file", str(pack_file)],
        cwd=REPO / "apps/api",
        env={"DATABASE_URL": "postgresql+asyncpg://nobody:nobody@127.0.0.1:1/none", "PATH": ""},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1
    assert "Refusing to publish" in result.stderr
    assert "database error" not in result.stderr
    assert ("status is pending_review" if invalid == "pending" else "pack bytes changed") in result.stderr
