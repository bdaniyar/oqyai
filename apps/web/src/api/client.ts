import { createHttpClient } from "./http-client";
import type { ApiClient } from "./types";

export type ApiMode = "mock" | "real";

/**
 * Resolves the transport. Development defaults to mock; a production build
 * defaults to the real same-origin API and never silently falls back to mock.
 * Mock stays selectable with VITE_API_MODE=mock (dev, E2E, demos).
 */
export function resolveApiMode(mode: string | undefined, production: boolean): ApiMode {
  if (mode === "real" || mode === "mock") return mode;
  if (mode === undefined || mode === "") return production ? "real" : "mock";
  throw new Error(`Неизвестный режим API: ${mode}`);
}

export async function loadClient(mode: ApiMode): Promise<ApiClient> {
  if (mode === "real") return createHttpClient();
  // Statically false in production builds without VITE_API_MODE=mock, so the
  // mock chunk and its fixture are not even emitted there.
  if (import.meta.env.PROD && import.meta.env.VITE_API_MODE !== "mock") {
    throw new Error("Mock-транспорт не включён в эту сборку.");
  }
  const { createMockClient, createPersistentMockServer } = await import("./mock-client");
  const client = createMockClient({
    server: createPersistentMockServer(),
    latencyMs: 250,
    isOnline: () => navigator.onLine,
  });
  (globalThis as { __oqyaiMock?: unknown }).__oqyaiMock = client.control;
  return client;
}
