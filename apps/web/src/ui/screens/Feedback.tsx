import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useRef } from "react";

import { useServices } from "../../app/services";
import { isDiagnosticComplete, nextTaskId, taskById, weakestSkill } from "../../engine/engine";
import { useT } from "../../i18n/context";
import type { FeedbackRecord } from "../../storage/db";
import { dismissFeedback, type Snapshot } from "../../storage/repository";
import { Button, Card, LevelMeter, PassageView, SkillBadge } from "../components";
import { Icons } from "../icons";

export function FeedbackScreen({ snapshot, feedback }: { snapshot: Snapshot; feedback: FeedbackRecord }) {
  const t = useT();
  const { db } = useServices();
  const { pack, learner } = snapshot;
  const task = taskById(pack, feedback.task_id)!;
  const passage = pack.passages.find((item) => item.id === task.passage_id)!;
  const attempt = useLiveQuery(() => db.attempts.get(feedback.attempt_id), [db, feedback.attempt_id]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [feedback.attempt_id]);

  const next = nextTaskId(pack, learner.engine);
  const diagnosticJustFinished = task.phase === "diagnostic" && isDiagnosticComplete(pack, learner.engine) && !learner.summary_seen;
  const nextSkill = next ? taskById(pack, next)?.skill : null;
  const reason = !next
    ? null
    : !isDiagnosticComplete(pack, learner.engine)
      ? t.feedback.nextDiagnostic
      : nextSkill && weakestSkill(pack, learner.engine) === nextSkill && !diagnosticJustFinished
        ? t.feedback.nextReason(t.skills[nextSkill])
        : null;
  const nextLabel = diagnosticJustFinished ? t.feedback.toSummary : next ? t.feedback.next : t.feedback.toFinal;

  const levelText =
    feedback.levelChange === "up"
      ? t.feedback.levelUp(t.skills[task.skill], feedback.level)
      : feedback.levelChange === "down"
        ? t.feedback.levelDown(t.skills[task.skill], feedback.level)
        : t.feedback.levelSame(feedback.level);

  return (
    <section className="flex flex-col gap-4">
      <div
        className={`pop-in flex items-start gap-4 rounded-3xl p-4 sm:p-5 ${feedback.correct ? "bg-oq-600 text-white" : "bg-sun-100 text-ink ring-2 ring-sun-300"}`}
        data-testid="feedback-result"
        data-correct={feedback.correct}
      >
        <span
          aria-hidden="true"
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${feedback.correct ? "bg-white/20" : "bg-sun-300"}`}
        >
          {feedback.correct ? <Icons.check size={28} strokeWidth={3} /> : <Icons.bulb size={26} />}
        </span>
        <div className="min-w-0 flex-1">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-extrabold tracking-tight outline-none sm:text-3xl">
            {feedback.correct ? t.feedback.correct : t.feedback.incorrect}
          </h1>
          <p className={`mt-0.5 ${feedback.correct ? "text-white" : "text-stone-700"}`}>
            {feedback.correct ? t.feedback.correctLead : t.feedback.incorrectLead}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <span className={`rounded-full px-3 py-1 font-extrabold ${feedback.correct ? "bg-white text-oq-800" : "bg-white text-ink"}`}>
              {t.feedback.points(feedback.points)}
            </span>
            <span className={feedback.correct ? "text-white" : "text-stone-700"}>{t.feedback.savedLocally}</span>
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-6">
        <div className="flex flex-col gap-2 lg:sticky lg:top-20">
          <p className="flex items-center gap-1.5 text-sm font-extrabold text-ink">
            <Icons.sparkle size={16} className="text-sun-600" /> {t.feedback.evidence}
          </p>
          <PassageView passage={passage} highlight={task.evidence.quote} />
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <p className="text-sm font-semibold text-stone-600">{task.question}</p>
            <ul className="mt-3 flex flex-col gap-2">
              {task.options.map((option) => {
                const isCorrect = option.id === task.correct_option_id;
                const isChosen = option.id === attempt?.selected_option_id;
                if (!isCorrect && !isChosen) return null;
                return (
                  <li
                    key={option.id}
                    className={`flex items-start gap-2 rounded-2xl border-2 px-3 py-2 ${
                      isCorrect ? "border-oq-500 bg-oq-50" : "border-stone-300 bg-stone-50"
                    }`}
                  >
                    <span className={`mt-0.5 ${isCorrect ? "text-oq-700" : "text-stone-500"}`}>
                      {isCorrect ? <Icons.check size={18} strokeWidth={3} /> : <Icons.cross size={18} strokeWidth={3} />}
                    </span>
                    <span>
                      <span className="block text-xs font-bold tracking-wide text-stone-600 uppercase">
                        {isCorrect ? t.feedback.rightAnswer : t.feedback.yourAnswer}
                      </span>
                      <span className={`font-semibold ${isCorrect ? "text-ink" : "text-stone-600 line-through decoration-stone-400"}`}>
                        {option.text}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <h2 className="mt-4 font-extrabold text-ink">{t.feedback.explanation}</h2>
            <p className="mt-1 leading-relaxed text-stone-800">{task.explanation}</p>
          </Card>

          <Card className="bg-sky-50/60">
            <h2 className="flex items-center gap-2 font-extrabold text-ink">
              <Icons.compass size={18} className="text-sky-700" /> {t.feedback.strategy}
            </h2>
            <div className="mt-2">
              <SkillBadge skill={task.skill} size="sm" />
            </div>
            <p className="mt-2 leading-relaxed text-stone-800">{t.skillStrategy[task.skill]}</p>
          </Card>

          <Card>
            <h2 className="flex items-center gap-2 font-extrabold text-ink">
              <Icons.route size={18} className="text-oq-700" /> {t.feedback.whatNext}
            </h2>
            <p className="mt-2 flex items-center gap-2 font-semibold text-ink" data-testid={feedback.levelChange !== "none" ? "level-change" : undefined}>
              {feedback.levelChange === "up" && <Icons.arrowUp size={18} className="text-oq-700" />}
              {feedback.levelChange === "down" && <Icons.arrowDown size={18} className="text-sky-700" />}
              <LevelMeter level={feedback.level} skill={task.skill} />
              <span>{levelText}</span>
            </p>
            {reason && <p className="mt-2 text-stone-700">{reason}</p>}
          </Card>

          <Button className="w-full" onClick={() => void dismissFeedback(db, feedback.attempt_id)}>
            {nextLabel} <Icons.arrowRight size={18} />
          </Button>
        </div>
      </div>
    </section>
  );
}
