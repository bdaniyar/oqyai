import asyncio
import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx2
import pytest
from fastapi.testclient import TestClient
from google import genai
from google.genai import errors

from app.coach import (
    FALLBACK,
    PATH,
    PRIMARY,
    PROFILES,
    Coach,
    DemoProfile,
    output_schema,
)
from app.coach_diagnostics import provider_diagnostic
from app.main import create_app
from app.wire import validate_wire

PROFILE = "inference_practice"


def recommendation(config):
    properties = config.response_json_schema["properties"]
    return {
        "focus_skill": properties["focus_skill"]["enum"][0],
        "summary": properties["summary"]["enum"][0],
        "reason": properties["reason"]["enum"][0],
        "strategies": properties["strategies"]["items"]["enum"][:2],
    }


def reply(body, *, stop="STOP"):
    text = json.dumps(body, ensure_ascii=False) if isinstance(body, dict) else body
    return SimpleNamespace(text=text, candidates=[SimpleNamespace(finish_reason=stop)])


async def valid_reply(*, model, contents, config):
    assert model in {PRIMARY, FALLBACK}
    assert config.response_mime_type == "application/json"
    return reply(recommendation(config))


def provider(side_effect=valid_reply):
    generate = AsyncMock(side_effect=side_effect)
    sdk = SimpleNamespace(
        aio=SimpleNamespace(
            models=SimpleNamespace(generate_content=generate), aclose=AsyncMock()
        ),
        close=Mock(),
    )
    return sdk, generate


@pytest.fixture(autouse=True)
def no_live_key(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("COACH_FREE_TIER_CONFIRMED", "0")


@pytest.fixture()
def app_client(monkeypatch):
    def start(coach):
        monkeypatch.setattr(Coach, "from_environment", lambda: coach)
        return TestClient(create_app(database_url=""))

    return start


def test_valid_profiles_cache_and_payload(app_client):
    sdk, generate = provider()
    with app_client(Coach(sdk)) as client:
        first = client.post(PATH, json={"profile_id": PROFILE})
        second = client.post(PATH, json={"profile_id": "information_practice"})
        cached = client.post(PATH, json={"profile_id": PROFILE})
    assert first.status_code == second.status_code == cached.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    assert first.json() == cached.json()
    assert first.json()["focus_skill"] == "inference"
    assert second.json()["focus_skill"] == "locate_information"
    assert first.json()["strategies"] != second.json()["strategies"]
    assert first.json()["source"] == "gemini"
    validate_wire("CoachDemoResponse", first.json())
    assert generate.await_count == 2
    for call, host_response in zip(
        generate.await_args_list, [first, second], strict=True
    ):
        payload = json.loads(call.kwargs["contents"])
        assert payload == PROFILES[host_response.json()["profile_id"]].payload(
            host_response.json()["focus_skill"]
        )
        assert set(payload) == {"language", "grade_band", "focus_skill", "skills"}
        assert payload["language"] == "ru" and payload["grade_band"] == "7-9"
        for metrics in payload["skills"].values():
            assert set(metrics) == {
                "observations",
                "evidence_score",
                "recommended_level",
            }


def test_sdk_uses_local_timeout_without_a_short_provider_deadline(monkeypatch):
    requests = []
    original_client = genai.Client

    async def upstream(request):
        requests.append(request)
        # Gemini rejects the wire header emitted by HttpOptions(timeout=5000).
        # Mock it at the real SDK transport boundary so config regression fails.
        if request.headers.get("X-Server-Timeout") == "5":
            return httpx2.Response(
                400,
                json={
                    "error": {
                        "code": 400,
                        "status": "INVALID_ARGUMENT",
                        "message": "Manually set deadline 5s is too short. Minimum allowed deadline is 10s.",
                    },
                },
            )
        assert "X-Server-Timeout" not in request.headers
        body = json.loads(request.content)
        assert request.url.path.endswith(f"/models/{PRIMARY}:generateContent")
        assert "api_key" not in str(request.url)
        payload = json.loads(body["contents"][0]["parts"][0]["text"])
        assert payload == PROFILES[PROFILE].payload("inference")
        config = body["generationConfig"]
        assert config["responseMimeType"] == "application/json"
        assert "thinkingConfig" not in config
        assert config["maxOutputTokens"] == 8192
        schema = config["responseJsonSchema"]
        assert schema["additionalProperties"] is False
        assert "minLength" not in json.dumps(schema) and "maxLength" not in json.dumps(
            schema
        )
        response_text = json.dumps(
            recommendation(SimpleNamespace(response_json_schema=schema))
        )
        return httpx2.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "role": "model",
                            "parts": [{"text": response_text}],
                        },
                        "finishReason": "STOP",
                    }
                ]
            },
        )

    def test_transport(*args, **kwargs):
        options = kwargs["http_options"]
        assert options.retry_options.attempts == 1
        options.httpx_async_client = httpx2.AsyncClient(
            transport=httpx2.MockTransport(upstream),
        )
        return original_client(*args, **kwargs)

    for key, value in {
        "GEMINI_API_KEY": "not-a-real-key",
        "COACH_FREE_TIER_CONFIRMED": "1",
        "COACH_FALLBACK_FREE_TIER_CONFIRMED": "0",
        "COACH_TIMEOUT": "5",
        "COACH_MAX_CALLS": "2",
        "LLM_MAX_RETRIES": "0",
        "LLM_PROVIDER": "gemini",
        "LLM_MODEL": PRIMARY,
    }.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(genai, "Client", test_transport)
    app = create_app(database_url="")
    with TestClient(app) as client:
        assert app.state.coach.timeout == 5
        response = client.post(PATH, json={"profile_id": PROFILE})
    assert response.status_code == 200
    assert response.json()["focus_skill"] == "inference"
    assert len(requests) == 1


