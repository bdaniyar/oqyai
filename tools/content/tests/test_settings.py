import pytest

from oqyai_content import cli, settings
from oqyai_content.providers import ProviderAuthError, ProviderConfigError


@pytest.fixture(autouse=True)
def isolated_environment_file(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "REPO_ROOT", tmp_path)


def arguments(*flags):
    return cli.build_parser().parse_args(["generate", *flags])


def test_default_repository_env_and_setting_precedence(tmp_path):
    (tmp_path / ".env").write_text(
        "GEMINI_API_KEY=editor-test-token\nLLM_MODEL=gemini-3.1-flash-lite\n"
        "LLM_MAX_CALLS=4\nLLM_TIMEOUT=20\nLLM_MAX_RETRIES=0\n",
        encoding="utf-8",
    )
    resolved = settings.generation_settings(
        arguments("--confirm-free-tier", "--model", "gemini-4-hydrogen", "--max-calls", "8"),
        {"GEMINI_API_KEY": "env-test-token", "LLM_MODEL": "gemini-3.5-flash-lite", "LLM_TIMEOUT": "45"},
    )

    assert resolved.model == "gemini-4-hydrogen"
    assert resolved.max_calls == 8
    assert resolved.timeout == 45
    assert resolved.max_attempts == 1
    assert resolved.api_key == "env-test-token"
    assert "test-token" not in repr(resolved)


@pytest.mark.parametrize("before_command", [True, False])
def test_env_file_can_be_selected_from_both_flag_positions(tmp_path, before_command):
    env_file = tmp_path / "secret.env"
    env_file.write_text("GEMINI_API_KEY=operator-test-key\nLLM_MODEL=gemini-3.1-flash-lite\n", encoding="utf-8")
    file_flags = ["--env-file", str(env_file)]
    command = ["generate", "--confirm-free-tier"]
    args = cli.build_parser().parse_args(file_flags + command if before_command else command + file_flags)

    assert settings.generation_settings(args, {}).model == "gemini-3.1-flash-lite"


def test_missing_explicit_env_file_is_an_error(tmp_path):
    with pytest.raises(ProviderConfigError, match="--env-file"):
        settings.generation_settings(arguments("--env-file", str(tmp_path / "missing")), {})


def test_gemini_requires_independent_confirmation_for_each_model():
    environ = {"GEMINI_API_KEY": "sample-key", "LLM_FALLBACK_MODEL": "gemini-3.1-flash-lite"}
    with pytest.raises(ProviderConfigError, match="--confirm-free-tier"):
        settings.generation_settings(arguments(), environ)
    primary = settings.generation_settings(arguments("--confirm-free-tier"), environ)
    assert primary.model == "gemini-3.5-flash-lite"
    assert primary.fallback_model is None

    args = arguments("--confirm-free-tier", "--confirm-fallback-quota")
    with_fallback = settings.generation_settings(args, environ)
    assert with_fallback.fallback_model == "gemini-3.1-flash-lite"


def test_sdk_google_key_is_not_used_implicitly():
    with pytest.raises(ProviderAuthError, match="GEMINI_API_KEY"):
        settings.generation_settings(arguments("--confirm-free-tier"), {"GOOGLE_API_KEY": "unrelated"})


@pytest.mark.parametrize("name", ["LLM_MODEL", "LLM_FALLBACK_MODEL"])
def test_models_outside_free_tier_allowlist_are_rejected_without_echoing_input(name):
    with pytest.raises(ProviderConfigError, match="allowlist") as exc:
        settings.generation_settings(
            arguments("--confirm-free-tier", "--confirm-fallback-quota"),
            {"GEMINI_API_KEY": "sample-key", name: "untrusted-value"},
        )
    assert "untrusted-value" not in str(exc.value)


@pytest.mark.parametrize(("flag", "value"), [("--timeout", "inf"), ("--timeout", "nan"), ("--max-retries", "-1"), ("--max-calls", "0")])
def test_invalid_budget_values_fail_before_any_provider_call(flag, value):
    with pytest.raises(ProviderConfigError):
        settings.generation_settings(arguments("--confirm-free-tier", flag, value), {"GEMINI_API_KEY": "sample-key"})
