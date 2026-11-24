import { createMockClient } from "./mock-client";
import type { ApiClient } from "./types";

function notImplemented(): Promise<never> {
  return Promise.reject(new Error("Серверный транспорт будет подключён на этапе Core."));
}

export function createClient(mode: string | undefined): ApiClient {
  if (mode === "real") {
    return {
      getDemoPack: notImplemented,
      createGuest: notImplemented,
      sync: notImplemented,
    };
  }

  if (mode === "mock" || mode === undefined || mode === "") {
    return createMockClient();
  }

  throw new Error(`Неизвестный режим API: ${mode}`);
}