def test_invalid_deadline_logs_only_safe_diagnostic_and_never_retries(
    app_client, caplog
):
    error = errors.ClientError(
        400,
        {
            "error": {
                "status": "INVALID_ARGUMENT",
                "message": (
                    "Manually set deadline 5s is too short. Minimum allowed deadline is 10s. "
                    "Authorization: Bearer sensitive-credential"
                ),
            }
        },
    )
    sdk, generate = provider([error])
    with (
        app_client(Coach(sdk, retries=1, fallback=True)) as client,
        caplog.at_level(logging.INFO, logger="app.coach"),
    ):
        response = client.post(PATH, json={"profile_id": PROFILE})
    assert response.status_code == 503
    assert response.json() == {"error": {"code": "temporarily_unavailable"}}
    assert generate.await_count == 1
    assert "code=400 status=INVALID_ARGUMENT" in caplog.text
    assert "deadline 5s is below the 10s minimum" in caplog.text
    assert "X-Server-Timeout" in caplog.text
    assert "sensitive-credential" not in caplog.text
    assert "Authorization" not in caplog.text


def test_invalid_field_diagnostics_do_not_echo_provider_payload():
    error = errors.ClientError(
        400,
        {
            "error": {
                "status": "INVALID_ARGUMENT",
                "message": "Unknown field minLength. key=secret-value",
                "details": [
                    {
                        "@type": "type.googleapis.com/google.rpc.BadRequest",
                        "fieldViolations": [
                            {
                                "field": "generationConfig.responseJsonSchema.properties.summary.minLength",
                                "description": "Rejected token opaque-test-value",
                            }
                        ],
                    }
                ],
            }
        },
    )
    assert provider_diagnostic(error) == {
        "http_code": 400,
        "status": "INVALID_ARGUMENT",
        "message": "Request contains an unknown field",
        "fields": ["generationConfig.responseJsonSchema.properties.summary.minLength"],
    }


@pytest.mark.parametrize(
    "field, value",
    [
        ("guest_id", "private-id"),
        ("access_token", "private-token"),
        ("name", "private-name"),
        ("raw_attempts", ["private-response"]),
        ("skills", {"real_profile": {"observations": 5}}),
        ("consent", True),
    ],
)
def test_rejects_real_learner_data(app_client, field, value):
    sdk, generate = provider()
    with app_client(Coach(sdk)) as client:
        response = client.post(PATH, json={"profile_id": PROFILE, field: value})
        assert response.status_code == 422
        assert response.json() == {"error": {"code": "validation_error"}}
        assert response.headers["cache-control"] == "no-store"
        assert (
            client.post(PATH, json={"profile_id": "actual_student"}).status_code == 422
        )
    generate.assert_not_awaited()


