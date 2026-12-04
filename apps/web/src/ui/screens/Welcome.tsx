import { useState } from "react";

import type { Language } from "../../api/types";
import { setShellStatus, useOnline, useServices } from "../../app/services";
import { SetupError, runSetup, type SetupStep } from "../../app/setup";
import { kkPilot, messages } from "../../i18n";
import { useT } from "../../i18n/context";
import { Button, Card, Notice, RouteStepper, Screen } from "../components";
import { Icons, LogoMark } from "../icons";

const steps: SetupStep[] = ["shell", "pack", "guest", "save"];

export interface LanguageChoice {
  languages: Language[];
  language: Language;
  onChange: (language: Language) => void;
  names: Record<Language, string>;
  draft?: Partial<Record<Language, boolean>>;
}

export function Welcome({ choice }: { choice: LanguageChoice }) {
  const t = useT();
  const { db, client } = useServices();
  const online = useOnline();
  const [step, setStep] = useState<SetupStep | null>(null);
  const [error, setError] = useState<SetupError | null>(null);
  const [running, setRunning] = useState(false);

  async function start() {
    setRunning(true);
    setError(null);
    try {
      await runSetup(db, client, choice.language, { onStep: setStep, onShell: setShellStatus });
      // The live snapshot switches the app to the ready screen.
    } catch (reason) {
      setError(reason instanceof SetupError ? reason : new SetupError(step ?? "pack", "server"));
      setRunning(false);
    }
  }

  if (running || error) {
    const activeIndex = step ? steps.indexOf(step) : 0;
    const errorText = !error
      ? null
      : error.failure === "offline"
        ? t.setup.offline
        : error.failure === "storage"
          ? t.setup.storage
          : error.failure === "pack_invalid"
            ? t.setup.packInvalid
            : error.failure === "shell"
              ? t.setup.shellFailed
              : t.setup.failed;
    return (
      <Screen title={t.setup.title}>
        <Card>
          <ol className="flex flex-col gap-4" aria-label={t.setup.title}>
            {steps.map((item, index) => {
              const done = index < activeIndex;
              const active = index === activeIndex;
              const failed = active && Boolean(error);
              return (
                <li key={item} className="flex items-center gap-3" aria-current={active ? "step" : undefined}>
                  <span
                    aria-hidden="true"
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold ${
                      failed
                        ? "bg-rose-100 text-rose-700"
                        : done
                          ? "bg-oq-600 text-white"
                          : active
                            ? "animate-pulse bg-sun-300 text-ink"
                            : "bg-stone-100 text-stone-400"
                    }`}
                  >
                    {failed ? "!" : done ? <Icons.check size={16} strokeWidth={3} /> : index + 1}
                  </span>
                  <span className={done || active ? "font-semibold text-ink" : "text-stone-500"}>{t.setup.steps[item]}</span>
                </li>
              );
            })}
          </ol>
        </Card>
        {errorText && (
          <>
            <Notice tone="error" icon={<Icons.alert size={18} />}>
              <span role="alert">{errorText}</span>
            </Notice>
            <Button onClick={() => void start()}>{t.setup.retry}</Button>
          </>
        )}
      </Screen>
    );
  }

  const featureIcons = [Icons.book, Icons.compass, Icons.offline];

  return (
    <div className="flex flex-col gap-8">
      <section className="grid items-center gap-6 lg:grid-cols-[1.15fr_1fr] lg:gap-10">
        <Screen
          title={t.welcome.title}
          eyebrow={
            <span className="inline-flex items-center gap-2">
              <LogoMark size={22} /> {t.tagline}
            </span>
          }
          lead={t.welcome.lead}
        >
          {choice.languages.length > 1 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-bold text-stone-700">{t.language.label}</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t.language.label}>
                {choice.languages.map((item) => {
                  const selected = item === choice.language;
                  return (
                    <button
                      key={item}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      lang={item}
                      onClick={() => choice.onChange(item)}
                      className={`min-h-12 rounded-2xl border-2 px-5 font-bold transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-oq-500 ${
                        selected ? "border-oq-600 bg-oq-600 text-white" : "border-stone-300 bg-white text-ink hover:border-oq-500"
                      }`}
                    >
                      {choice.names[item]}
                      {(choice.draft?.[item] || (kkPilot && item === "kk")) && (
                        <span className="ml-2 rounded-full bg-sun-300 px-2 py-0.5 text-xs font-bold text-ink">
                          {choice.draft?.[item] ? messages(item).language.draftBadge : messages(item).language.pilotBadge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <p className="text-sm text-stone-600">{t.language.fixedNote}</p>
            </fieldset>
          )}
          {!online && (
            <Notice tone="warning" icon={<Icons.wifiOff size={18} />}>
              {t.welcome.firstVisit}
            </Notice>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <Button onClick={() => void start()} className="w-full sm:w-auto sm:px-10">
              {t.welcome.start} <Icons.arrowRight size={18} />
            </Button>
            <p className="text-sm text-stone-600">{t.welcome.noAccount}</p>
          </div>
        </Screen>
        <Card className="bg-gradient-to-br from-oq-50 to-white">
          <p className="mb-3 flex items-center gap-2 text-sm font-extrabold text-oq-800">
            <Icons.route size={18} /> {t.route.title}
          </p>
          <RouteStepper />
        </Card>
      </section>

      <ul className="grid gap-3 sm:grid-cols-3">
        {t.welcome.features.map((feature, index) => {
          const Icon = featureIcons[index] ?? Icons.sparkle;
          return (
            <li key={feature.title}>
              <Card className="h-full">
                <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-sun-100 text-sun-600">
                  <Icon size={22} />
                </span>
                <h2 className="font-extrabold text-ink">{feature.title}</h2>
                <p className="mt-1 text-[15px] leading-relaxed text-stone-700">{feature.text}</p>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
