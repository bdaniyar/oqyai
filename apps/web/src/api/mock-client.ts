import demoPack from "../../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import kkPack from "../../../../content/packs/reading-kk-demo.v1.json";

import { ApiResponseError, NetworkError, parseRetryAfter } from "./errors";
import { MockServer, type MockFault, type MockRequest, type MockServerState } from "./mock-server";
import type { ApiClient, Guest, Pack, SyncReceipt } from "./types";
import { isApiError } from "./validate";

export const MOCK_STATE_KEY = "oqyai.mock-server.v1";

export interface MockClientOptions {
  server?: MockServer;
  /** Simulated round-trip in ms. */
  latencyMs?: number;
  /** Returns false when the emulated network is down. */
  isOnline?: () => boolean;
}

/** Control surface for Playwright and manual demos (mock mode only). */
export interface MockControl {
  enqueueFault(...faults: MockFault[]): void;
  expireGuests(): void;
  reset(): void;
  state(): MockServerState;
}

function loadPersistedState(): MockServerState | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(MOCK_STATE_KEY);
    return raw ? (JSON.parse(raw) as MockServerState) : undefined;
  } catch {
    return undefined;
  }
}

function persistState(state: MockServerState) {
  try {
    globalThis.localStorage?.setItem(MOCK_STATE_KEY, JSON.stringify(state));
  } catch {
    // Mock persistence is best-effort.
  }
}

/** Server backed by localStorage so its commits survive page reloads (browser mock). */
export function createPersistentMockServer(): MockServer {
  return new MockServer({ packs: [demoPack as Pack, kkPack as Pack], state: loadPersistedState(), onChange: persistState, load: loadPersistedState });
}

export function createMockClient(options: MockClientOptions = {}): ApiClient & { control: MockControl } {
  const server = options.server ?? new MockServer({ packs: [demoPack as Pack, kkPack as Pack] });
  const latencyMs = options.latencyMs ?? 0;
  const isOnline = options.isOnline ?? (() => true);

  async function call(request: MockRequest, expected: number): Promise<unknown> {
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    if (!isOnline()) throw new NetworkError("offline");
    // Round-trip through JSON like a real HTTP exchange.
    const response = server.handle({ ...request, body: request.body });
    if (response.unreachable || response.lost) throw new NetworkError(response.lost ? "reply_lost" : "unreachable");
    const body: unknown = JSON.parse(JSON.stringify(response.body));
    if (response.status === expected) return body;
    if (!isApiError(body)) throw new Error(`Mock returned an invalid error body for ${request.path}`);
    throw new ApiResponseError(response.status, body, parseRetryAfter(response.headers["Retry-After"] ?? null));
  }

  return {
    mode: "mock",
    async getDemoPack(language) {
      return (await call({ method: "GET", path: `/api/v1/demo/pack?language=${language}` }, 200)) as Pack;
    },
    async createGuest(request) {
      return (await call({ method: "POST", path: "/api/v1/guest", body: JSON.stringify(request) }, 201)) as Guest;
    },
    async sync(accessToken, request) {
      return (await call(
        {
          method: "POST",
          path: "/api/v1/sync",
          headers: { authorization: `Bearer ${accessToken}` },
          body: JSON.stringify(request),
        },
        200,
      )) as SyncReceipt;
    },
    control: {
      enqueueFault: (...faults) => server.enqueueFault(...faults),
      expireGuests: () => server.expireGuests(),
      reset: () => server.reset(),
      state: () => server.snapshot(),
    },
  };
}
