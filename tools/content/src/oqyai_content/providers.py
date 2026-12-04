"""Shared provider interfaces, Anthropic adapter, and scripted offline provider."""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

from .common import ContentError
from .prompt import OUTPUT_SCHEMA, SYSTEM_PROMPT, GenerationRequest, user_message


class ProviderError(ContentError):
    """Provider failure. `retryable` drives the bounded retry loop in generate."""

    exit_code = 4
    retryable = False
    kind = "provider_error"

    def __init__(self, message: str = "", *, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class ProviderAuthError(ProviderError):
    exit_code = 3
    kind = "auth"


class ProviderConfigError(ProviderError):
    exit_code = 2
    kind = "config"


class ProviderUnavailable(ProviderError):
    """Temporary upstream or transport error."""

    retryable = True
    kind = "unavailable"


class ProviderRateLimited(ProviderUnavailable):
    kind = "rate_limited"


class ProviderQuotaExhausted(ProviderError):
    kind = "quota_exhausted"


class ProviderRefusal(ProviderError):
    kind = "refusal"


class ProviderBadOutput(ProviderError):
    """Truncated or non-JSON output; a fresh call may succeed."""

    retryable = True
    kind = "bad_output"


@dataclass
class ProviderResult:
    draft: Any
    provider: str
    model: str
    live: bool
    latency_ms: int
    stop_reason: str | None = None
    request_id: str | None = None
    usage: dict[str, int] = field(default_factory=dict)


class Provider(Protocol):
    name: str

    def generate(self, request: GenerationRequest) -> ProviderResult: ...


DEFAULT_MODEL = "claude-opus-5-5"


class AnthropicProvider:
    """Claude via the official SDK with structured outputs.

    Credentials come only from the environment (ANTHROPIC_API_KEY or another
    source the SDK resolves). The key is never printed or stored.
    """

    name = "anthropic"

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        *,
        effort: str = "high",
        timeout_s: float = 120.0,
        sdk_retries: int = 2,
        max_tokens: int = 16000,
        fallback: bool = True,
        client: Any = None,
    ) -> None:
        import anthropic

        self._anthropic = anthropic
        self.model = model
        self.effort = effort
        self.max_tokens = max_tokens
        self.fallback = fallback
        # SDK retries cover 408/409/429/5xx/connection errors with backoff and Retry-After.
        self.client = client or anthropic.Anthropic(timeout=timeout_s, max_retries=sdk_retries)

    def generate(self, request: GenerationRequest) -> ProviderResult:
        anthropic = self._anthropic
        params: dict[str, Any] = {
            "model": self.model,
            "max_tokens": self.max_tokens,
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": user_message(request)}],
            "thinking": {"type": "adaptive"},
            "output_config": {"effort": self.effort, "format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}},
        }
        started = time.monotonic()
        try:
            if self.fallback:
                # Server-side fallback on a policy decline; provenance records the model that served.
                response = self.client.beta.messages.create(
                    **params, betas=["server-side-fallback-2026-07-01"], fallbacks="default"
                )
            else:
                response = self.client.messages.create(**params)
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as error:
            raise ProviderAuthError(f"provider rejected the credentials ({type(error).__name__})") from None
        except anthropic.CredentialsError:
            raise ProviderAuthError("no Anthropic credentials found; set ANTHROPIC_API_KEY in the environment") from None
        except anthropic.APITimeoutError:
            raise ProviderUnavailable("provider timed out") from None
        except anthropic.RateLimitError as error:
            raise ProviderRateLimited(f"rate limited (HTTP 429, request {_request_id(error)})") from None
        except (anthropic.BadRequestError, anthropic.NotFoundError, anthropic.UnprocessableEntityError) as error:
            raise ProviderConfigError(f"request rejected (HTTP {error.status_code})") from None
        except anthropic.APIStatusError as error:
            if error.status_code >= 500:
                raise ProviderUnavailable(f"provider error HTTP {error.status_code}") from None
            raise ProviderError(f"provider error HTTP {error.status_code}") from None
        except anthropic.APIConnectionError:
            raise ProviderUnavailable("connection to provider failed") from None
        latency_ms = round((time.monotonic() - started) * 1000)

        usage = {
            key: value
            for key, value in {
                "input_tokens": getattr(response.usage, "input_tokens", None),
                "output_tokens": getattr(response.usage, "output_tokens", None),
            }.items()
            if isinstance(value, int)
        }
        if response.stop_reason == "refusal":
            category = getattr(getattr(response, "stop_details", None), "category", None)
            raise ProviderRefusal(f"model declined (category: {category})")
        if response.stop_reason == "max_tokens":
            raise ProviderBadOutput("output truncated at max_tokens")
        text = next((block.text for block in response.content if block.type == "text"), None)
        if text is None:
            raise ProviderBadOutput("no text block in response")
        try:
            draft = json.loads(text)
        except json.JSONDecodeError:
            raise ProviderBadOutput("response is not valid JSON") from None
        return ProviderResult(
            draft=draft,
            provider=self.name,
            model=response.model,
            live=True,
            latency_ms=latency_ms,
            stop_reason=response.stop_reason,
            request_id=getattr(response, "_request_id", None),
            usage=usage,
        )


def _request_id(error: Any) -> str:
    try:
        return error.response.headers.get("request-id", "?")
    except AttributeError:
        return "?"


class FakeProvider:
    """Scripted provider for tests and key-less demos. Never counts as live evidence.

    Each script entry is either a draft dict (returned as the model output) or a
    ProviderError instance (raised).
    """

    name = "fake"

    def __init__(self, script: list[Any], model: str = "fake-model") -> None:
        self.script = list(script)
        self.model = model
        self.calls: list[GenerationRequest] = []

    def generate(self, request: GenerationRequest) -> ProviderResult:
        self.calls.append(request)
        if not self.script:
            raise ProviderError("fake provider script exhausted")
        step = self.script.pop(0)
        if isinstance(step, BaseException):
            raise step
        return ProviderResult(draft=step, provider=self.name, model=self.model, live=False, latency_ms=0)


def credentials_present() -> bool:
    return any(os.environ.get(name) for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"))
