from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

MAX_SAFE_INTEGER = 9_007_199_254_740_991


class Skill(Base):
    __tablename__ = "skills"
    __table_args__ = (
        CheckConstraint(
            "skill IN ('locate_information', 'main_idea', 'inference')",
            name="ck_skills_skill",
        ),
    )

    skill: Mapped[str] = mapped_column(String(64), primary_key=True)


class PackVersion(Base):
    __tablename__ = "pack_versions"
    __table_args__ = (
        CheckConstraint(
            f"pack_version BETWEEN 1 AND {MAX_SAFE_INTEGER}", name="ck_pack_versions_version"
        ),
        CheckConstraint(
            f"schema_version BETWEEN 1 AND {MAX_SAFE_INTEGER}",
            name="ck_pack_versions_schema_version",
        ),
        CheckConstraint(
            f"engine_version BETWEEN 1 AND {MAX_SAFE_INTEGER}",
            name="ck_pack_versions_engine_version",
        ),
        CheckConstraint("language IN ('ru', 'kk')", name="ck_pack_versions_language"),
        CheckConstraint("grade_band = '7-9'", name="ck_pack_versions_grade_band"),
    )

    pack_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    pack_version: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    schema_version: Mapped[int] = mapped_column(BigInteger)
    engine_version: Mapped[int] = mapped_column(BigInteger)
    language: Mapped[str] = mapped_column(String(2))
    grade_band: Mapped[str] = mapped_column(String(3))
    diagnostic_task_ids: Mapped[list[str]] = mapped_column(JSONB)
    published: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))


class Passage(Base):
    __tablename__ = "passages"
    __table_args__ = (
        ForeignKeyConstraint(
            ["pack_id", "pack_version"],
            ["pack_versions.pack_id", "pack_versions.pack_version"],
            name="fk_passages_pack_version",
        ),
        UniqueConstraint("pack_id", "pack_version", "position", name="uq_passages_pack_position"),
        CheckConstraint("position BETWEEN 0 AND 49", name="ck_passages_position"),
    )

    pack_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    pack_version: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    passage_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    position: Mapped[int] = mapped_column(SmallInteger)
    title: Mapped[str] = mapped_column(String(150))
    text: Mapped[str] = mapped_column(String(1800))
    source: Mapped[dict[str, str]] = mapped_column(JSONB)


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["pack_id", "pack_version", "passage_id"],
            ["passages.pack_id", "passages.pack_version", "passages.passage_id"],
            name="fk_tasks_pack_passage",
        ),
        UniqueConstraint("pack_id", "pack_version", "position", name="uq_tasks_pack_position"),
        CheckConstraint("position BETWEEN 0 AND 49", name="ck_tasks_position"),
        CheckConstraint("phase IN ('diagnostic', 'practice')", name="ck_tasks_phase"),
        CheckConstraint("difficulty BETWEEN 1 AND 3", name="ck_tasks_difficulty"),
        CheckConstraint(
            "phase <> 'diagnostic' OR difficulty = 2", name="ck_tasks_diagnostic_difficulty"
        ),
    )

    pack_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    pack_version: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    task_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    position: Mapped[int] = mapped_column(SmallInteger)
    passage_id: Mapped[str] = mapped_column(String(64))
    phase: Mapped[str] = mapped_column(String(10))
    skill: Mapped[str] = mapped_column(ForeignKey("skills.skill", name="fk_tasks_skill"))
    difficulty: Mapped[int] = mapped_column(SmallInteger)
    question: Mapped[str] = mapped_column(String(240))
    options: Mapped[list[dict[str, str]]] = mapped_column(JSONB)
    correct_option_id: Mapped[str] = mapped_column(String(64))
    hint: Mapped[str] = mapped_column(String(220))
    explanation: Mapped[str] = mapped_column(String(400))
    evidence: Mapped[dict[str, str]] = mapped_column(JSONB)


class Guest(Base):
    __tablename__ = "guests"
    __table_args__ = (
        ForeignKeyConstraint(
            ["pack_id", "pack_version"],
            ["pack_versions.pack_id", "pack_versions.pack_version"],
            name="fk_guests_pack_version",
        ),
        UniqueConstraint("token_hash", name="uq_guests_token_hash"),
        UniqueConstraint("guest_id", "pack_id", "pack_version", name="uq_guests_id_pack_version"),
        CheckConstraint("octet_length(token_hash) = 32", name="ck_guests_token_hash_length"),
        CheckConstraint("expires_at > issued_at", name="ck_guests_expiry"),
        CheckConstraint(
            f"last_sequence BETWEEN 0 AND {MAX_SAFE_INTEGER}", name="ck_guests_last_sequence"
        ),
    )

    guest_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32))
    pack_id: Mapped[str] = mapped_column(String(64))
    pack_version: Mapped[int] = mapped_column(BigInteger)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_sequence: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))


class Attempt(Base):
    __tablename__ = "attempts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["guest_id", "pack_id", "pack_version"],
            ["guests.guest_id", "guests.pack_id", "guests.pack_version"],
            name="fk_attempts_guest_pack_version",
        ),
        ForeignKeyConstraint(
            ["pack_id", "pack_version", "task_id"],
            ["tasks.pack_id", "tasks.pack_version", "tasks.task_id"],
            name="fk_attempts_pack_task",
        ),
        UniqueConstraint("guest_id", "sequence", name="uq_attempts_guest_sequence"),
        UniqueConstraint("guest_id", "task_id", name="uq_attempts_guest_task"),
        CheckConstraint(f"sequence BETWEEN 1 AND {MAX_SAFE_INTEGER}", name="ck_attempts_sequence"),
    )

    guest_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    attempt_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    sequence: Mapped[int] = mapped_column(BigInteger)
    pack_id: Mapped[str] = mapped_column(String(64))
    pack_version: Mapped[int] = mapped_column(BigInteger)
    task_id: Mapped[str] = mapped_column(String(64))
    selected_option_id: Mapped[str] = mapped_column(String(64))
    hint_used: Mapped[bool] = mapped_column(Boolean)
    correct: Mapped[bool] = mapped_column(Boolean)


class SkillProgress(Base):
    __tablename__ = "skill_progress"
    __table_args__ = (
        CheckConstraint("n >= 0 AND e BETWEEN 0 AND 2 * n", name="ck_skill_progress_evidence"),
        CheckConstraint("level BETWEEN 1 AND 3", name="ck_skill_progress_level"),
        CheckConstraint(
            "correct_streak BETWEEN 0 AND 1 AND incorrect_streak BETWEEN 0 AND 1 "
            "AND correct_streak + incorrect_streak <= 1",
            name="ck_skill_progress_streaks",
        ),
        CheckConstraint(
            f"last_sequence BETWEEN 0 AND {MAX_SAFE_INTEGER}",
            name="ck_skill_progress_last_sequence",
        ),
    )

    guest_id: Mapped[UUID] = mapped_column(
        ForeignKey("guests.guest_id", name="fk_skill_progress_guest"), primary_key=True
    )
    skill: Mapped[str] = mapped_column(
        ForeignKey("skills.skill", name="fk_skill_progress_skill"), primary_key=True
    )
    e: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    n: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    level: Mapped[int] = mapped_column(SmallInteger, server_default=text("2"))
    correct_streak: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    incorrect_streak: Mapped[int] = mapped_column(SmallInteger, server_default=text("0"))
    last_sequence: Mapped[int] = mapped_column(BigInteger, server_default=text("0"))
