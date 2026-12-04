import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { loadClient, resolveApiMode } from "./api/client";
import { ServicesProvider, setShellStatus } from "./app/services";
import { messages } from "./i18n";
import { ensureOfflineShell, registerServiceWorker } from "./pwa/register";
import { OqyDatabase } from "./storage/db";
import { readSnapshot } from "./storage/repository";
import { Outbox, webLockRunner } from "./sync/outbox";
import { App } from "./ui/App";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Элемент root отсутствует.");
const root = createRoot(container);

function Fatal({ text }: { text: string }) {
  return (
    <main className="mx-auto max-w-xl px-4 py-16 text-stone-900">
      <h1 className="text-2xl font-bold">OqyAI</h1>
      <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-950">
        {text}
      </p>
    </main>
  );
}

async function boot() {
  const t = messages();
  // Register early so the shell starts caching during the very first visit.
  void registerServiceWorker().catch(() => undefined);

  const mode = resolveApiMode(import.meta.env.VITE_API_MODE, import.meta.env.PROD);
  const db = new OqyDatabase();
  try {
    await db.open();
  } catch {
    root.render(<Fatal text={t.storage.fatal} />);
    return;
  }

  const client = await loadClient(mode);
  const outbox = new Outbox({
    db,
    client,
    isOnline: () => navigator.onLine,
    withLock: webLockRunner(),
  });

  window.addEventListener("online", () => void outbox.flush("online"));
  window.addEventListener("offline", () => void outbox.flush("retry"));

  root.render(
    <StrictMode>
      <ServicesProvider services={{ db, client, outbox }}>
        <App />
      </ServicesProvider>
    </StrictMode>,
  );

  // Returning visit: report offline readiness and send anything still pending.
  if (await readSnapshot(db)) {
    void ensureOfflineShell().then(setShellStatus);
  }
  void outbox.flush("start");
}

void boot();
