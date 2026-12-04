import { useId, useState } from "react";

import { getCoachDemo, type DemoProfile } from "../api/coach";
import type { CoachDemoResponse } from "../api/types";
import { useOnline } from "../app/services";
import { coachMessages } from "../i18n/coach";
import { useLanguage, useT } from "../i18n/context";
import { Button, Card } from "./components";
import { Icons } from "./icons";
import { MIN_OBSERVATIONS, type Journey } from "./journey";

type DemoState = { status: "initial" | "loading" | "unavailable" } | { status: "success"; result: CoachDemoResponse };

export function StudyCoach({ journey }: { journey: Journey }) {
  const t = useT();
  const copy = coachMessages(useLanguage());
  const online = useOnline();
  const selectId = useId();
  const [profile, setProfile] = useState<DemoProfile>("inference_practice");
  const [demo, setDemo] = useState<DemoState>({ status: "initial" });

  // The Russian coach copy is offered independently of the KK content review.
  if (!copy) return null;

  const ranked = [...journey.skills].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const focus = journey.focus ?? (journey.stage === "done" ? ranked.at(-1)?.skill : null);
  const observations = journey.skills.find((progress) => progress.skill === focus)?.observations ?? 0;
  const strongest = ranked.every((skill) => skill.observations >= MIN_OBSERVATIONS) &&
    ranked[0]?.score !== ranked[1]?.score ? ranked[0]?.skill : null;

  async function requestDemo() {
    setDemo({ status: "loading" });
    try {
      setDemo({ status: "success", result: await getCoachDemo(profile) });
    } catch {
      setDemo({ status: "unavailable" });
    }
  }

  const loading = demo.status === "loading";
  return (
    <Card as="section" className="flex flex-col gap-4 bg-oq-50/70">
      <h2 className="flex items-center gap-2 text-xl font-extrabold text-oq-900">
        <Icons.sparkle size={22} /> {copy.title}
      </h2>
      <div className="flex flex-col gap-1.5" data-testid="coach-local">
        <p className="text-sm font-bold text-oq-800">{copy.localSource}</p>
        {strongest && <p className="text-sm text-stone-700">{copy.strongest} · {t.skills[strongest]}</p>}
        {focus && <p className="font-extrabold text-ink">{copy.focus} · {t.skills[focus]}</p>}
        <p className="text-sm text-stone-700">
          {journey.stage === "done"
            ? copy.complete
            : focus ? (observations < MIN_OBSERVATIONS ? copy.insufficient : copy.localReason) : copy.beforePractice}
        </p>
        {journey.stage === "done" && observations < MIN_OBSERVATIONS && (
          <p className="text-sm text-stone-700">{copy.insufficient}</p>
        )}
        {focus && <p className="text-sm leading-relaxed text-stone-800">{t.skillStrategy[focus]}</p>}
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-oq-200 bg-white p-3 sm:p-4">
        <div>
          <h3 className="font-extrabold text-ink">{copy.demoTitle}</h3>
          <p className="mt-1 text-sm text-stone-600">{copy.privacy}</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-1">
            <label className="text-sm font-semibold text-stone-700" htmlFor={selectId}>
              {copy.profileLabel}
            </label>
            <select
              id={selectId}
              className="min-h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-sm text-ink"
              value={profile}
              disabled={loading}
              onChange={(event) => {
                const next = event.currentTarget.value;
                if (next === "inference_practice" || next === "information_practice") {
                  setProfile(next);
                  setDemo({ status: "initial" });
                }
              }}
            >
              <option value="inference_practice">{copy.profiles.inference_practice}</option>
              <option value="information_practice">{copy.profiles.information_practice}</option>
            </select>
          </div>
          <Button variant="secondary" disabled={!online || loading} onClick={() => void requestDemo()}>
            {copy.action}
          </Button>
        </div>
        <div className="text-sm" aria-live="polite" data-testid="coach-demo">
          {!online ? <p>{copy.offline}</p> : loading ? <p>{copy.loading}</p> : demo.status === "unavailable" ? (
            <p className="text-amber-900">{copy.unavailable}</p>
          ) : demo.status === "success" ? (
            <div className="flex flex-col gap-1.5">
              <p className="font-bold text-oq-800">{copy.aiSource}</p>
              <p className="font-extrabold text-ink">{copy.focus} · {t.skills[demo.result.focus_skill]}</p>
              <p>{demo.result.summary}</p>
              <p className="text-stone-600">{demo.result.reason}</p>
              <ul className="list-disc pl-5">
                {demo.result.strategies.map((strategy) => <li key={strategy}>{strategy}</li>)}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
