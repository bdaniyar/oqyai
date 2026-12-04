/**
 * In-process emulation of the v1 server contract (adaptive-engine.md,
 * "Серверная транзакция"). Accepts any valid attempts, replays them through
 * the same engine and only acknowledges after its own commit. State is
 * serialisable so the browser mock survives reloads.
 */
import { EngineRejection, applyAnswer, initialState, type EngineState } from "../engine/engine";
import type { ApiError, Attempt, Pack, SyncReceipt } from "./types";
import { isId, isObject, isSafePositiveInteger, isSyncRequest } from "./validate";

export const MAX_SYNC_BODY_BYTES = 64 * 1024;
export const GUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** One-shot failures applied to the next sync request(s). */
export type MockFault =
  | "network_before" // request never reaches the server
  | "lose_receipt" // server commits, reply is lost
  | "incomplete_ack" // server commits, reply misses the last acknowledgement
  | "reorder_ack" // server commits, acknowledgements reversed
  | "rate_limited" // 429 with Retry-After: 1
  | "unavailable" // 503 with Retry-After: 1
  | "unauthorized"; // 401

export interface MockGuestRecord {
  guest_id: string;
  token: string;
  pack_id: string;
  pack_version: number;
  expires_at: string;
  attempts: Attempt[];
  last_sequence: number;
}

export interface MockServerState {
  guests: MockGuestRecord[];
  faults: MockFault[];
  requests: { path: string; status: number; events?: number }[];
}

export interface MockRequest {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string | undefined>;
  body?: string;
}

export interface MockResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  /** True when the server committed but the reply must not reach the client. */
  lost?: boolean;
  /** True when the request must fail before reaching the server. */
  unreachable?: boolean;
}

export interface MockServerOptions {
  packs: Pack[];
  now?: () => number;
  randomUUID?: () => string;
  state?: MockServerState;
  onChange?: (state: MockServerState) => void;
  /** Re-reads shared state before each operation (several tabs share one mock). */
  load?: () => MockServerState | undefined;
}

export function emptyMockState(): MockServerState {
  return { guests: [], faults: [], requests: [] };
}

const noStore = { "Cache-Control": "no-store" };

function error(status: number, code: Exclude<ApiError["error"]["code"], "sync_conflict">, headers = {}): MockResponse {
  return { status, headers: { ...noStore, ...headers }, body: { error: { code } } };
}

function conflict(
  reason: "sequence_gap" | "attempt_id_reused" | "sequence_reused" | "pack_mismatch" | "unexpected_task",
  event_index: number,
  expected_sequence: number,
): MockResponse {
  return {
    status: 409,
    headers: noStore,
    body: { error: { code: "sync_conflict", details: { reason, event_index, expected_sequence } } },
  };
}

function sameAttempt(a: Attempt, b: Attempt): boolean {
  return (
    a.attempt_id === b.attempt_id &&
    a.sequence === b.sequence &&
    a.pack_id === b.pack_id &&
    a.pack_version === b.pack_version &&
    a.task_id === b.task_id &&
    a.selected_option_id === b.selected_option_id &&
    a.hint_used === b.hint_used
  );
}

export class MockServer {
  private state: MockServerState;
  private readonly packs: Pack[];
  private readonly now: () => number;
  private readonly randomUUID: () => string;
  private readonly onChange?: (state: MockServerState) => void;
  private readonly load?: () => MockServerState | undefined;

  constructor(options: MockServerOptions) {
    this.packs = options.packs;
    this.now = options.now ?? Date.now;
    this.randomUUID = options.randomUUID ?? (() => crypto.randomUUID());
    this.state = options.state ? structuredClone(options.state) : emptyMockState();
    this.onChange = options.onChange;
    this.load = options.load;
  }

  private refresh() {
    const shared = this.load?.();
    if (shared) this.state = shared;
  }

  snapshot(): MockServerState {
    this.refresh();
    return structuredClone(this.state);
  }

  private commit() {
    this.onChange?.(structuredClone(this.state));
  }

  enqueueFault(...faults: MockFault[]) {
    this.refresh();
    this.state.faults.push(...faults);
    this.commit();
  }

  /** Seeds a guest with a known token, e.g. the shared guest fixture. */
  seedGuest(guest: { guest_id: string; access_token: string; expires_at: string }, pack_id: string, pack_version: number) {
    this.state.guests.push({
      guest_id: guest.guest_id,
      token: guest.access_token,
      expires_at: guest.expires_at,
      pack_id,
      pack_version,
      attempts: [],
      last_sequence: 0,
    });
    this.commit();
  }

  /** Moves every guest token into the past. */
  expireGuests() {
    this.refresh();
    const past = new Date(this.now() - 1000).toISOString();
    for (const guest of this.state.guests) guest.expires_at = past;
    this.commit();
  }

  reset() {
    this.state = emptyMockState();
    this.commit();
  }

  private findPack(pack_id: string, pack_version: number) {
    return this.packs.find((pack) => pack.pack_id === pack_id && pack.pack_version === pack_version);
  }

  private record(path: string, response: MockResponse, events?: number) {
    this.state.requests.push({ path, status: response.lost || response.unreachable ? 0 : response.status, events });
    if (this.state.requests.length > 200) this.state.requests.splice(0, this.state.requests.length - 200);
  }

