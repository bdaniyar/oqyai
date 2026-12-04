"""oqyai-content: generate -> validate/review -> approve -> publish -> check."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .common import DRAFTS_DIR, PACKS_DIR, REVIEWS_DIR, SKILLS, ContentError, read_json
from .generate import CallBudget, generate_one, load_source
from .gemini import GeminiProvider
from .packcheck import engine_walk_errors, pack_bytes, pack_errors
from .providers import AnthropicProvider, FakeProvider, Provider, ProviderAuthError, ProviderConfigError
from .publish import publish
from .review import approve, load_draft, render
from .settings import EFFORTS, PROVIDERS, GenerationSettings, generation_settings


def _providers(args: argparse.Namespace, settings: GenerationSettings) -> tuple[Provider, Provider | None]:
    if settings.provider == "fake":
        script = [read_json(Path(path)) for path in args.fake_response]
        print("ВНИМАНИЕ: тестовый fake-провайдер. Результат не является живой генерацией и не публикуется.", file=sys.stderr)
        return FakeProvider(script, model=settings.model), None

    if settings.provider == "gemini":
        assert settings.api_key is not None
        primary = GeminiProvider(settings.model, api_key=settings.api_key, timeout_s=settings.timeout)
        fallback = None
        if settings.fallback_model is not None:
            fallback = GeminiProvider(settings.fallback_model, api_key=settings.api_key, timeout_s=settings.timeout)
        return primary, fallback

    import anthropic

    try:
        client = anthropic.Anthropic(
            api_key=settings.api_key,
            auth_token=settings.auth_token,
            profile=settings.profile,
            timeout=settings.timeout,
            max_retries=0,
        )
    except anthropic.CredentialsError:
        raise ProviderAuthError("Anthropic credentials could not be loaded.") from None
    except (TypeError, ValueError):
        raise ProviderConfigError("Anthropic client configuration is invalid.") from None
    return AnthropicProvider(
        settings.model, effort=settings.effort, sdk_retries=0, fallback=False, client=client,
    ), None


def cmd_generate(args: argparse.Namespace) -> int:
    if args.plan:
        plan = read_json(Path(args.plan))
        items = [{"grade": plan.get("grade", 8), **item} for item in plan["items"]]
    else:
        if not (args.source_id and args.skill and args.difficulty and args.grade):
            raise ContentError("give --plan, or --source-id, --skill, --difficulty and --grade")
        items = [{"source_id": args.source_id, "skill": args.skill, "difficulty": args.difficulty, "grade": args.grade}]

    settings = generation_settings(args)
    provider, fallback = _providers(args, settings)
    budget = CallBudget(settings.max_calls)
    accepted = 0
    exit_code = 5
    totals = {"input_tokens": 0, "output_tokens": 0}
    for item in items:
        if budget.used >= budget.max_calls:
            print("остановлено: исчерпан лимит вызовов", file=sys.stderr)
            break
        source = load_source(item["source_id"], Path(args.catalog) if args.catalog else None)
        outcome = generate_one(
            provider,
            source,
            skill=item["skill"],
            difficulty=item["difficulty"],
            grade=item["grade"],
            out_dir=Path(args.out),
            budget=budget,
            max_attempts=settings.max_attempts,
            fallback_provider=fallback,
        )
        label = f"{item['source_id']} {item['skill']} d{item['difficulty']}"
        generation = outcome.envelope["generation"] if outcome.accepted else outcome.envelope
        for attempt in generation["attempts"]:
            for key, value in attempt.get("usage", {}).items():
                totals[key] = totals.get(key, 0) + value

        if outcome.accepted:
            accepted += 1
            print(f"OK   {label} -> {outcome.path} ({generation['model']}, {generation['latency_ms']} ms, {generation['usage']})")
        else:
            print(f"FAIL {label}: {outcome.envelope['reason']} (запись: {outcome.path})")
            exit_code = outcome.envelope["exit_code"]
            if outcome.stop_run:
                break

    print(f"\nвалидных черновиков: {accepted}/{len(items)} · вызовов модели: {budget.used}/{budget.max_calls} · токены: {totals}")
    return 0 if accepted == len(items) else exit_code


def cmd_review(args: argparse.Namespace) -> int:
    worst = 0
    for path in args.drafts:
        loaded = load_draft(Path(path), Path(args.catalog) if args.catalog else None)
        print(render(loaded))
        print("-" * 72)
        worst = max(worst, 0 if loaded.report.ok else 5)
    return worst


def cmd_approve(args: argparse.Namespace) -> int:
    if not sys.stdin.isatty():
        raise ContentError("approve is an interactive human review and needs a terminal (TTY)")
    approve(Path(args.draft), reviewer=args.reviewer, ask=input, reviews_dir=Path(args.reviews_dir),
            catalog_path=Path(args.catalog) if args.catalog else None)
    return 0


def cmd_publish(args: argparse.Namespace) -> int:
    pack_path, manifest_path, manifest = publish(
        Path(args.base),
        [Path(path) for path in args.reviews],
        out_dir=Path(args.out_dir),
        reviews_dir=Path(args.reviews_dir),
        version=args.version,
        allow_test_provider=args.test_only,
        catalog_path=Path(args.catalog) if args.catalog else None,
    )
    print(f"опубликован {manifest['pack_id']} v{manifest['pack_version']}: {pack_path}")
    print(f"заданий: {manifest['task_count']} (AI: {len(manifest['ai_tasks'])}), размер: {manifest['pack_bytes']} байт")
    print(f"manifest: {manifest_path}")
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    pack = read_json(Path(args.pack))
    errors = pack_errors(pack)
    if not errors:
        errors = engine_walk_errors(pack)
    if errors:
        for error in errors:
            print(f"ошибка: {error}")
        return 6
    skills = {skill: sorted(t["difficulty"] for t in pack["tasks"] if t["phase"] == "practice" and t["skill"] == skill) for skill in SKILLS}
    print(f"OK {pack['pack_id']} v{pack['pack_version']}: {len(pack['tasks'])} заданий, {pack_bytes(pack)} байт, практика {skills}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="oqyai-content", description=__doc__)
    parser.add_argument("--catalog", help="source catalog (default content/sources/catalog.json)")
    parser.add_argument("--env-file", type=Path, help="credentials/settings file (default repository .env)")
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser("generate", help="draft task(s) with the LLM and validate them")
    gen.add_argument("--plan", help="JSON plan with items [{source_id, skill, difficulty, grade}]")
    gen.add_argument("--source-id")
    gen.add_argument("--skill", choices=SKILLS)
    gen.add_argument("--difficulty", type=int, choices=(1, 2, 3))
    gen.add_argument("--grade", type=int, choices=(7, 8, 9))
    gen.add_argument("--out", default=str(DRAFTS_DIR))
    gen.add_argument("--env-file", type=Path, default=argparse.SUPPRESS, help="override repository .env")
    gen.add_argument("--provider", choices=PROVIDERS, help="generator backend (default Gemini)")
    gen.add_argument("--fake-response", action="append", default=[], help="draft JSON returned by the fake provider")
    gen.add_argument("--model", help="primary provider model")
    gen.add_argument("--fallback-model", help="Gemini fallback model after separate quota confirmation")
    gen.add_argument("--confirm-free-tier", action="store_true", help="confirm available free quota for the Gemini primary model")
    gen.add_argument("--confirm-fallback-quota", action="store_true", help="confirm available free quota for the fallback Gemini model")
    gen.add_argument("--effort", choices=EFFORTS, help="Anthropic effort")
    gen.add_argument("--timeout", type=float, help="seconds per provider request")
    retry = gen.add_mutually_exclusive_group()
    retry.add_argument("--max-attempts", type=int, help="provider calls per task, including fallback")
    retry.add_argument("--max-retries", type=int, help="additional provider calls per task, including fallback")
    gen.add_argument("--max-calls", type=int, help="hard cap on all provider calls for this run")
    gen.add_argument("--no-fallback", action="store_true", help="explicitly keep Gemini fallback disabled")
    gen.set_defaults(func=cmd_generate)

    rev = sub.add_parser("review", help="show draft(s) with deterministic validation results")
    rev.add_argument("drafts", nargs="+")
    rev.set_defaults(func=cmd_review)

    app = sub.add_parser("approve", help="interactive human editorial review of one draft")
    app.add_argument("draft")
    app.add_argument("--reviewer", required=True)
    app.add_argument("--reviews-dir", default=str(REVIEWS_DIR))
    app.set_defaults(func=cmd_approve)

    pub = sub.add_parser("publish", help="build a new immutable pack version from approved drafts")
    pub.add_argument("--base", required=True)
    pub.add_argument("--reviews", nargs="+", required=True)
    pub.add_argument("--version", type=int)
    pub.add_argument("--out-dir", default=str(PACKS_DIR))
    pub.add_argument("--reviews-dir", default=str(REVIEWS_DIR))
    pub.add_argument("--test-only", action="store_true", help="allow fake-provider drafts (never into content/packs)")
    pub.set_defaults(func=cmd_publish)

    chk = sub.add_parser("check", help="validate a pack (schema, invariants, engine walk-through)")
    chk.add_argument("pack")
    chk.set_defaults(func=cmd_check)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except ContentError as error:
        print(f"ошибка: {error}", file=sys.stderr)
        return error.exit_code
    except KeyboardInterrupt:
        print("прервано", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
