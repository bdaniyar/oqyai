from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.adaptive import AdaptiveEngine, InvalidOption, UnexpectedTask
from app.db.models import Attempt, Guest, SkillProgress
from app.http import ApiError
from app.packs import get_pack

PROGRESS_FIELDS = (
    "e",
    "n",
    "level",
    "correct_streak",
    "incorrect_streak",
    "last_sequence",
)


def _conflict(reason: str, event_index: int, expected_sequence: int) -> ApiError:
    return ApiError(
        "sync_conflict",
        details={
            "reason": reason,
            "event_index": event_index,
            "expected_sequence": expected_sequence,
        },
    )


async def sync_attempts(
    session: AsyncSession,
    digest: bytes,
    events: list[dict[str, Any]],
) -> dict[str, Any]:
    """Apply a validated batch to the guest inside the caller's transaction."""
    guest = await session.scalar(
        select(Guest)
        .where(Guest.token_hash == digest)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if guest is None or guest.expires_at <= datetime.now(UTC):
        raise ApiError("guest_unauthorized")

    committed = list(
        await session.scalars(
            select(Attempt).where(Attempt.guest_id == guest.guest_id).order_by(Attempt.sequence)
        )
    )
    pack = await get_pack(session, guest.pack_id, guest.pack_version)
    if pack is None:
        raise ApiError("temporarily_unavailable")
    engine = AdaptiveEngine(pack)
    state = engine.initial_state()
    for attempt in committed:
        state, _ = engine.apply(
            state, attempt.task_id, attempt.selected_option_id, attempt.hint_used
        )

    task_skills = {task["id"]: task["skill"] for task in pack["tasks"]}
    known_attempts = {attempt.attempt_id: attempt for attempt in committed}
    new_attempts = []
    last_for_skill: dict[str, int] = {}
    acknowledgements = []
    initial_expected = next_sequence = guest.last_sequence + 1

    for event_index, event in enumerate(events):
        attempt_id = UUID(event["attempt_id"])
        sequence = int(event["sequence"])
        pack_version = int(event["pack_version"])
        payload = {
            **event,
            "attempt_id": attempt_id,
            "sequence": sequence,
            "pack_version": pack_version,
        }
        previous = known_attempts.get(attempt_id)
        if previous is not None:
            if any(getattr(previous, key) != value for key, value in payload.items()):
                raise _conflict("attempt_id_reused", event_index, initial_expected)
            acknowledgements.append({"attempt_id": str(attempt_id), "status": "duplicate"})
            continue

        if (event["pack_id"], pack_version) != (guest.pack_id, guest.pack_version):
            raise _conflict("pack_mismatch", event_index, initial_expected)
        if sequence < next_sequence:
            raise _conflict("sequence_reused", event_index, initial_expected)
        if sequence > next_sequence:
            raise _conflict("sequence_gap", event_index, initial_expected)

        task_id = event["task_id"]
        try:
            state, correct = engine.apply(
                state, task_id, event["selected_option_id"], event["hint_used"]
            )
        except UnexpectedTask:
            raise _conflict("unexpected_task", event_index, initial_expected) from None
        except InvalidOption:
            raise ApiError("validation_error") from None

        attempt = Attempt(guest_id=guest.guest_id, correct=correct, **payload)
        known_attempts[attempt_id] = attempt
        new_attempts.append(attempt)
        last_for_skill[task_skills[task_id]] = sequence
        next_sequence += 1
        acknowledgements.append({"attempt_id": str(attempt_id), "status": "accepted"})

    if new_attempts:
        projection = insert(SkillProgress).values(
            [
                {
                    "guest_id": guest.guest_id,
                    "skill": skill,
                    "e": state.skills[skill].e,
                    "n": state.skills[skill].n,
                    "level": state.skills[skill].level,
                    "correct_streak": state.skills[skill].correct_streak,
                    "incorrect_streak": state.skills[skill].incorrect_streak,
                    "last_sequence": sequence,
                }
                for skill, sequence in last_for_skill.items()
            ]
        )
        await session.execute(
            projection.on_conflict_do_update(
                index_elements=[SkillProgress.guest_id, SkillProgress.skill],
                set_={field: projection.excluded[field] for field in PROGRESS_FIELDS},
            )
        )
        session.add_all(new_attempts)
        guest.last_sequence = next_sequence - 1

    return {"acknowledgements": acknowledgements, "last_sequence": guest.last_sequence}
