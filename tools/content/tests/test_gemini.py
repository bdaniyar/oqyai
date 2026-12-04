from __future__ import annotations

import json
import traceback
from types import SimpleNamespace
from unittest.mock import Mock

import httpx2
import pytest
from google import genai
from google.genai import errors, types

from oqyai_content.common import WIRE_SCHEMA, read_json
from oqyai_content.gemini import GeminiProvider
from oqyai_content.prompt import SYSTEM_PROMPT, GenerationRequest, user_message
from oqyai_content.providers import (
    ProviderAuthError,
    ProviderBadOutput,
    ProviderConfigError,
    ProviderQuotaExhausted,
    ProviderRateLimited,
    ProviderRefusal,
    ProviderUnavailable,
)

MODEL = "gemini-3.1-flash-lite"
MODEL_VERSION = MODEL + "-001"
API_KEY = "fixture-api-key-must-not-leak"


@pytest.fixture(autouse=True)
def prevent_http_requests(monkeypatch):
    def fail_on_send(*args, **kwargs):
        pytest.fail("Gemini adapter tests must use the mocked SDK client")

    monkeypatch.setattr(httpx2.Client, "send", fail_on_send)


@pytest.fixture
def generation_request(draft):
    passage = draft["passage"]
    return GenerationRequest(
        source_id=passage["source_id"],
        title=passage["title"],
        text=passage["text"],
        language=draft["language"],
        grade=draft["grade"],
        skill=draft["skill"],
        difficulty=draft["difficulty"],
    )


def _sdk_mock(*, response=None, error=None):
    call = Mock(return_value=response, side_effect=error)
    return SimpleNamespace(models=SimpleNamespace(generate_content=call)), call


def _candidate(text, *, finish_reason="STOP"):
    content = types.Content(parts=[types.Part(text=text)]) if text is not None else None
    return types.Candidate(finish_reason=finish_reason, content=content)


def _api_error(code, *, status=None, details=(), headers=None):
    response = httpx2.Response(code, headers=headers)
    sdk_error = errors.ClientError if code < 500 else errors.ServerError
    return sdk_error(
        code,
        {
            "error": {
                "code": code,
                "status": status,
                "message": f"Provider payload echoed {API_KEY}.",
                "details": list(details),
            }
        },
        response,
    )


def _assert_sanitized(error, caplog):
    assert API_KEY not in str(error)
    assert API_KEY not in "".join(traceback.format_exception(error))
    assert API_KEY not in caplog.text


def test_one_sdk_attempt_with_timeout_schema_and_usage(draft, generation_request, monkeypatch):
    response = types.GenerateContentResponse(
        candidates=[_candidate(json.dumps(draft))],
        model_version=MODEL_VERSION,
        response_id="mock-response-id",
        usage_metadata=types.GenerateContentResponseUsageMetadata(
            prompt_token_count=176,
            candidates_token_count=87,
            thoughts_token_count=21,
            total_token_count=284,
        ),
    )
    client, call = _sdk_mock(response=response)
    create_client = Mock(return_value=client)
    monkeypatch.setattr(genai, "Client", create_client)

    provider = GeminiProvider(MODEL, api_key=API_KEY, timeout_s=7.25, max_tokens=1024)
    result = provider.generate(generation_request)

    create_client.assert_called_once()
    assert create_client.call_args.kwargs["enterprise"] is False
    assert create_client.call_args.kwargs["api_key"] == API_KEY
    http_options = types.HttpOptions.model_validate(create_client.call_args.kwargs["http_options"])
    assert http_options.timeout == 7250
    assert http_options.retry_options is not None
    assert http_options.retry_options.attempts == 1
    assert http_options.httpx_client.follow_redirects is False

    call.assert_called_once()
    arguments = call.call_args.kwargs
    assert arguments["model"] == MODEL
    assert arguments["contents"] == user_message(generation_request)
    config = types.GenerateContentConfig.model_validate(arguments["config"])
    assert config.system_instruction == SYSTEM_PROMPT
    assert config.max_output_tokens == 1024
    assert config.candidate_count == 1
    assert config.automatic_continuation is False
    assert config.automatic_function_calling.disable is True
    assert config.response_mime_type == "application/json"
    schema = config.response_json_schema
    canonical_schema = read_json(WIRE_SCHEMA)["$defs"]["AIDraft"]
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == set(schema["properties"]) == set(canonical_schema["required"])
    assert set(schema["properties"]["passage"]["required"]) == {"title", "text", "source_id"}
    assert schema["properties"]["options"]["items"]["type"] == "object"

    assert result.draft == draft
    assert (result.provider, result.model, result.live) == ("gemini", MODEL_VERSION, True)
    assert result.request_id == "mock-response-id"
    assert result.latency_ms >= 0
    assert result.usage["input_tokens"] == 176
    assert result.usage["output_tokens"] == 87
    assert result.usage["total_tokens"] == 284
    assert result.usage["thoughts_tokens"] == 21
    assert API_KEY not in repr(result)