  handle(request: MockRequest): MockResponse {
    this.refresh();
    const url = new URL(request.path, "http://mock.local");
    let response: MockResponse;
    let events: number | undefined;
    if (request.method === "GET" && url.pathname === "/healthz") {
      response = { status: 200, headers: {}, body: { status: "ok" } };
    } else if (request.method === "GET" && url.pathname === "/api/v1/demo/pack") {
      response = this.getPack(url.searchParams.get("language"));
    } else if (request.method === "POST" && url.pathname === "/api/v1/guest") {
      response = this.createGuest(request.body);
    } else if (request.method === "POST" && url.pathname === "/api/v1/sync") {
      const fault = this.state.faults.shift();
      response = this.sync(request, fault);
      try {
        events = (JSON.parse(request.body ?? "") as { events: unknown[] }).events.length;
      } catch {
        events = undefined;
      }
    } else {
      response = { status: 404, headers: {}, body: { error: { code: "pack_unavailable" } } };
    }
    this.record(url.pathname, response, events);
    this.commit();
    return response;
  }

  private getPack(language: string | null): MockResponse {
    if (language !== "ru" && language !== "kk") return error(422, "validation_error");
    const candidates = this.packs.filter((pack) => pack.language === language && pack.pack_id !== "engine-only");
    const pack = candidates.sort((a, b) => b.pack_version - a.pack_version)[0];
    if (!pack) return error(404, "pack_unavailable");
    return { status: 200, headers: {}, body: structuredClone(pack) };
  }

  private createGuest(rawBody: string | undefined): MockResponse {
    let body: unknown;
    try {
      body = JSON.parse(rawBody ?? "");
    } catch {
      return error(422, "validation_error");
    }
    if (
      !isObject(body) ||
      Object.keys(body).length !== 2 ||
      !isId(body.pack_id) ||
      !isSafePositiveInteger(body.pack_version)
    ) {
      return error(422, "validation_error");
    }
    if (!this.findPack(body.pack_id, body.pack_version)) return error(404, "pack_unavailable");
    const guest: MockGuestRecord = {
      guest_id: this.randomUUID(),
      token: `mock-${this.randomUUID()}`,
      pack_id: body.pack_id,
      pack_version: body.pack_version,
      expires_at: new Date(this.now() + GUEST_TTL_MS).toISOString(),
      attempts: [],
      last_sequence: 0,
    };
    this.state.guests.push(guest);
    return {
      status: 201,
      headers: noStore,
      body: { guest_id: guest.guest_id, access_token: guest.token, expires_at: guest.expires_at },
    };
  }

  private sync(request: MockRequest, fault: MockFault | undefined): MockResponse {
    if (fault === "network_before") return { status: 0, headers: {}, body: null, unreachable: true };
    if (fault === "rate_limited") return error(429, "rate_limited", { "Retry-After": "1" });
    if (fault === "unavailable") return error(503, "temporarily_unavailable", { "Retry-After": "1" });

    const auth = request.headers?.authorization ?? request.headers?.Authorization;
    const token = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
    const guest = this.state.guests.find((candidate) => candidate.token === token);
    if (fault === "unauthorized" || !guest || Date.parse(guest.expires_at) <= this.now()) {
      return error(401, "guest_unauthorized");
    }

    const raw = request.body ?? "";
    if (new TextEncoder().encode(raw).length > MAX_SYNC_BODY_BYTES) return error(413, "payload_too_large");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return error(422, "validation_error");
    }
    if (!isSyncRequest(body)) return error(422, "validation_error");
    const { events } = body;
    for (let i = 1; i < events.length; i += 1) {
      if (events[i]!.sequence <= events[i - 1]!.sequence) return error(422, "validation_error");
    }
    const pack = this.findPack(guest.pack_id, guest.pack_version)!;
    for (const event of events) {
      const task = pack.tasks.find((candidate) => candidate.id === event.task_id);
      if (task && !task.options.some((option) => option.id === event.selected_option_id)) {
        return error(422, "validation_error");
      }
    }

    // "Row lock": work on copies, commit only if the whole batch succeeds.
    const expectedSequence = guest.last_sequence + 1;
    const working = [...guest.attempts];
    let lastSequence = guest.last_sequence;
    let engine: EngineState = this.replayState(pack, working);
    const acknowledgements: SyncReceipt["acknowledgements"] = [];

    for (const [index, event] of events.entries()) {
      const existing = working.find((attempt) => attempt.attempt_id === event.attempt_id);
      if (existing) {
        if (!sameAttempt(existing, event)) return conflict("attempt_id_reused", index, expectedSequence);
        acknowledgements.push({ attempt_id: event.attempt_id, status: "duplicate" });
        continue;
      }
      if (event.pack_id !== guest.pack_id || event.pack_version !== guest.pack_version) {
        return conflict("pack_mismatch", index, expectedSequence);
      }
      if (event.sequence <= lastSequence) return conflict("sequence_reused", index, expectedSequence);
      if (event.sequence > lastSequence + 1) return conflict("sequence_gap", index, expectedSequence);
      try {
        engine = applyAnswer(pack, engine, event).state;
      } catch (reason) {
        if (reason instanceof EngineRejection) return conflict("unexpected_task", index, expectedSequence);
        throw reason;
      }
      working.push({ ...event });
      lastSequence = event.sequence;
      acknowledgements.push({ attempt_id: event.attempt_id, status: "accepted" });
    }

    guest.attempts = working;
    guest.last_sequence = lastSequence;
    let receipt: SyncReceipt = { acknowledgements, last_sequence: lastSequence };
    if (fault === "incomplete_ack" && acknowledgements.length > 0) {
      // A single-event batch yields an empty list, which is also schema-invalid.
      receipt = { ...receipt, acknowledgements: acknowledgements.slice(0, -1) };
    }
    if (fault === "reorder_ack") receipt = { ...receipt, acknowledgements: [...acknowledgements].reverse() };
    return { status: 200, headers: noStore, body: receipt, lost: fault === "lose_receipt" };
  }

  private replayState(pack: Pack, attempts: Attempt[]): EngineState {
    let state = initialState();
    for (const attempt of attempts) state = applyAnswer(pack, state, attempt).state;
    return state;
  }
}
