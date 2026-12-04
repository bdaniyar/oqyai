import { useEffect, useRef, useState } from "react";

import { useServices } from "../../app/services";
import { diagnosticAnswered, taskById } from "../../engine/engine";
import { useT } from "../../i18n/context";
import { StaleTaskError, openHint, recordAnswer, type Snapshot } from "../../storage/repository";
import { Button, LevelMeter, Notice, PassageView, ProgressBar, SkillBadge } from "../components";
import { Icons } from "../icons";
import { journeyOf } from "../journey";

const LETTERS = ["A", "B", "C", "D"];

export function TaskScreen({ snapshot, taskId }: { snapshot: Snapshot; taskId: string }) {
  const t = useT();
  const { db, outbox } = useServices();
  const { pack, learner } = snapshot;
  const task = taskById(pack, taskId)!;
  const passage = pack.passages.find((item) => item.id === task.passage_id)!;
  const journey = journeyOf(pack, learner.engine);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Synchronous guard against double taps before React re-renders.
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const hintOpen = learner.hint_task_id === task.id;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [taskId]);
  const skillState = learner.engine.skills[task.skill];

  const eyebrow =
    task.phase === "diagnostic"
      ? t.task.diagnostic(diagnosticAnswered(pack, learner.engine) + 1, pack.diagnostic_task_ids.length)
      : `${t.task.practice} · ${t.skills[task.skill]} · ${t.task.level(task.difficulty)}`;
  const why =
    task.phase === "diagnostic"
      ? t.task.whyDiagnostic
      : `${t.task.whyPractice(t.skills[task.skill], skillState.e, 2 * skillState.n)} ${
          task.difficulty === skillState.level
            ? t.task.difficulty(skillState.level)
            : t.task.difficultyFallback(skillState.level, task.difficulty)
        }`;

  async function showHint() {
    setProblem(null);
    try {
      await openHint(db, task.id);
    } catch (error) {
      setProblem(error instanceof StaleTaskError ? t.task.stale : t.task.saveFailed);
    }
  }

  async function submit() {
    if (!selected || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await recordAnswer(db, task.id, selected);
      // Committed locally; the live snapshot now shows feedback. Try to send.
      void outbox.flush("answer");
    } catch (error) {
      setProblem(error instanceof StaleTaskError ? t.task.stale : t.task.saveFailed);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-bold text-oq-800">{eyebrow}</span>
          <span className="text-stone-600 tabular-nums">{t.route.overall(journey.solved, journey.total)}</span>
        </div>
        <ProgressBar value={journey.solved} max={journey.total} label={t.route.overall(journey.solved, journey.total)} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-white/70 px-3 py-2.5 ring-1 ring-stone-200">
        <SkillBadge skill={task.skill} />
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-stone-700">
          <LevelMeter level={task.difficulty} skill={task.skill} /> {t.task.levelOf(task.difficulty)}
        </span>
        <p className="basis-full text-sm leading-snug text-stone-700" data-testid="why-task">
          <Icons.compass size={14} className="mr-1 inline-block align-[-2px] text-oq-700" />
          {why}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
        <div className="lg:sticky lg:top-20">
          <PassageView passage={passage} />
        </div>

        <div className="flex flex-col gap-4">
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-[1.35rem] leading-snug font-extrabold tracking-tight text-ink outline-none sm:text-2xl"
          >
            {task.question}
          </h1>

          <fieldset className="flex flex-col gap-2.5" disabled={busy}>
            <legend className="sr-only">{t.task.answers}</legend>
            {task.options.map((option, index) => {
              const checked = selected === option.id;
              return (
                <label
                  key={option.id}
                  className={`group relative flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 bg-white px-3.5 py-3 text-[17px] leading-snug transition-colors has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-oq-500 ${
                    checked ? "border-oq-600 bg-oq-50 shadow-[0_3px_0_var(--color-oq-600)]" : "border-stone-200 shadow-[0_3px_0_#e7e5e4] hover:border-stone-300"
                  }`}
                >
                  <input
                    type="radio"
                    name={`answer-${task.id}`}
                    value={option.id}
                    checked={checked}
                    onChange={() => setSelected(option.id)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                  <span
                    aria-hidden="true"
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border-2 text-sm font-extrabold ${
                      checked ? "border-oq-600 bg-oq-600 text-white" : "border-stone-300 text-stone-600"
                    }`}
                  >
                    {LETTERS[index]}
                  </span>
                  <span className="text-ink">{option.text}</span>
                </label>
              );
            })}
          </fieldset>

          {hintOpen ? (
            <div className="pop-in rounded-2xl border-2 border-sun-300 bg-sun-100 px-4 py-3">
              <p className="flex items-center gap-2 font-extrabold text-ink">
                <Icons.bulb size={18} className="text-sun-600" /> {t.task.hint}
              </p>
              <p className="mt-1 leading-relaxed text-stone-800" data-testid="hint-text">
                {task.hint}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <Button variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => void showHint()} disabled={busy}>
                <Icons.bulb size={18} className="text-sun-600" /> {t.task.showHint}
              </Button>
              <p className="text-sm text-stone-600">{t.task.hintCost}</p>
            </div>
          )}

          {problem && (
            <Notice tone="warning" icon={<Icons.alert size={18} />}>
              <span role="alert">{problem}</span>
            </Notice>
          )}

          <div className="flex flex-col gap-1.5 pb-2">
            <Button className="w-full" onClick={() => void submit()} disabled={!selected || busy} aria-describedby="answer-help">
              {busy ? t.task.saving : t.task.submit}
            </Button>
            {!selected && (
              <p id="answer-help" className="text-center text-sm text-stone-600">
                {t.task.chooseFirst}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
