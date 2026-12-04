"""Optional Gemini advice for server-owned synthetic profiles only."""

import asyncio
import json
import logging
from dataclasses import dataclass
from os import environ
from time import monotonic
from types import MappingProxyType
from typing import Annotated, Literal

import httpx2
from dotenv import dotenv_values
from fastapi import APIRouter, Request, Response
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from app.adaptive import AdaptiveEngine, EngineState, SkillState
from app.coach_diagnostics import provider_diagnostic
from app.http import NO_STORE, ApiError, RateLimit, read_wire_body
from app.wire import REPO_ROOT

Skill = Literal["locate_information", "main_idea", "inference"]
ProfileId = Literal["inference_practice", "information_practice"]
ShortText = Annotated[str, StringConstraints(min_length=1, max_length=180)]
SKILLS: tuple[Skill, ...] = ("locate_information", "main_idea", "inference")
MIN_OBSERVATIONS = 3
PRIMARY = "gemini-3.5-flash-lite"
FALLBACK = "gemini-3.1-flash-lite"
CACHE_SECONDS = 600
PATH = "/api/v1/coach/recommendation"
router = APIRouter()
logger = logging.getLogger(__name__)


class DemoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    profile_id: ProfileId


class Recommendation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    focus_skill: Skill
    summary: ShortText
    reason: ShortText
    strategies: list[ShortText] = Field(min_length=1, max_length=2)


class DemoResponse(Recommendation):
    source: Literal["gemini"]
    profile_id: ProfileId


@dataclass(frozen=True)
class DemoProfile:
    observations: tuple[SkillState, SkillState, SkillState]

    def focus(self) -> Skill:
        # These fixed, synthetic profiles have a completed diagnostic and three
        # unsolved practice tasks. Use the same focus selection as real lessons.
        tasks = [
            {
                "id": skill,
                "skill": skill,
                "phase": "practice",
                "difficulty": 2,
                "correct_option_id": "a",
                "options": [{"id": "a"}],
            }
            for skill in SKILLS
        ]
        engine = AdaptiveEngine(
            {"skills": SKILLS, "diagnostic_task_ids": [], "tasks": tasks}
        )
        state = EngineState(
            MappingProxyType(dict(zip(SKILLS, self.observations, strict=True)))
        )
        task_id = engine.next_task_id(state)
        return next(skill for skill in SKILLS if skill == task_id)

    def payload(self, focus: Skill) -> dict:
        return {
            "language": "ru",
            "grade_band": "7-9",
            "focus_skill": focus,
            "skills": {
                skill: {
                    "observations": state.n,
                    "evidence_score": round(state.e / (2 * state.n), 3),
                    "recommended_level": state.level,
                }
                for skill, state in zip(SKILLS, self.observations, strict=True)
            },
        }


PROFILES: dict[ProfileId, DemoProfile] = {
    "inference_practice": DemoProfile(
        (SkillState(6, 3, 3), SkillState(5, 3, 2), SkillState(2, 4, 1))
    ),
    "information_practice": DemoProfile(
        (SkillState(2, 4, 1), SkillState(5, 3, 2), SkillState(6, 3, 3))
    ),
}
SUMMARIES = {
    "locate_information": (
        "Потренируй поиск точных фактов в тексте.",
        "Сосредоточься на поиске нужной детали.",
    ),
    "main_idea": (
        "Потренируйся определять главную мысль.",
        "Попробуй сформулировать, о чём весь текст.",
    ),
    "inference": (
        "Потренируйся делать выводы из текста.",
        "Попробуй объединить детали и сделать вывод.",
    ),
}
REASONS = (
    "В этом примере у выбранного навыка самая низкая доля набранных баллов.",
    "В демонстрационном профиле этот навык стоит потренировать из-за меньшей доли набранных баллов.",
)
STRATEGIES = {
    "locate_information": (
        "Выдели в вопросе дату, место или условие, которое нужно найти.",
        "Проверь найденный факт вместе с соседним предложением.",
        "Если нужно сравнить два условия, найди подтверждение для каждого.",
    ),
    "main_idea": (
        "Сформулируй тему текста одним предложением.",
        "Проверь, относится ли выбранная мысль к началу и концу текста.",
        "Отдели общую мысль от примера, который её иллюстрирует.",
    ),
    "inference": (
        "Собери две подсказки из разных частей текста.",
        "Проверь, подтверждается ли вывод конкретным фактом.",
        "Отбрось выводы, для которых в тексте не хватает доказательств.",
    ),
}


