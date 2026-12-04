import hashlib
import shutil

import pytest

from oqyai_content.common import DRAFTS_DIR, ContentError, read_json
from oqyai_content.review import load_draft, render

EDITORIAL_FILES = (
    "bus-route-repair-ru.in1.f5bb5149.editor-v1.json",
    "reading-club-ru.mi2.c4afa1f8.editor-v1.json",
)


@pytest.mark.parametrize("name", EDITORIAL_FILES)
def test_pending_revision_revalidates_and_preserves_original(name):
    loaded = load_draft(DRAFTS_DIR / name)
    revision = loaded.envelope["editorial_revision"]
    original_path = DRAFTS_DIR / revision["original_file"]
    original = read_json(original_path)

    assert loaded.report.ok and loaded.report.warnings == []
    assert revision["approval_status"] == "pending"
    assert hashlib.sha256(original_path.read_bytes()).hexdigest() == revision["original_file_sha256"]
    assert loaded.draft_sha256 == revision["revised_draft_sha256"]
    assert loaded.draft_sha256 != revision["original_draft_sha256"]
    assert loaded.envelope["generation"] == original["generation"]
    assert "Редакторская версия" in render(loaded)
    assert "ожидала отдельного решения" in render(loaded)


def test_revision_rejects_changes_to_original_artifact_bytes(tmp_path):
    source = DRAFTS_DIR / EDITORIAL_FILES[0]
    revision = read_json(source)["editorial_revision"]
    local_revision = tmp_path / source.name
    shutil.copyfile(source, local_revision)
    modified_original = (DRAFTS_DIR / revision["original_file"]).read_bytes() + b" "
    (tmp_path / revision["original_file"]).write_bytes(modified_original)

    with pytest.raises(ContentError, match="original file checksum"):
        load_draft(local_revision)
