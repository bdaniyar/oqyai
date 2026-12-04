import { compareScore, SKILL_ORDER } from "../../engine/engine";
import { useT } from "../../i18n/context";
import type { Snapshot } from "../../storage/repository";
import { Card, Notice, RouteStepper, Screen } from "../components";
import { Icons } from "../icons";
import { journeyOf } from "../journey";
import { SkillOverview } from "./Progress";

export function FinalScreen({ snapshot }: { snapshot: Snapshot }) {
  const t = useT();
  const skills = snapshot.learner.engine.skills;
  const ordered = [...SKILL_ORDER].sort((a, b) => compareScore(skills[a], skills[b]));
  const weakest = ordered[0]!;
  const strongest = ordered[ordered.length - 1]!;
  const distinct = compareScore(skills[weakest], skills[strongest]) !== 0;
  return (
    <Screen title={t.final.title} lead={<span data-testid="final-screen">{t.final.lead}</span>}>
      <RouteStepper journey={journeyOf(snapshot.pack, snapshot.learner.engine)} />
      {distinct && (
      <div className="grid gap-3 sm:grid-cols-2">
        <Card className="bg-oq-50">
          <p className="flex items-center gap-2 font-extrabold text-oq-900">
            <Icons.sparkle size={18} /> {t.final.strongest(t.skills[strongest])}
          </p>
        </Card>
        <Card className="bg-sun-100/70">
          <p className="flex items-center gap-2 font-extrabold text-ink">
            <Icons.flag size={18} className="text-sun-600" /> {t.final.practiceMore(t.skills[weakest])}
          </p>
        </Card>
      </div>
      )}
      <SkillOverview snapshot={snapshot} />
      <Notice tone="info">
        {t.final.disclaimer} {t.final.restartNote}
      </Notice>
    </Screen>
  );
}
