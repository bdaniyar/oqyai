from __future__ import annotations

import json
from pathlib import Path

import pytest

from oqyai_content.common import PACKS_DIR, ContentError, read_json
from oqyai_content.packcheck import engine_walk_errors, pack_errors
from oqyai_content.publish import PublishError, publish
from oqyai_content.review import CHECKLIST, approve, load_draft

from .conftest import DEMO_PACK_PATH, ENGINE_PACK_PATH, answers, make_draft_file

ALL_YES = ["да"] * len(CHECKLIST)


def approve_draft(workspace, draft_path, *replies: str, reviewer: str = "Редактор Тест"):
    return approve(
        draft_path,
        reviewer=reviewer,
        ask=answers(*replies),
        say=lambda _text: None,
        reviews_dir=workspace["reviews"],
        catalog_path=workspace["catalog"],
    )


def publish_test(workspace, reviews, **kwargs):
    return publish(
        DEMO_PACK_PATH,
        reviews,
        out_dir=workspace["packs"],
        reviews_dir=workspace["reviews"],
        allow_test_provider=True,
        catalog_path=workspace["catalog"],
        **kwargs,
    )


# ------------------------------------------------------------------ approve


def test_full_checklist_approval_is_bound_to_the_draft_hash(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    out, record = approve_draft(workspace, path, *ALL_YES, "", "да")
    assert record["decision"] == "approved"
    assert record["checklist"] == {key: True for key, _ in CHECKLIST}
    assert record["draft_sha256"] == load_draft(path, workspace["catalog"]).draft_sha256
    assert record["task_id"].startswith("ai-li-")
    assert record["edited_after_generation"] is False
    assert record["provenance"]["provider"] == "fake" and record["provenance"]["live"] is False
    assert out.exists()


def test_any_failed_check_rejects_with_a_reason(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    replies = ["да", "нет", *["да"] * (len(CHECKLIST) - 2), "", "Дистракторы слишком очевидны"]
    _, record = approve_draft(workspace, path, *replies)
    assert record["decision"] == "rejected"
    assert record["notes"] == "Дистракторы слишком очевидны"


def test_editor_can_decline_after_a_full_checklist(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    _, record = approve_draft(workspace, path, *ALL_YES, "Сомневаюсь в уровне", "нет")
    assert record["decision"] == "rejected"


def test_invalid_draft_cannot_be_approved(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    envelope = read_json(path)
    envelope["draft"]["evidence"]["quote"] = "Подделанная цитата, которой нет."
    path.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ContentError, match="cannot be approved"):
        approve_draft(workspace, path, *ALL_YES, "", "да")


def test_reviewer_is_required(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    with pytest.raises(ContentError, match="reviewer"):
        approve_draft(workspace, path, *ALL_YES, "", "да", reviewer="  ")


def test_human_edit_before_approval_is_recorded(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    envelope = read_json(path)
    envelope["draft"]["hint"] = "Сравни время открытия и время окончания выдачи книг."
    path.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    _, record = approve_draft(workspace, path, *ALL_YES, "Уточнил подсказку", "да")
    assert record["edited_after_generation"] is True


# ------------------------------------------------------------------ publish


def test_publish_builds_a_valid_new_version_with_manifest(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    pack_path, manifest_path, manifest = publish_test(workspace, [review])
    pack = read_json(pack_path)
    base = read_json(DEMO_PACK_PATH)
    assert pack["pack_version"] == 2 and pack["pack_id"] == base["pack_id"]
    assert pack["diagnostic_task_ids"] == base["diagnostic_task_ids"]
    assert pack["tasks"][: len(base["tasks"])] == base["tasks"]
    assert len(pack["tasks"]) == len(base["tasks"]) + 1
    assert pack_errors(pack) == [] and engine_walk_errors(pack) == []
    new_task = pack["tasks"][-1]
    assert new_task["phase"] == "practice" and set(new_task) == set(base["tasks"][0])
    new_passage = pack["passages"][-1]
    assert new_passage["source"] == {"kind": "original", "reference": "Test fixture text"}
    # Provenance lives in the manifest, never as extra wire fields.
    assert manifest["ai_tasks"][0]["task_id"] == new_task["id"]
    assert manifest["test_provider_allowed"] is True
    assert read_json(manifest_path) == manifest
    # The canonical fixture is untouched.
    assert read_json(DEMO_PACK_PATH) == base


def test_draft_edited_after_approval_is_refused(draft, source, workspace):
    path = make_draft_file(workspace, source, draft)
    review, _ = approve_draft(workspace, path, *ALL_YES, "", "да")
    envelope = read_json(path)
    envelope["draft"]["explanation"] = "Изменено после одобрения."
    path.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(PublishError, match="changed after approval"):
        publish_test(workspace, [review])
    assert list(workspace["packs"].iterdir()) == []


def test_rejected_review_is_refused(draft, source, workspace):
    replies = ["нет", *["да"] * (len(CHECKLIST) - 1), "плохо"]
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *replies)
    with pytest.raises(PublishError, match="not approved"):
        publish_test(workspace, [review])


def test_tampered_review_checklist_is_refused(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    record = read_json(review)
    record["checklist"]["source_rights"] = False
    review.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(PublishError, match="checklist"):
        publish_test(workspace, [review])


def test_test_provider_drafts_never_publish_by_default(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    with pytest.raises(PublishError, match="test provider"):
        publish(DEMO_PACK_PATH, [review], out_dir=workspace["packs"], reviews_dir=workspace["reviews"], catalog_path=workspace["catalog"])
    with pytest.raises(PublishError, match="content/packs"):
        publish(DEMO_PACK_PATH, [review], out_dir=PACKS_DIR, allow_test_provider=True, catalog_path=workspace["catalog"])


def test_version_collisions_are_refused(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    with pytest.raises(PublishError, match="greater than base"):
        publish_test(workspace, [review], version=1)
    publish_test(workspace, [review])
    with pytest.raises(PublishError, match="already exists"):
        publish_test(workspace, [review], version=2)


def test_version_taken_under_another_file_name_is_refused(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    existing = read_json(DEMO_PACK_PATH)
    existing["pack_version"] = 2
    (workspace["packs"] / "renamed-copy.json").write_text(json.dumps(existing, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(PublishError, match="v2 already exists"):
        publish_test(workspace, [review])


def test_duplicate_task_is_refused(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    with pytest.raises(PublishError, match="duplicate task id"):
        publish_test(workspace, [review, review])


def test_engine_only_and_invalid_base_packs_are_refused(draft, source, workspace, tmp_path):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    with pytest.raises(PublishError, match="invalid"):
        publish(ENGINE_PACK_PATH, [review], out_dir=workspace["packs"], reviews_dir=workspace["reviews"],
                allow_test_provider=True, catalog_path=workspace["catalog"])
    broken = read_json(DEMO_PACK_PATH)
    broken["tasks"][4]["evidence"]["quote"] = "нет такой цитаты"
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps(broken, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(PublishError, match="base pack is invalid"):
        publish(bad, [review], out_dir=workspace["packs"], reviews_dir=workspace["reviews"],
                allow_test_provider=True, catalog_path=workspace["catalog"])


def test_source_changed_after_generation_is_refused(draft, source, workspace):
    review, _ = approve_draft(workspace, make_draft_file(workspace, source, draft), *ALL_YES, "", "да")
    text = workspace["catalog"].parent / "library.txt"
    text.write_text(text.read_text(encoding="utf-8").replace("13:00", "12:00"), encoding="utf-8")
    with pytest.raises(ContentError, match="source .* changed"):
        publish_test(workspace, [review])


def test_cli_approve_refuses_without_a_terminal(draft, source, workspace, monkeypatch, capsys):
    from oqyai_content import cli

    path = make_draft_file(workspace, source, draft)
    monkeypatch.setattr("sys.stdin", open("/dev/null"))
    code = cli.main(["--catalog", str(workspace["catalog"]), "approve", str(path), "--reviewer", "X", "--reviews-dir", str(workspace["reviews"])])
    assert code != 0
    assert "TTY" in capsys.readouterr().err
    assert list(Path(workspace["reviews"]).iterdir()) == []