@pytest.mark.parametrize(
    ("sdk_error", "expected", "retryable", "retry_after"),
    [
        (_api_error(401, status="UNAUTHENTICATED"), ProviderAuthError, False, None),
        (_api_error(403, status="PERMISSION_DENIED"), ProviderAuthError, False, None),
        (
            _api_error(
                400,
                status="INVALID_ARGUMENT",
                details=[
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "reason": "API_KEY_INVALID",
                    },
                ],
            ),
            ProviderAuthError,
            False,
            None,
        ),
        (_api_error(404, status="NOT_FOUND"), ProviderConfigError, False, None),
        (
            _api_error(429, status="RESOURCE_EXHAUSTED", headers={"Retry-After": "3"}),
            ProviderRateLimited,
            True,
            3,
        ),
        (
            _api_error(
                429,
                status="RESOURCE_EXHAUSTED",
                details=[
                    {
                        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                        "violations": [
                            {
                                "quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                                "quotaMetric": "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                            },
                        ],
                    },
                ],
            ),
            ProviderQuotaExhausted,
            False,
            None,
        ),
        (httpx2.ReadTimeout(f"timed out with header {API_KEY}"), ProviderUnavailable, True, None),
        (_api_error(503, status="UNAVAILABLE"), ProviderUnavailable, True, None),
    ],
    ids=["auth", "permissions", "invalid-key", "model", "rate-limit", "daily-quota", "timeout", "5xx"],
)
def test_sdk_errors_are_classified_and_sanitized(
    generation_request, sdk_error, expected, retryable, retry_after, caplog,
):
    client, call = _sdk_mock(error=sdk_error)
    provider = GeminiProvider(MODEL, api_key=API_KEY, timeout_s=8, client=client)

    with pytest.raises(expected) as caught:
        provider.generate(generation_request)

    call.assert_called_once()
    assert caught.value.retryable is retryable
    assert getattr(caught.value, "retry_after", None) == retry_after
    _assert_sanitized(caught.value, caplog)


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (
            types.GenerateContentResponse(
                prompt_feedback=types.GenerateContentResponsePromptFeedback(block_reason="SAFETY")
            ),
            ProviderRefusal,
        ),
        (
            types.GenerateContentResponse(candidates=[_candidate(None, finish_reason="SAFETY")]),
            ProviderRefusal,
        ),
        (
            types.GenerateContentResponse(
                candidates=[_candidate(f'{{"partial":"{API_KEY}', finish_reason="MAX_TOKENS")]
            ),
            ProviderBadOutput,
        ),
        (
            types.GenerateContentResponse(candidates=[_candidate(f"not JSON {API_KEY}")]),
            ProviderBadOutput,
        ),
    ],
    ids=["blocked-prompt", "blocked-answer", "truncated", "non-json"],
)
def test_rejected_outputs_hide_provider_payload(generation_request, response, expected, caplog):
    client, call = _sdk_mock(response=response)
    provider = GeminiProvider(MODEL, api_key=API_KEY, timeout_s=8, client=client)

    with pytest.raises(expected) as caught:
        provider.generate(generation_request)

    call.assert_called_once()
    _assert_sanitized(caught.value, caplog)
