import { navigate } from "../../app/router";
import { useT } from "../../i18n/context";
import type { Snapshot } from "../../storage/repository";
import { Button, Card, LevelMeter, ProgressBar, RouteStepper, Screen } from "../components";
import { StudyCoach } from "../StudyCoach";
import { Icons, SkillIcon, skillStyle } from "../icons";
import { MIN_OBSERVATIONS, journeyOf, type SkillProgress } from "../journey";

function SkillCard({ progress, isFocus }: { progress: SkillProgress; isFocus: boolean }) {
  const t = useT();
  const style = skillStyle[progress.skill];
  const percent = progress.score === null ? null : Math.round(progress.score * 100);
  return (
    <Card as="li" className={isFocus ? "ring-3 ring-sun-400" : ""}>
      <div className="flex items-center gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${style.tint} ${style.ink}`}>
          <SkillIcon skill={progress.skill} size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-extrabold text-ink">{t.skills[progress.skill]}</h2>
          <p className="flex items-center gap-2 text-sm text-stone-600">
            <LevelMeter level={progress.level} skill={progress.skill} /> {t.progress.level(progress.level)}
          </p>
        </div>
        <span className="text-2xl font-extrabold text-ink tabular-nums">{percent === null ? "—" : `${percent}%`}</span>
      </div>

      <dl className="mt-4 flex flex-col gap-3 text-sm">
        <div>
          <dt className="flex justify-between gap-2 font-semibold text-stone-700">
            <span>{t.progress.score}</span>
            <span className="tabular-nums">
              {progress.observations === 0 ? t.progress.noAnswers : t.progress.scoreValue(progress.points, progress.maxPoints)}
            </span>
          </dt>
          <dd className="mt-1">
            <ProgressBar value={progress.points} max={Math.max(progress.maxPoints, 1)} label={`${t.skills[progress.skill]}: ${t.progress.score}`} tone={style.bar} />
          </dd>
        </div>
        <div>
          <dt className="flex justify-between gap-2 font-semibold text-stone-700">
            <span>{t.progress.completion}</span>
            <span className="tabular-nums">{t.route.count(progress.practiceSolved, progress.practiceTotal)}</span>
          </dt>
          <dd className="mt-1">
            <ProgressBar
              value={progress.practiceSolved}
              max={progress.practiceTotal}
              label={`${t.skills[progress.skill]}: ${t.progress.completion}`}
              tone="bg-stone-500"
            />
          </dd>
        </div>
      </dl>
      <p className="mt-3 text-sm text-stone-600">
        {progress.observations === 0 ? t.progress.noAnswers : t.progress.answers(progress.observations)}
        {progress.observations > 0 && progress.observations < MIN_OBSERVATIONS && <> · {t.progress.fewData}</>}
      </p>
    </Card>
  );
}

export function SkillOverview({ snapshot }: { snapshot: Snapshot }) {
  const t = useT();
  const journey = journeyOf(snapshot.pack, snapshot.learner.engine);
  return (
    <div className="flex flex-col gap-4">
      {journey.solved === 0 && (
        <Card className="bg-oq-50/70">
          <p className="flex items-center gap-2 text-stone-800">
            <Icons.sparkle size={18} className="text-oq-700" /> {t.progress.empty}
          </p>
        </Card>
      )}
      {journey.focus ? (
        <p className="flex items-center gap-2 font-extrabold text-ink">
          <Icons.flag size={18} className="text-sun-600" /> {t.progress.nextFocus(t.skills[journey.focus])}
        </p>
      ) : (
        journey.stage === "done" && <p className="font-extrabold text-ink">{t.progress.allDone}</p>
      )}
      <ul className="grid gap-3 md:grid-cols-3">
        {journey.skills.map((progress) => (
          <SkillCard key={progress.skill} progress={progress} isFocus={progress.skill === journey.focus} />
        ))}
      </ul>
    </div>
  );
}

export function ProgressScreen({ snapshot }: { snapshot: Snapshot }) {
  const t = useT();
  const journey = journeyOf(snapshot.pack, snapshot.learner.engine);
  return (
    <Screen title={t.progress.title}>
      <RouteStepper journey={journey} />
      <SkillOverview snapshot={snapshot} />
      <StudyCoach journey={journey} />
      <div className="flex flex-col gap-1 text-sm leading-relaxed text-stone-600">
        <p>{t.progress.note}</p>
        <p>{t.progress.disclaimer}</p>
      </div>
      <Button variant="secondary" className="sm:self-start" onClick={() => navigate("/learn")}>
        {t.progress.back}
      </Button>
    </Screen>
  );
}
