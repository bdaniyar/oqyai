"""One non-streaming Gemini Developer API request per generation attempt."""

from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

import httpx2
from google import genai
from google.genai import errors, types

from .prompt import OUTPUT_SCHEMA, SYSTEM_PROMPT, GenerationRequest, user_message
from .providers import (
    ProviderAuthError,
    ProviderBadOutput,
    ProviderConfigError,
    ProviderError,
    ProviderQuotaExhausted,
    ProviderRateLimited,
    ProviderRefusal,
    ProviderResult,
    ProviderUnavailable,
)

_SCHEMA_KEYWORDS = {
    "type",
    "format",
    "title",
    "description",
    "enum",
    "required",
    "additionalProperties",
    "minItems",
    "maxItems",
    "minimum",
    "maximum",
}
_REFUSAL_FINISH_REASONS = {
    "SAFETY",
    "RECITATION",
    "LANGUAGE",
    "BLOCKLIST",
    "PROHIBITED_CONTENT",
    "SPII",
    "IMAGE_SAFETY",
    "IMAGE_PROHIBITED_CONTENT",
    "IMAGE_RECITATION",
    "ESCALATION",
    "PUP_LIMITED_DISABLED",
    "MODEL_ARMOR",
}
_HARD_QUOTA_REASONS = {
    "BILLING_DISABLED",
    "BILLING_NOT_ACTIVE",
    "DAILY_LIMIT_EXCEEDED",
    "MONTHLY_LIMIT_EXCEEDED",
    "PROJECT_BILLING_DISABLED",
}


def _supported_schema(schema: Mapping[str, Any]) -> dict[str, Any]:
    """Project the inline prompt schema onto the SDK's supported keywords."""
    result = {key: value for key, value in schema.items() if key in _SCHEMA_KEYWORDS}
    if "properties" in schema:
        result["properties"] = {
            name: _supported_schema(child) for name, child in schema["properties"].items()
        }
    if "items" in schema:
        result["items"] = _supported_schema(schema["items"])
    return result


def _details(error: errors.APIError) -> tuple[Mapping[str, Any], ...]:
    payload = error.details
    if not isinstance(payload, Mapping):
        return ()
    body = payload.get("error", payload)
    details = body.get("details") if isinstance(body, Mapping) else None
    return tuple(item for item in details if isinstance(item, Mapping)) if isinstance(details, list) else ()


def _detail_is(detail: Mapping[str, Any], name: str) -> bool:
    return detail.get("@type") == f"type.googleapis.com/google.rpc.{name}"


def _header(response: Any, key: str) -> str | None:
    headers = getattr(response, "headers", None)
    if not headers:
        return None
    return next(
        (value for name, value in headers.items() if name.lower() == key and isinstance(value, str)),
        None,
    )


def _retry_after(error: errors.APIError, details: tuple[Mapping[str, Any], ...]) -> float | None:
    header = _header(error.response, "retry-after")
    if header is not None:
        if re.fullmatch(r"[0-9]{1,12}", header):
            return float(header)
        try:
            retry_at = parsedate_to_datetime(header)
            if retry_at.tzinfo is not None:
                return max(0.0, (retry_at - datetime.now(UTC)).total_seconds())
        except (TypeError, ValueError, OverflowError):
            pass

    for item in details:
        delay = item.get("retryDelay")
        if (
            _detail_is(item, "RetryInfo")
            and isinstance(delay, str)
            and re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,9})?s", delay)
        ):
            return float(delay[:-1])
    return None


