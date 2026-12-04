"""generate: source text + metadata -> validated draft envelope (or a rejection record)."""

from __future__ import annotations

import random
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from .common import SKILL_CODES, SKILLS, SOURCES_DIR, ContentError, read_json, sha256_json, sha256_text, write_json
from .prompt import PROMPT_VERSION, GenerationRequest
from .providers import (
    Provider,
    ProviderAuthError,
    ProviderConfigError,
    ProviderError,
    ProviderQuotaExhausted,
    ProviderRateLimited,
    ProviderUnavailable,
)
from .validate import validate_draft

SOURCE_KINDS = ("original", "licensed", "public_domain")
MAX_RETRY_DELAY_SECONDS = 5
TRANSIENT_FAILURE_LIMIT = 3
TRANSIENT_STOP_REASON = f"stopped after {TRANSIENT_FAILURE_LIMIT} consecutive transient provider failures"


@dataclass(frozen=True)
class Source:
    source_id: str
    title: str
    text: str
    language: str
    kind: str
    reference: str


def load_source(source_id: str, catalog_path: Path | None = None) -> Source:
    catalog_path = catalog_path or SOURCES_DIR / "catalog.json"
    catalog = read_json(catalog_path)
    entry = next((item for item in catalog["sources"] if item["source_id"] == source_id), None)
    if entry is None:
        raise ContentError(f"source {source_id!r} is not in {catalog_path}")
    if entry["kind"] not in SOURCE_KINDS:
        raise ContentError(f"source {source_id!r}: kind must be one of {SOURCE_KINDS}")
    text = (catalog_path.parent / entry["file"]).read_text(encoding="utf-8").rstrip("\n")
    if not 1 <= len(text) <= 1800:
        raise ContentError(f"source {source_id!r}: text must be 1–1800 characters, got {len(text)}")
    return Source(source_id, entry["title"], text, entry["language"], entry["kind"], entry["reference"])


class CallBudget:
    """Track calls, availability failures and excluded models for one CLI run."""

    def __init__(self, max_calls: int) -> None:
        self.max_calls = max_calls
        self.used = 0
        self._transient_failures = 0
        self._exhausted_models: set[tuple[str, str | None]] = set()

    @property
    def circuit_open(self) -> bool:
        return self._transient_failures >= TRANSIENT_FAILURE_LIMIT

    def take(self) -> None:
        if self.circuit_open:
            raise ProviderUnavailable(TRANSIENT_STOP_REASON)
        if self.used >= self.max_calls:
            raise ContentError(f"call budget exhausted ({self.max_calls} provider calls)")
        if self._transient_failures:
            # The circuit opens on the third failure, so delays are 1–2s and 2–4s.
            lower = 2 ** (self._transient_failures - 1)
            time.sleep(random.uniform(lower, 2 * lower))
        self.used += 1

    def record_result(self, error: ProviderError | None = None) -> None:
        if isinstance(error, ProviderUnavailable) and not isinstance(error, ProviderRateLimited):
            self._transient_failures += 1
        else:
            self._transient_failures = 0

    def can_use(self, provider: Provider) -> bool:
        return (provider.name, getattr(provider, "model", None)) not in self._exhausted_models

    def mark_quota_exhausted(self, provider: Provider) -> None:
        self._exhausted_models.add((provider.name, getattr(provider, "model", None)))


@dataclass
class GenerateOutcome:
    accepted: bool
    path: Path
    envelope: dict[str, Any]
    stop_run: bool = False


