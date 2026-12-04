import { useLiveQuery } from "dexie-react-hooks";

import { useServices } from "../../app/services";
import { SKILL_ORDER, weakestSkill } from "../../engine/engine";
import { useT } from "../../i18n/context";
import { updateLearnerFlags, type Snapshot } from "../../storage/repository";
import { Button, Card, LevelMeter, RouteStepper, Screen } from "../components";
import { Icons, SkillIcon, skillStyle } from "../icons";
import { journeyOf } from "../journey";

export function DiagnosticSummary({ snapshot }: { snapshot: Snapshot }) {
  const t = useT();
  const { db } = useServices();
  const { pack, learner } = snapshot;
  const attempts = useLiveQuery(() => db.attempts.orderBy("sequence").toArray(), [db]) ?? [];
  const focus = weakestSkill(pack, learner.engine);

  return (
    <Screen title={t.summary.title} lead={t.summary.lead}>
      <RouteStepper journey={journeyOf(pack, learner.engine)} />
      <ul className="grid gap-3 sm:grid-cols-3">
        {SKILL_ORDER.map((skill, index) => {
          const taskId = pack.diagnostic_task_ids[index];
          const attempt = attempts.find((item) => item.task_id === taskId);
          const correct = attempt?.correct ?? false;
          const isFocus = skill === focus;
          return (
            <Card as="li" key={skill} className={isFocus ? "ring-3 ring-sun-400" : ""}>
              <div className="flex items-start justify-between gap-2">
                <span className={`flex h-10 w-10 items-center justify-center rounded-2xl ${skillStyle[skill].tint} ${skillStyle[skill].ink}`}>
                  <SkillIcon skill={skill} size={22} />
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-sm font-bold ${
                    correct ? "bg-oq-100 text-oq-800" : "bg-sun-100 text-sun-600"
                  }`}
                >
                  {correct ? <Icons.check size={14} strokeWidth={3} /> : <Icons.bulb size={14} />}
                  {correct ? t.summary.correct : t.summary.incorrect}
                </span>
              </div>
              <h2 className="mt-2 font-extrabold text-ink">{t.skills[skill]}</h2>
              <p className="text-sm text-stone-600">{t.skillHints[skill]}</p>
              <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-stone-700">
                <LevelMeter level={learner.engine.skills[skill].level} skill={skill} />
                {t.summary.startLevel(learner.engine.skills[skill].level)}
              </p>
            </Card>
          );
        })}
      </ul>
      {focus && (
        <Card className="bg-sun-100/60">
          <p className="flex items-center gap-2 text-lg font-extrabold text-ink" data-testid="focus-skill">
            <Icons.flag size={20} className="text-sun-600" /> {t.summary.focus(t.skills[focus])}
          </p>
          <p className="mt-1 text-stone-700">{t.summary.focusWhy}</p>
        </Card>
      )}
      <Button className="w-full sm:w-auto sm:self-start sm:px-10" onClick={() => void updateLearnerFlags(db, { summary_seen: true })}>
        {t.summary.start} <Icons.arrowRight size={18} />
      </Button>
    </Screen>
  );
}
