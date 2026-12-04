import { useServices, useShellStatus } from "../../app/services";
import { useT } from "../../i18n/context";
import { updateLearnerFlags, type Snapshot } from "../../storage/repository";
import { Button, Card, Notice, RouteStepper, Screen } from "../components";
import { Icons, SkillIcon, skillStyle } from "../icons";
import { journeyOf } from "../journey";

export function OfflineStatus() {
  const t = useT();
  const shell = useShellStatus();
  if (shell?.state === "ready") {
    return (
      <Notice tone="success" icon={<Icons.offline size={20} />}>
        <p className="font-bold" data-testid="offline-ready">
          {t.ready.offlineReady}
        </p>
        <p className="mt-0.5">{t.ready.offlineReadyHint}</p>
      </Notice>
    );
  }
  if (shell?.state === "unsupported") {
    return (
      <Notice tone="warning" icon={<Icons.wifiOff size={18} />}>
        {shell.reason === "dev" ? t.ready.offlineDev : shell.reason === "insecure" ? t.setup.insecure : t.ready.offlineUnavailable}
      </Notice>
    );
  }
  if (shell?.state === "failed") {
    return (
      <Notice tone="warning" icon={<Icons.wifiOff size={18} />}>
        {t.ready.offlineUnavailable}
      </Notice>
    );
  }
  return null;
}

export function Ready({ snapshot }: { snapshot: Snapshot }) {
  const t = useT();
  const { db } = useServices();
  const { pack, learner } = snapshot;
  return (
    <Screen title={t.ready.title} lead={t.ready.lead}>
      <OfflineStatus />
      <RouteStepper journey={journeyOf(pack, learner.engine)} />
      <Card>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-extrabold text-ink">{t.ready.skillsTitle}</h2>
          <span className="text-sm text-stone-600">{t.ready.pack(pack.tasks.length, pack.passages.length)}</span>
        </div>
        <ul className="grid gap-2 sm:grid-cols-3">
          {pack.skills.map((skill) => (
            <li key={skill} className={`flex items-start gap-3 rounded-2xl p-3 ${skillStyle[skill].tint}`}>
              <span className={`mt-0.5 ${skillStyle[skill].ink}`}>
                <SkillIcon skill={skill} size={22} />
              </span>
              <span>
                <span className={`block font-extrabold ${skillStyle[skill].ink}`}>{t.skills[skill]}</span>
                <span className="text-sm text-stone-700">{t.skillHints[skill]}</span>
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Button className="w-full sm:w-auto sm:self-start sm:px-10" onClick={() => void updateLearnerFlags(db, { started: true })}>
        {t.ready.start} <Icons.arrowRight size={18} />
      </Button>
    </Screen>
  );
}