def _now() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def generate_one(
    provider: Provider,
    source: Source,
    *,
    skill: str,
    difficulty: int,
    grade: int,
    out_dir: Path,
    budget: CallBudget,
    max_attempts: int = 2,
    fallback_provider: Provider | None = None,
) -> GenerateOutcome:
    if skill not in SKILLS or difficulty not in (1, 2, 3) or grade not in (7, 8, 9):
        raise ContentError("skill, difficulty (1-3) or grade (7-9) is invalid")
    request = GenerationRequest(source.source_id, source.title, source.text, source.language, grade, skill, difficulty)
    request_record = {**request.metadata(), "title": source.title, "source_sha256": sha256_text(source.text)}
    attempts: list[dict[str, Any]] = []
    last_failure = "no attempt made"

    active = provider
    if not budget.can_use(provider):
        if fallback_provider is None or not budget.can_use(fallback_provider):
            return _reject(out_dir, request_record, provider, attempts, "daily quota exhausted", 4, stop_run=True)
        active = fallback_provider

    for attempt in range(1, max_attempts + 1):
        try:
            budget.take()
        except ContentError as error:
            code = error.exit_code if budget.circuit_open else 5
            return _reject(out_dir, request_record, active, attempts, str(error), code, stop_run=True)

        started = time.monotonic()
        try:
            result = active.generate(request)
        except ProviderError as error:
            attempts.append({
                "attempt": attempt,
                "provider": active.name,
                "model": getattr(active, "model", None),
                "outcome": error.kind,
                "latency_ms": round((time.monotonic() - started) * 1000),
                "detail": str(error),
            })
            last_failure = f"{error.kind}: {error}"
            budget.record_result(error)
            if budget.circuit_open:
                return _reject(
                    out_dir, request_record, active, attempts,
                    f"{last_failure}. {TRANSIENT_STOP_REASON}", error.exit_code, stop_run=True,
                )
            daily_quota = isinstance(error, ProviderQuotaExhausted)
            if daily_quota:
                budget.mark_quota_exhausted(active)
            use_fallback = (
                active is provider
                and fallback_provider is not None
                and budget.can_use(fallback_provider)
                and isinstance(error, (ProviderQuotaExhausted, ProviderUnavailable))
            )
            if use_fallback and attempt < max_attempts:
                active = fallback_provider
                continue

            stop_run = isinstance(error, (ProviderAuthError, ProviderConfigError)) or (daily_quota and not use_fallback)
            if error.retryable and not stop_run:
                retry_after = getattr(error, "retry_after", None) or 0
                if retry_after > MAX_RETRY_DELAY_SECONDS:
                    stop_run = True
                elif attempt < max_attempts:
                    if retry_after > 0 and budget.used < budget.max_calls:
                        time.sleep(retry_after)
                    continue
            return _reject(out_dir, request_record, active, attempts, last_failure, error.exit_code, stop_run=stop_run)

        budget.record_result()
        report = validate_draft(result.draft, request)
        attempts.append(
            {
                "attempt": attempt,
                "outcome": "valid" if report.ok else "invalid",
                "provider": result.provider,
                "model": result.model,
                "latency_ms": result.latency_ms,
                "usage": result.usage,
                "request_id": result.request_id,
                "stop_reason": result.stop_reason,
                "errors": report.errors,
                "warnings": report.warnings,
            }
        )
        if not report.ok:
            last_failure = "invalid draft: " + "; ".join(report.errors[:3])
            continue

        draft_hash = sha256_json({"draft": result.draft, "request": request_record})
        envelope = {
            "envelope_version": 1,
            "draft": result.draft,
            "request": request_record,
            "source": {"kind": source.kind, "reference": source.reference},
            "generation": {
                "provider": result.provider,
                "model": result.model,
                "live": result.live,
                "prompt_version": PROMPT_VERSION,
                "created_at": _now(),
                "latency_ms": result.latency_ms,
                "usage": result.usage,
                "request_id": result.request_id,
                "stop_reason": result.stop_reason,
                # Hash of exactly what the model returned; approve detects later human edits.
                "model_output_sha256": draft_hash,
                "attempts": attempts,
            },
            "validation": report.to_dict(),
        }
        name = f"{source.source_id}.{SKILL_CODES[skill]}{difficulty}.{draft_hash[:8]}.json"
        path = out_dir / name
        write_json(path, envelope)
        return GenerateOutcome(True, path, envelope)

    return _reject(out_dir, request_record, active, attempts, last_failure, 5)


def _reject(
    out_dir: Path,
    request_record: dict[str, Any],
    provider: Provider,
    attempts: list[dict[str, Any]],
    reason: str,
    code: int,
    *,
    stop_run: bool = False,
) -> GenerateOutcome:
    """Keep refused, failed and invalid output apart from publishable drafts."""
    last_attempt = attempts[-1] if attempts else {}
    record = {
        "rejected": True,
        "reason": reason,
        "exit_code": code,
        "request": request_record,
        "provider": last_attempt.get("provider", provider.name),
        "model": last_attempt.get("model", getattr(provider, "model", None)),
        "prompt_version": PROMPT_VERSION,
        "created_at": _now(),
        "attempts": attempts,
    }
    stamp = record["created_at"].replace(":", "").replace("-", "")
    label = f"{request_record['source_id']}.{SKILL_CODES[request_record['skill']]}{request_record['difficulty']}"
    path = out_dir / "rejected" / f"{stamp}.{label}.{uuid4().hex}.json"
    write_json(path, record)
    return GenerateOutcome(False, path, record, stop_run)
