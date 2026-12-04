from __future__ import annotations

import json

import pytest

from oqyai_content import cli, settings

from .conftest import DEMO_PACK_PATH


@pytest.fixture(autouse=True)
def isolated_generation_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "REPO_ROOT", tmp_path)
    for name in ("LLM_PROVIDER", "LLM_MODEL", "LLM_FALLBACK_MODEL", "LLM_TIMEOUT", "LLM_MAX_RETRIES", "LLM_MAX_CALLS"):
        monkeypatch.delenv(name, raising=False)


def test_live_generate_without_credentials_fails_cleanly(workspace, monkeypatch, capsys):
    for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    code = cli.main(["--catalog", str(workspace["catalog"]), "generate", "--provider", "anthropic", "--source-id", "demo-original-library-01",
                     "--skill", "locate_information", "--difficulty", "1", "--grade", "7", "--out", str(workspace["drafts"])])
    assert code == 3
    assert "ANTHROPIC_API_KEY" in capsys.readouterr().err
    assert list(workspace["drafts"].iterdir()) == []


def test_fake_generate_review_and_check_from_the_cli(workspace, draft, tmp_path, capsys):
    response = tmp_path / "fake.json"
    response.write_text(json.dumps(draft, ensure_ascii=False), encoding="utf-8")
    code = cli.main(["--catalog", str(workspace["catalog"]), "generate", "--provider", "fake", "--fake-response", str(response),
                     "--source-id", "demo-original-library-01", "--skill", "locate_information", "--difficulty", "1",
                     "--grade", "7", "--out", str(workspace["drafts"])])
    captured = capsys.readouterr()
    assert code == 0, captured
    assert "fake" in captured.err
    drafts = list(workspace["drafts"].glob("*.json"))
    assert len(drafts) == 1
    assert cli.main(["--catalog", str(workspace["catalog"]), "review", str(drafts[0])]) == 0
    assert "ТЕСТОВЫЙ ПРОВАЙДЕР" in capsys.readouterr().out
    assert cli.main(["check", str(DEMO_PACK_PATH)]) == 0


def test_gemini_daily_quota_stops_remaining_plan_without_fallback(workspace, tmp_path, monkeypatch, capsys):
    from oqyai_content.providers import FakeProvider, ProviderQuotaExhausted

    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"items": [
        {"source_id": "demo-original-library-01", "skill": "locate_information", "difficulty": 1},
        {"source_id": "demo-original-library-01", "skill": "locate_information", "difficulty": 2},
    ]}), encoding="utf-8")
    provider = FakeProvider([ProviderQuotaExhausted("daily quota")], model="gemini-3.8-flash")
    monkeypatch.setattr(cli, "GeminiProvider", lambda *args, **kwargs: provider)
    monkeypatch.setenv("GEMINI_API_KEY", "simulated-gemini-key")
    code = cli.main([
        "--catalog", str(workspace["catalog"]), "generate", "--provider", "gemini",
        "--confirm-free-tier", "--plan", str(plan), "--out", str(workspace["drafts"]),
    ])

    assert code == 4
    assert len(provider.calls) == 1
    output = capsys.readouterr().out
    assert "0/2" in output and "1/12" in output
    assert "simulated-gemini-key" not in output


def test_gemini_outage_stops_the_remaining_plan(workspace, tmp_path, monkeypatch, capsys):
    from oqyai_content import generate
    from oqyai_content.providers import FakeProvider, ProviderUnavailable

    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"items": [
        {"source_id": "demo-original-library-01", "skill": "locate_information", "difficulty": difficulty}
        for difficulty in (1, 2, 3, 1)
    ]}), encoding="utf-8")
    provider = FakeProvider([ProviderUnavailable("HTTP 503")] * 4, model="gemini-3.8-flash")
    sleeps = []
    monkeypatch.setattr(cli, "GeminiProvider", lambda *args, **kwargs: provider)
    monkeypatch.setattr(generate.time, "sleep", sleeps.append)
    monkeypatch.setattr(generate.random, "uniform", lambda lower, upper: upper)
    monkeypatch.setenv("GEMINI_API_KEY", "simulated-gemini-key")

    code = cli.main([
        "--catalog", str(workspace["catalog"]), "generate", "--provider", "gemini",
        "--confirm-free-tier", "--plan", str(plan), "--out", str(workspace["drafts"]),
        "--max-attempts", "1", "--max-calls", "9",
    ])

    assert code == 4 and len(provider.calls) == 3
    assert sleeps == [2, 4]
    output = capsys.readouterr().out
    assert "3 consecutive transient provider failures" in output
    assert "0/4" in output and "3/9" in output
    assert "simulated-gemini-key" not in output


def test_anthropic_cli_disables_the_sdk_retry_and_fallback(monkeypatch):
    sdk_options = {}
    adapter_options = {}

    def client(**kwargs):
        sdk_options.update(kwargs)
        return "fake-sdk-client"

    def adapter(*args, **kwargs):
        adapter_options.update(kwargs)
        return "fake-adapter"

    monkeypatch.setattr("anthropic.Anthropic", client)
    monkeypatch.setattr(cli, "AnthropicProvider", adapter)
    settings = cli.GenerationSettings(
        provider="anthropic", model="claude-test", fallback_model=None, timeout=30,
        max_attempts=2, max_calls=12, effort="high", api_key="test-key",
    )
    assert cli._providers(cli.build_parser().parse_args(["generate"]), settings) == ("fake-adapter", None)
    assert sdk_options["max_retries"] == 0
    assert adapter_options["sdk_retries"] == 0 and adapter_options["fallback"] is False
