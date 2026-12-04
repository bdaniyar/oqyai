"""Create the initial OqyAI pack, guest, and attempt schema."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_schema"
down_revision: str | None = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "pack_versions",
        sa.Column("pack_id", sa.String(length=64), nullable=False),
        sa.Column("pack_version", sa.BigInteger(), nullable=False),
        sa.Column("schema_version", sa.BigInteger(), nullable=False),
        sa.Column("engine_version", sa.BigInteger(), nullable=False),
        sa.Column("language", sa.String(length=2), nullable=False),
        sa.Column("grade_band", sa.String(length=3), nullable=False),
        sa.Column("diagnostic_task_ids", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("published", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.CheckConstraint("grade_band = '7-9'", name="ck_pack_versions_grade_band"),
        sa.CheckConstraint("language IN ('ru', 'kk')", name="ck_pack_versions_language"),
        sa.CheckConstraint(
            "engine_version BETWEEN 1 AND 9007199254740991", name="ck_pack_versions_engine_version"
        ),
        sa.CheckConstraint(
            "pack_version BETWEEN 1 AND 9007199254740991", name="ck_pack_versions_version"
        ),
        sa.CheckConstraint(
            "schema_version BETWEEN 1 AND 9007199254740991", name="ck_pack_versions_schema_version"
        ),
        sa.PrimaryKeyConstraint("pack_id", "pack_version"),
    )
    op.create_table(
        "skills",
        sa.Column("skill", sa.String(length=64), nullable=False),
        sa.CheckConstraint(
            "skill IN ('locate_information', 'main_idea', 'inference')", name="ck_skills_skill"
        ),
        sa.PrimaryKeyConstraint("skill"),
    )
    op.create_table(
        "guests",
        sa.Column("guest_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(length=32), nullable=False),
        sa.Column("pack_id", sa.String(length=64), nullable=False),
        sa.Column("pack_version", sa.BigInteger(), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_sequence", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint("expires_at > issued_at", name="ck_guests_expiry"),
        sa.CheckConstraint(
            "last_sequence BETWEEN 0 AND 9007199254740991", name="ck_guests_last_sequence"
        ),
        sa.CheckConstraint("octet_length(token_hash) = 32", name="ck_guests_token_hash_length"),
        sa.ForeignKeyConstraint(
            ["pack_id", "pack_version"],
            ["pack_versions.pack_id", "pack_versions.pack_version"],
            name="fk_guests_pack_version",
        ),
        sa.PrimaryKeyConstraint("guest_id"),
        sa.UniqueConstraint(
            "guest_id", "pack_id", "pack_version", name="uq_guests_id_pack_version"
        ),
        sa.UniqueConstraint("token_hash", name="uq_guests_token_hash"),
    )
    op.create_table(
        "passages",
        sa.Column("pack_id", sa.String(length=64), nullable=False),
        sa.Column("pack_version", sa.BigInteger(), nullable=False),
        sa.Column("passage_id", sa.String(length=64), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("title", sa.String(length=150), nullable=False),
        sa.Column("text", sa.String(length=1800), nullable=False),
        sa.Column("source", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.CheckConstraint("position BETWEEN 0 AND 49", name="ck_passages_position"),
        sa.ForeignKeyConstraint(
            ["pack_id", "pack_version"],
            ["pack_versions.pack_id", "pack_versions.pack_version"],
            name="fk_passages_pack_version",
        ),
        sa.PrimaryKeyConstraint("pack_id", "pack_version", "passage_id"),
        sa.UniqueConstraint(
            "pack_id", "pack_version", "position", name="uq_passages_pack_position"
        ),
    )
    op.create_table(
        "skill_progress",
        sa.Column("guest_id", sa.Uuid(), nullable=False),
        sa.Column("skill", sa.String(length=64), nullable=False),
        sa.Column("e", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("n", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("level", sa.SmallInteger(), server_default=sa.text("2"), nullable=False),
        sa.Column("correct_streak", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "incorrect_streak", sa.SmallInteger(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("last_sequence", sa.BigInteger(), server_default=sa.text("0"), nullable=False),
        sa.CheckConstraint(
            "correct_streak BETWEEN 0 AND 1 AND incorrect_streak BETWEEN 0 AND 1 AND correct_streak + incorrect_streak <= 1",
            name="ck_skill_progress_streaks",
        ),
        sa.CheckConstraint(
            "last_sequence BETWEEN 0 AND 9007199254740991", name="ck_skill_progress_last_sequence"
        ),
        sa.CheckConstraint("level BETWEEN 1 AND 3", name="ck_skill_progress_level"),
        sa.CheckConstraint("n >= 0 AND e BETWEEN 0 AND 2 * n", name="ck_skill_progress_evidence"),
        sa.ForeignKeyConstraint(["guest_id"], ["guests.guest_id"], name="fk_skill_progress_guest"),
        sa.ForeignKeyConstraint(["skill"], ["skills.skill"], name="fk_skill_progress_skill"),
        sa.PrimaryKeyConstraint("guest_id", "skill"),
    )
    op.create_table(
        "tasks",
        sa.Column("pack_id", sa.String(length=64), nullable=False),
        sa.Column("pack_version", sa.BigInteger(), nullable=False),
        sa.Column("task_id", sa.String(length=64), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("passage_id", sa.String(length=64), nullable=False),
        sa.Column("phase", sa.String(length=10), nullable=False),
        sa.Column("skill", sa.String(length=64), nullable=False),
        sa.Column("difficulty", sa.SmallInteger(), nullable=False),
        sa.Column("question", sa.String(length=240), nullable=False),
        sa.Column("options", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("correct_option_id", sa.String(length=64), nullable=False),
        sa.Column("hint", sa.String(length=220), nullable=False),
        sa.Column("explanation", sa.String(length=400), nullable=False),
        sa.Column("evidence", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.CheckConstraint(
            "phase <> 'diagnostic' OR difficulty = 2", name="ck_tasks_diagnostic_difficulty"
        ),
        sa.CheckConstraint("phase IN ('diagnostic', 'practice')", name="ck_tasks_phase"),
        sa.CheckConstraint("difficulty BETWEEN 1 AND 3", name="ck_tasks_difficulty"),
        sa.CheckConstraint("position BETWEEN 0 AND 49", name="ck_tasks_position"),
        sa.ForeignKeyConstraint(
            ["pack_id", "pack_version", "passage_id"],
            ["passages.pack_id", "passages.pack_version", "passages.passage_id"],
            name="fk_tasks_pack_passage",
        ),
        sa.ForeignKeyConstraint(["skill"], ["skills.skill"], name="fk_tasks_skill"),
        sa.PrimaryKeyConstraint("pack_id", "pack_version", "task_id"),
        sa.UniqueConstraint("pack_id", "pack_version", "position", name="uq_tasks_pack_position"),
    )
    op.create_table(
        "attempts",
        sa.Column("guest_id", sa.Uuid(), nullable=False),
        sa.Column("attempt_id", sa.Uuid(), nullable=False),
        sa.Column("sequence", sa.BigInteger(), nullable=False),
        sa.Column("pack_id", sa.String(length=64), nullable=False),
        sa.Column("pack_version", sa.BigInteger(), nullable=False),
        sa.Column("task_id", sa.String(length=64), nullable=False),
        sa.Column("selected_option_id", sa.String(length=64), nullable=False),
        sa.Column("hint_used", sa.Boolean(), nullable=False),
        sa.Column("correct", sa.Boolean(), nullable=False),
        sa.CheckConstraint("sequence BETWEEN 1 AND 9007199254740991", name="ck_attempts_sequence"),
        sa.ForeignKeyConstraint(
            ["guest_id", "pack_id", "pack_version"],
            ["guests.guest_id", "guests.pack_id", "guests.pack_version"],
            name="fk_attempts_guest_pack_version",
        ),
        sa.ForeignKeyConstraint(
            ["pack_id", "pack_version", "task_id"],
            ["tasks.pack_id", "tasks.pack_version", "tasks.task_id"],
            name="fk_attempts_pack_task",
        ),
        sa.PrimaryKeyConstraint("guest_id", "attempt_id"),
        sa.UniqueConstraint("guest_id", "sequence", name="uq_attempts_guest_sequence"),
        sa.UniqueConstraint("guest_id", "task_id", name="uq_attempts_guest_task"),
    )


def downgrade() -> None:
    op.drop_table("attempts")
    op.drop_table("tasks")
    op.drop_table("skill_progress")
    op.drop_table("passages")
    op.drop_table("guests")
    op.drop_table("skills")
    op.drop_table("pack_versions")
