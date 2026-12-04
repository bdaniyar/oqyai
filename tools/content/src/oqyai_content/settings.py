"""Resolve editor CLI settings without mutating the process environment."""

from __future__ import annotations

import argparse
import math
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from dotenv import dotenv_values

from .common import REPO_ROOT
from .providers import DEFAULT_MODEL, ProviderAuthError, ProviderConfigError

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_FALLBACK = "gemini-3.1-flash-lite"
GEMINI_FREE_TIER_MODELS = frozenset({
    DEFAULT_GEMINI_MODEL,
    DEFAULT_GEMINI_FALLBACK,
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
})
PROVIDERS = ("gemini", "anthropic", "fake")
EFFORTS = ("low", "medium", "high", "xhigh", "max")


@dataclass(frozen=True)
class GenerationSettings:
    provider: str
    model: str
    fallback_model: str | None
    timeout: float
    max_attempts: int
    max_calls: int
    effort: str
    api_key: str | None = field(default=None, repr=False)
    auth_token: str | None = field(default=None, repr=False)
    profile: str | None = field(default=None, repr=False)


def _number(value: Any, converter: type[int | float], option: str, *, allow_zero: bool = False) -> int | float:
    try:
        parsed = converter(value)
    except (TypeError, ValueError, OverflowError):
        raise ProviderConfigError(f"{option} must be a valid number.") from None
    if parsed < 0 or (parsed == 0 and not allow_zero) or (isinstance(parsed, float) and not math.isfinite(parsed)):
        raise ProviderConfigError(f"{option} must be a finite permitted number.")
    return parsed


def _dotenv(path: Path | None) -> dict[str, str | None]:
    if path is None:
        path = REPO_ROOT / ".env"
        if not path.is_file():
            return {}
    elif not path.is_file():
        raise ProviderConfigError("The requested --env-file is not a readable file.")
    try:
        with path.open(encoding="utf-8") as stream:
            return dotenv_values(stream=stream, interpolate=False)
    except (OSError, UnicodeError):
        raise ProviderConfigError("The .env file could not be read.") from None


def generation_settings(args: argparse.Namespace, environ: Mapping[str, str] | None = None) -> GenerationSettings:
    shell = os.environ if environ is None else environ
    merged = {**_dotenv(args.env_file), **shell}

    def setting(name: str, default: Any) -> Any:
        given = getattr(args, name)
        if given is not None:
            return given
        return merged.get(f"LLM_{name.upper()}", default)

    provider = setting("provider", "gemini")
    if provider not in PROVIDERS:
        raise ProviderConfigError("Provider must be gemini, anthropic or fake.")
    model = setting("model", {"gemini": DEFAULT_GEMINI_MODEL, "anthropic": DEFAULT_MODEL, "fake": "fake-model"}[provider])
    timeout = float(_number(setting("timeout", 60 if provider == "gemini" else 120), float, "--timeout"))
    if args.max_attempts is not None:
        max_attempts = int(_number(args.max_attempts, int, "--max-attempts"))
    else:
        retries = int(_number(setting("max_retries", 2 if provider == "gemini" else 1), int, "--max-retries", allow_zero=True))
        max_attempts = retries + 1
    max_calls = int(_number(setting("max_calls", 12), int, "--max-calls"))
    effort = args.effort or "high"
    if not model or effort not in EFFORTS:
        raise ProviderConfigError("Set a nonempty model and a supported effort.")

    fallback_model = None
    api_key = auth_token = profile = None
    if provider == "gemini":
        if not args.confirm_free_tier:
            raise ProviderConfigError("Confirm the selected Gemini model's free-tier quota in AI Studio with --confirm-free-tier.")
        if model not in GEMINI_FREE_TIER_MODELS:
            raise ProviderConfigError("The selected Gemini model is outside the project's free-tier allowlist.")
        if args.confirm_fallback_quota and args.no_fallback:
            raise ProviderConfigError("Choose either --confirm-fallback-quota or --no-fallback.")
        if args.confirm_fallback_quota:
            fallback_model = setting("fallback_model", DEFAULT_GEMINI_FALLBACK)
            if fallback_model not in GEMINI_FREE_TIER_MODELS or fallback_model == model:
                raise ProviderConfigError("Fallback must be a distinct Gemini model in the free-tier allowlist.")
        if args.fallback_model is not None and fallback_model is None:
            raise ProviderConfigError("Using --fallback-model requires --confirm-fallback-quota.")

        api_key = merged.get("GEMINI_API_KEY") or None
        if not api_key:
            raise ProviderAuthError("Set GEMINI_API_KEY in the environment or .env.")
    elif provider == "anthropic":
        api_key = merged.get("ANTHROPIC_API_KEY") or None
        auth_token = merged.get("ANTHROPIC_AUTH_TOKEN") or None
        profile = merged.get("ANTHROPIC_PROFILE") or None
        if not any((api_key, auth_token, profile)):
            raise ProviderAuthError("Set ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or ANTHROPIC_PROFILE.")

    return GenerationSettings(
        provider=provider, model=model, fallback_model=fallback_model,
        timeout=timeout, max_attempts=max_attempts, max_calls=max_calls, effort=effort,
        api_key=api_key, auth_token=auth_token, profile=profile,
    )