def output_schema(focus: Skill) -> dict:
    schema = Recommendation.model_json_schema()
    properties = schema["properties"]
    properties["focus_skill"]["enum"] = [focus]
    properties["summary"]["enum"] = list(SUMMARIES[focus])
    properties["reason"]["enum"] = list(REASONS)
    properties["strategies"]["items"]["enum"] = list(STRATEGIES[focus])
    for field in (
        properties["summary"],
        properties["reason"],
        properties["strategies"]["items"],
    ):
        field.pop("minLength", None)
        field.pop("maxLength", None)
    return schema


def parse_recommendation(raw: str, focus: Skill) -> Recommendation:
    recommendation = Recommendation.model_validate_json(raw)
    strategies = recommendation.strategies
    if (
        recommendation.focus_skill != focus
        or recommendation.summary not in SUMMARIES[focus]
        or recommendation.reason not in REASONS
        or any(strategy not in STRATEGIES[focus] for strategy in strategies)
        or len(set(strategies)) != len(strategies)
    ):
        raise ValueError("Ungrounded recommendation")
    return recommendation


class Coach:
    def __init__(
        self,
        client: genai.Client | None = None,
        *,
        timeout: float = 4,
        retries: int = 1,
        max_calls: int = 24,
        fallback: bool = False,
    ) -> None:
        self.client = client
        self.timeout = timeout
        self.retries = retries
        self.max_calls = max_calls
        self.fallback = fallback
        self.calls = 0
        self.requests = RateLimit(4)
        self.provider_rate = RateLimit(6)
        self.cache: dict[ProfileId, tuple[float, DemoResponse]] = {}
        self.lock = asyncio.Lock()

    @classmethod
    def from_environment(cls) -> "Coach":
        try:
            values = {**dotenv_values(REPO_ROOT / ".env", interpolate=False), **environ}
        except OSError:
            logger.warning("Study Coach environment file unavailable")
            return cls()
        key = values.get("GEMINI_API_KEY")
        if (
            not key
            or values.get("COACH_FREE_TIER_CONFIRMED") != "1"
            or values.get("LLM_PROVIDER", "gemini") != "gemini"
            or values.get("LLM_MODEL", PRIMARY) != PRIMARY
        ):
            return cls()
        try:
            timeout = float(
                values.get("COACH_TIMEOUT")
                or min(4, float(values.get("LLM_TIMEOUT") or 4))
            )
            retries = int(values.get("LLM_MAX_RETRIES") or 0)
            max_calls = int(values.get("COACH_MAX_CALLS") or 24)
            if not 0.5 <= timeout <= 5 or retries < 0 or not 0 <= max_calls <= 60:
                raise ValueError
            if max_calls == 0:
                return cls()
            client = genai.Client(
                enterprise=False,
                api_key=key,
                http_options=types.HttpOptions(
                    base_url="https://generativelanguage.googleapis.com",
                    api_version="v1beta",
                    # The SDK turns HttpOptions.timeout into X-Server-Timeout.
                    # Gemini rejects short server deadlines. asyncio.timeout below
                    # still bounds the local await for each call.
                    retry_options=types.HttpRetryOptions(attempts=1),
                    httpx_async_client=httpx2.AsyncClient(
                        follow_redirects=False, trust_env=False
                    ),
                ),
            )
        except (ValueError, OSError):
            logger.warning("Study Coach configuration unavailable")
            return cls()
        return cls(
            client,
            timeout=timeout,
            retries=min(retries, 1),
            max_calls=max_calls,
            fallback=(
                values.get("COACH_FALLBACK_FREE_TIER_CONFIRMED") == "1"
                and values.get("LLM_FALLBACK_MODEL", FALLBACK) == FALLBACK
            ),
        )

    async def close(self) -> None:
        if self.client is not None:
            await self.client.aio.aclose()
            self.client.close()

    async def recommend(self, profile_id: ProfileId) -> DemoResponse:
        profile = PROFILES[profile_id]
        if any(state.n < MIN_OBSERVATIONS for state in profile.observations):
            raise ApiError("validation_error")
        if self.client is None:
            raise ApiError("temporarily_unavailable")
        try:
            async with asyncio.timeout(2 * self.timeout + 0.5), self.lock:
                cached = self.cache.get(profile_id)
                if cached is not None and cached[0] > monotonic():
                    return cached[1]
                focus = profile.focus()
                recommendation = await self._generate(profile, focus)
                result = DemoResponse(
                    **recommendation.model_dump(),
                    profile_id=profile_id,
                    source="gemini",
                )
                self.cache[profile_id] = (monotonic() + CACHE_SECONDS, result)
                return result
        except TimeoutError:
            logger.info("Study Coach deadline exceeded")
            raise ApiError("temporarily_unavailable") from None

    async def _generate(self, profile: DemoProfile, focus: Skill) -> Recommendation:
        config = types.GenerateContentConfig(
            system_instruction=(
                "Составь короткий совет по чтению для демонстрационного профиля 7–9 классов. "
                "Выбирай формулировки и одну или две разные стратегии из схемы, "
                "учитывая выбранный движком навык и уровень. Не оценивай способности ученика."
            ),
            response_mime_type="application/json",
            response_json_schema=output_schema(focus),
            candidate_count=1,
            max_output_tokens=8192,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(
                disable=True
            ),
            automatic_continuation=False,
        )
        model = PRIMARY
        for attempt in range(self.retries + 1):
            if self.calls >= self.max_calls:
                raise ApiError("temporarily_unavailable")
            self.provider_rate.check("provider")
            self.calls += 1
            started = monotonic()
            try:
                async with asyncio.timeout(self.timeout):
                    result = await self.client.aio.models.generate_content(
                        model=model,
                        contents=json.dumps(profile.payload(focus)),
                        config=config,
                    )
                candidates = result.candidates or []
                if (
                    not candidates
                    or candidates[0].finish_reason != "STOP"
                    or not result.text
                ):
                    raise ValueError("Incomplete recommendation")
                recommendation = parse_recommendation(result.text, focus)
                logger.info(
                    "Study Coach validated Gemini response model=%s latency_ms=%d",
                    model,
                    round((monotonic() - started) * 1000),
                )
                return recommendation
            except errors.APIError as exc:
                diagnostic = provider_diagnostic(exc)
                logger.info(
                    "Study Coach Gemini error code=%s status=%s message=%s fields=%s",
                    diagnostic["http_code"],
                    diagnostic["status"],
                    diagnostic["message"],
                    diagnostic["fields"],
                )
                if exc.code == 429 and not self.fallback:
                    raise ApiError("rate_limited", retry_after=60) from None
                if exc.code not in (429, 503, 504):
                    break
                if self.fallback:
                    model = FALLBACK
                if exc.code == 429 and attempt == self.retries:
                    raise ApiError("rate_limited", retry_after=60) from None
            except (httpx2.RequestError, TimeoutError):
                logger.info("Study Coach transport unavailable")
            except (ValidationError, ValueError):
                logger.info("Study Coach rejected provider output")
                break
            if attempt < self.retries:
                await asyncio.sleep(0.2)
        raise ApiError("temporarily_unavailable")


@router.post(PATH)
async def recommend(request: Request, response: Response) -> DemoResponse:
    coach = request.app.state.coach
    coach.requests.check(request.client.host if request.client else "unknown")
    body = DemoRequest.model_validate(
        await read_wire_body(request, "CoachDemoRequest", body_limit=512)
    )
    result = await coach.recommend(body.profile_id)
    response.headers.update(NO_STORE)
    return result