def _long_quota_window(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    name = re.sub(r"[^a-z]", "", value.lower())
    return any(marker in name for marker in ("perday", "daily", "permonth", "monthly"))


def _hard_quota(details: tuple[Mapping[str, Any], ...]) -> bool:
    for item in details:
        if _detail_is(item, "ErrorInfo"):
            reason = item.get("reason")
            if isinstance(reason, str) and reason in _HARD_QUOTA_REASONS:
                return True
            metadata = item.get("metadata")
            if isinstance(metadata, Mapping) and _long_quota_window(metadata.get("quota_limit")):
                return True
        if _detail_is(item, "QuotaFailure"):
            violations = item.get("violations")
            if isinstance(violations, list):
                for quota in violations:
                    if isinstance(quota, Mapping) and (
                        quota.get("quotaValue") in (0, "0") or _long_quota_window(quota.get("quotaId"))
                    ):
                        return True
    return False


def _provider_error(error: errors.APIError) -> ProviderError:
    details = _details(error)
    code = error.code
    if code in (401, 403) or any(
        _detail_is(item, "ErrorInfo") and str(item.get("reason", "")).startswith("API_KEY_")
        for item in details
    ):
        return ProviderAuthError("Gemini rejected the credentials")
    if code == 429:
        retry_after = _retry_after(error, details)
        if _hard_quota(details):
            return ProviderQuotaExhausted("Gemini quota exhausted (HTTP 429)", retry_after=retry_after)
        return ProviderRateLimited("Gemini rate limited (HTTP 429)", retry_after=retry_after)
    if code == 408:
        return ProviderUnavailable("Gemini request timed out")
    if isinstance(code, int) and 500 <= code < 600:
        return ProviderUnavailable(f"Gemini temporarily unavailable (HTTP {code})")
    if code in (400, 404, 422):
        return ProviderConfigError(f"Gemini rejected the request configuration (HTTP {code})")
    return ProviderError("Gemini rejected the request")


def _reason(value: Any) -> str | None:
    reason = getattr(value, "value", value)
    return reason if isinstance(reason, str) else None


def _reject_json_constant(_: str) -> None:
    raise ValueError("Non-finite number is not valid JSON.")


def _usage(response: Any) -> dict[str, int]:
    metadata = getattr(response, "usage_metadata", None)
    fields = {
        "input_tokens": "prompt_token_count",
        "output_tokens": "candidates_token_count",
        "total_tokens": "total_token_count",
        "thoughts_tokens": "thoughts_token_count",
    }
    usage = {key: getattr(metadata, attribute, None) for key, attribute in fields.items()}
    return {key: count for key, count in usage.items() if type(count) is int and count >= 0}


class GeminiProvider:
    name = "gemini"

    def __init__(
        self,
        model: str,
        *,
        api_key: str,
        timeout_s: float = 60.0,
        max_tokens: int = 8192,
        client: Any = None,
    ) -> None:
        self.model = model
        self.max_tokens = max_tokens
        if not math.isfinite(timeout_s) or timeout_s <= 0 or max_tokens < 1:
            raise ProviderConfigError("Gemini timeout and output token limit must be positive")
        if client is not None:
            self.client = client
            return
        if not api_key:
            raise ProviderAuthError("no Gemini credentials found; set GEMINI_API_KEY")

        try:
            self.client = genai.Client(
                enterprise=False,
                api_key=api_key,
                http_options=types.HttpOptions(
                    base_url="https://generativelanguage.googleapis.com",
                    api_version="v1beta",
                    timeout=max(1, round(timeout_s * 1000)),
                    retry_options=types.HttpRetryOptions(attempts=1),
                    httpx_client=httpx2.Client(follow_redirects=False),
                ),
            )
        except (ValueError, OSError):
            raise ProviderConfigError("Gemini client configuration is invalid") from None

    def generate(self, request: GenerationRequest) -> ProviderResult:
        config = types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            response_mime_type="application/json",
            response_json_schema=_supported_schema(OUTPUT_SCHEMA),
            candidate_count=1,
            max_output_tokens=self.max_tokens,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            automatic_continuation=False,
        )
        started = time.monotonic()
        try:
            response = self.client.models.generate_content(
                model=self.model, contents=user_message(request), config=config
            )
        except errors.APIError as error:
            raise _provider_error(error) from None
        except (httpx2.TimeoutException, TimeoutError):
            raise ProviderUnavailable("Gemini request timed out") from None
        except httpx2.RequestError:
            raise ProviderUnavailable("Gemini connection failed") from None
        except ValueError:
            raise ProviderBadOutput("Gemini returned a malformed response") from None
        latency_ms = round((time.monotonic() - started) * 1000)

        feedback = getattr(response, "prompt_feedback", None)
        blocked = _reason(getattr(feedback, "block_reason", None))
        if blocked not in (None, "", "BLOCKED_REASON_UNSPECIFIED", "BLOCK_REASON_UNSPECIFIED"):
            raise ProviderRefusal("Gemini blocked the prompt")

        candidates = getattr(response, "candidates", None)
        if not candidates:
            raise ProviderBadOutput("Gemini response has no candidates")
        finish = _reason(getattr(candidates[0], "finish_reason", None))
        if finish in _REFUSAL_FINISH_REASONS:
            raise ProviderRefusal("Gemini blocked the candidate")
        if finish in ("MAX_TOKENS", "CONTINUATION"):
            raise ProviderBadOutput("Gemini output was truncated at the token limit")
        if finish not in (None, "", "STOP"):
            raise ProviderBadOutput("Gemini generation did not finish normally")

        text = getattr(response, "text", None)
        if not isinstance(text, str) or not text.strip():
            raise ProviderBadOutput("Gemini response has no text")
        try:
            draft = json.loads(text, parse_constant=_reject_json_constant)
        except (ValueError, RecursionError):
            raise ProviderBadOutput("Gemini response is not valid JSON") from None

        http_response = getattr(response, "sdk_http_response", None)
        request_id = (
            getattr(response, "response_id", None)
            or _header(http_response, "x-goog-request-id")
            or _header(http_response, "x-request-id")
        )
        return ProviderResult(
            draft=draft,
            provider=self.name,
            model=getattr(response, "model_version", None) or self.model,
            live=True,
            latency_ms=latency_ms,
            stop_reason=finish,
            request_id=request_id,
            usage=_usage(response),
        )