def test_request_metadata_never_enters_provider_payload(app_client):
    sdk, generate = provider()
    with app_client(Coach(sdk)) as client:
        response = client.post(
            PATH,
            json={"profile_id": PROFILE},
            headers={
                "Authorization": "Bearer private-token",
                "Cookie": "private-cookie",
            },
        )
    assert response.status_code == 200
    assert "private" not in str(generate.await_args.kwargs)
    assert "testclient" not in str(generate.await_args.kwargs)


def test_missing_key_does_not_affect_health():
    with TestClient(create_app(database_url="")) as client:
        response = client.post(PATH, json={"profile_id": PROFILE})
        assert response.json() == {"error": {"code": "temporarily_unavailable"}}
        assert response.status_code == 503
        assert client.get("/healthz").status_code == 200


def test_key_alone_does_not_enable_external_calls(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "unused-test-key")
    assert Coach.from_environment().client is None


def test_insufficient_data_does_not_call_provider(app_client, monkeypatch):
    sdk, generate = provider()
    observations = PROFILES[PROFILE].observations
    monkeypatch.setitem(
        PROFILES, PROFILE, DemoProfile((type(observations[0])(), *observations[1:]))
    )
    with app_client(Coach(sdk)) as client:
        assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 422
    generate.assert_not_awaited()


@pytest.mark.parametrize(
    "mutation",
    ["extra", "wrong_focus", "invented", "duplicate", "long", "json", "truncated"],
)
def test_guardrails_reject_bad_output_without_retry(app_client, mutation):
    async def malformed(*, model, contents, config):
        body = recommendation(config)
        if mutation == "json":
            return reply("{invalid json")
        if mutation == "truncated":
            return reply(body, stop="MAX_TOKENS")
        changes = {
            "extra": {"unexpected": "field"},
            "wrong_focus": {"focus_skill": "main_idea"},
            "invented": {"reason": "Ты дал верные ответы в 98% заданий."},
            "duplicate": {"strategies": [body["strategies"][0]] * 2},
            "long": {"summary": "x" * 181},
        }
        return reply(body | changes[mutation])

    sdk, generate = provider(malformed)
    with app_client(Coach(sdk)) as client:
        response = client.post(PATH, json={"profile_id": PROFILE})
        assert response.status_code == 503
        assert "98%" not in response.text
    assert generate.await_count == 1


def http_error(code):
    return errors.ClientError(code, {"error": {"message": "private upstream value"}})


@pytest.mark.parametrize("status", [503, 504])
def test_provider_unavailable_and_retry_cap(app_client, status, caplog):
    sdk, generate = provider([http_error(status), http_error(status)])
    with app_client(Coach(sdk)) as client:
        assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 503
    assert generate.await_count == 2
    assert "private upstream value" not in caplog.text


def test_timeout(app_client):
    async def hang(**kwargs):
        await asyncio.sleep(10)

    sdk, generate = provider(hang)
    with app_client(Coach(sdk, timeout=0.01, retries=0)) as client:
        assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 503
    assert generate.await_count == 1


@pytest.mark.parametrize("confirmed", [False, True])
def test_quota_fallback_requires_confirmation(app_client, confirmed):
    schema = output_schema("inference")
    sdk, generate = provider(
        [
            http_error(429),
            reply(recommendation(SimpleNamespace(response_json_schema=schema))),
        ]
    )
    with app_client(Coach(sdk, fallback=confirmed)) as client:
        response = client.post(PATH, json={"profile_id": PROFILE})
    assert response.status_code == (200 if confirmed else 429)
    assert [c.kwargs["model"] for c in generate.await_args_list] == (
        [PRIMARY, FALLBACK] if confirmed else [PRIMARY]
    )
    if not confirmed:
        assert response.headers["retry-after"] == "60"


def test_provider_budget_counts_retries(app_client):
    sdk, generate = provider([http_error(503)])
    with app_client(Coach(sdk, max_calls=1)) as client:
        assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 503
        assert (
            client.post(PATH, json={"profile_id": "information_practice"}).status_code
            == 503
        )
    assert generate.await_count == 1


def test_endpoint_rate_limit(app_client):
    sdk, generate = provider()
    with app_client(Coach(sdk)) as client:
        for _ in range(4):
            assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 200
        assert client.post(PATH, json={"profile_id": PROFILE}).status_code == 429
    assert generate.await_count == 1
