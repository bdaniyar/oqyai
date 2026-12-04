import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";

import type { Language } from "../api/types";
import { navigate, useRoute } from "../app/router";
import { useServices } from "../app/services";
import { isDiagnosticComplete, nextTaskId } from "../engine/engine";
import { availableLanguages, draftLanguages, kkPilot, languageNames } from "../i18n";
import { I18nProvider, useT } from "../i18n/context";
import { applyUpdate, onUpdateAvailable } from "../pwa/register";
import { readSnapshot, type Snapshot } from "../storage/repository";
import { Button, Notice } from "./components";
import { Icons, LogoMark } from "./icons";
import { SyncBar } from "./SyncBar";
import { FeedbackScreen } from "./screens/Feedback";
import { FinalScreen } from "./screens/Final";
import { ProgressScreen } from "./screens/Progress";
import { Ready } from "./screens/Ready";
import { DiagnosticSummary } from "./screens/Summary";
import { TaskScreen } from "./screens/Task";
import { Welcome, type LanguageChoice } from "./screens/Welcome";

function UpdateBanner() {
  const t = useT();
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  useEffect(() => onUpdateAvailable(setWaiting), []);
  if (!waiting) return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl bg-ink px-4 py-2 text-sm text-white">
      <span>{t.update.available}</span>
      <Button variant="secondary" className="min-h-9 px-3 text-sm" onClick={() => applyUpdate(waiting)}>
        {t.update.apply}
      </Button>
    </div>
  );
}

function Shell({ snapshot, choice }: { snapshot: Snapshot | null | undefined; choice: LanguageChoice }) {
  const t = useT();
  const { db, client } = useServices();
  const route = useRoute();
  const [versionChanged, setVersionChanged] = useState(false);

  useEffect(() => {
    const onVersionChange = () => setVersionChanged(true);
    db.on("versionchange", onVersionChange);
    return () => db.on("versionchange").unsubscribe(onVersionChange);
  }, [db]);

  // Keep the URL in step with install state; both routes work offline via the SW shell.
  useEffect(() => {
    if (snapshot === undefined) return;
    if (snapshot && route === "/") navigate("/learn", true);
    if (!snapshot && route !== "/") navigate("/", true);
  }, [snapshot, route]);

  let content;
  if (snapshot === undefined) {
    content = (
      <p className="text-stone-600" role="status">
        {t.a11y.loading}
      </p>
    );
  } else if (!snapshot) {
    content = <Welcome choice={choice} />;
  } else if (route === "/progress") {
    content = <ProgressScreen snapshot={snapshot} />;
  } else if (!snapshot.learner.started) {
    content = <Ready snapshot={snapshot} />;
  } else if (snapshot.learner.feedback) {
    content = <FeedbackScreen key={snapshot.learner.feedback.attempt_id} snapshot={snapshot} feedback={snapshot.learner.feedback} />;
  } else if (isDiagnosticComplete(snapshot.pack, snapshot.learner.engine) && !snapshot.learner.summary_seen) {
    content = <DiagnosticSummary snapshot={snapshot} />;
  } else {
    const next = nextTaskId(snapshot.pack, snapshot.learner.engine);
    content = next ? <TaskScreen key={next} snapshot={snapshot} taskId={next} /> : <FinalScreen snapshot={snapshot} />;
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-stone-200/80 bg-paper/90 backdrop-blur supports-[backdrop-filter]:bg-paper/75">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <a
            href={snapshot ? "/learn" : "/"}
            aria-label={t.a11y.home}
            onClick={(event) => {
              event.preventDefault();
              navigate(snapshot ? "/learn" : "/");
            }}
            className="flex items-center gap-2 rounded-xl text-xl font-extrabold tracking-tight text-oq-900 focus-visible:outline-3 focus-visible:outline-oq-500"
          >
            <LogoMark size={34} />
            <span>
              Oqy<span className="text-oq-600">AI</span>
            </span>
          </a>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
            {client.mode === "mock" && (
              <span className="rounded-full bg-sun-100 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-sun-600" title="VITE_API_MODE=mock">
                {t.mockBadge}
              </span>
            )}
            {kkPilot && snapshot?.pack.language === "kk" && (
              <span data-testid="kk-pilot-badge" className="rounded-full bg-sun-100 px-2.5 py-1 text-xs font-bold text-ink">
                {t.language.pilotBadge}
              </span>
            )}
            {snapshot && snapshot.learner.started && route !== "/progress" && (
              <Button variant="ghost" className="min-h-10 px-3 text-sm" onClick={() => navigate("/progress")}>
                <Icons.chart size={18} /> <span className="max-[479px]:sr-only">{t.progress.open}</span>
              </Button>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 pt-5 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-8">
        <UpdateBanner />
        {versionChanged && (
          <Notice tone="warning">
            {t.storage.versionChange}{" "}
            <button className="font-bold underline" onClick={() => window.location.reload()}>
              {t.storage.reload}
            </button>
          </Notice>
        )}
        {snapshot && <SyncBar />}
        {content}
      </main>
    </div>
  );
}

export function App() {
  const { db } = useServices();
  const snapshot = useLiveQuery(() => readSnapshot(db), [db]);
  const languages = availableLanguages();
  const [chosen, setChosenState] = useState<Language>(() => {
    const stored = readStoredLanguage();
    return stored && languages.includes(stored) ? stored : (languages[0] ?? "ru");
  });
  const setChosen = (next: Language) => {
    setChosenState(next);
    storeLanguage(next);
  };
  // Installed learners always see the language their pack is bound to.
  const language: Language = snapshot ? snapshot.install.language : chosen;
  const choice: LanguageChoice = {
    languages,
    language: chosen,
    onChange: setChosen,
    names: languageNames,
    draft: draftLanguages(),
  };

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  return (
    <I18nProvider language={language}>
      <Shell snapshot={snapshot} choice={choice} />
    </I18nProvider>
  );
}

const LANGUAGE_KEY = "oqyai.language";

/** Pre-install choice survives a reload; after setup the install record is the source of truth. */
function readStoredLanguage(): Language | null {
  try {
    const value = window.localStorage.getItem(LANGUAGE_KEY);
    return value === "ru" || value === "kk" ? value : null;
  } catch {
    return null;
  }
}

function storeLanguage(language: Language) {
  try {
    window.localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    /* convenience only */
  }
}
