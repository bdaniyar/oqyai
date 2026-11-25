import { createRoot } from "react-dom/client";

import { createClient } from "./api/client";
import type { Pack } from "./api/types";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Элемент root отсутствует.");

const root = createRoot(container);

function Screen({ pack, error }: { pack?: Pack; error?: string }) {
  return (
    <main className="min-h-screen bg-stone-50 px-5 py-16 text-stone-900">
      <div className="mx-auto max-w-xl">
        <h1 className="text-3xl font-semibold tracking-tight">OqyAI</h1>
        <div className="mt-6 rounded-lg border border-stone-200 bg-white p-6" role="status">
          {error ? (
            <p>{error}</p>
          ) : pack ? (
            <>
              <h2 className="text-lg font-medium">Тестовый пакет чтения</h2>
              <p className="mt-2 text-stone-700">
                {pack.grade_band.replace("-", "–")} классы · {pack.tasks.length} заданий
              </p>
            </>
          ) : (
            <p>Загрузка пакета…</p>
          )}
        </div>
      </div>
    </main>
  );
}

async function load() {
  root.render(<Screen />);
  try {
    const client = createClient(import.meta.env.VITE_API_MODE);
    const pack = await client.getDemoPack("ru");
    root.render(<Screen pack={pack} />);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Пакет недоступен.";
    root.render(<Screen error={message} />);
  }
}

void load();
