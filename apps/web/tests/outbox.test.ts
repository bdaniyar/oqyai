import { describe, expect, it } from "vitest";

import malformedReceipts from "../../../contracts/fixtures/sync/malformed-receipts.v1.json";
import { ApiResponseError, NetworkError } from "../src/api/errors";
import { createMockClient } from "../src/api/mock-client";
import { MockServer } from "../src/api/mock-server";
import type { ApiClient, SyncReceipt, SyncRequest } from "../src/api/types";
import { SINGLETON, type OqyDatabase } from "../src/storage/db";
import { dismissFeedback, recordAnswer } from "../src/storage/repository";
import { Outbox, type OutboxOptions } from "../src/sync/outbox";
import { demoRoute, guest, installedDb, pack } from "./helpers";

const NOW = Date.parse("2026-11-25T12:00:00Z");

function setup(server = new MockServer({ packs: [pack], now: () => NOW })) {
  if (!server.snapshot().guests.length) server.seedGuest(guest, pack.pack_id, pack.pack_version);
  const client = createMockClient({ server });
  return { server, client };
}

function manualTimers() {
  const timers: { callback: () => void; ms: number }[] = [];
  const history: number[] = [];
  return {
    timers,
    history,
    options: {
      setTimer: (callback: () => void, ms: number) => {
        history.push(ms);
        timers.push({ callback, ms });
        return timers.length;
      },
      clearTimer: () => {},
    } satisfies Partial<OutboxOptions>,
    /** Simulates the scheduled retry firing. */
    async fireLast(outbox: Outbox) {
      timers.pop();
      await outbox.flush("retry");
    },
  };
}

async function answerRoute(db: OqyDatabase, count: number) {
  for (const [task, option] of demoRoute.slice(0, count)) {
    const { attempt } = await recordAnswer(db, task, option);
    await dismissFeedback(db, attempt.attempt_id);
  }
}

async function statuses(db: OqyDatabase) {
  return (await db.attempts.orderBy("sequence").toArray()).map((attempt) => attempt.status);
}

function serverSequences(server: MockServer) {
  return server.snapshot().guests[0]!.attempts.map(({ sequence }) => sequence);
}

describe("outbox", () => {
  it("syncs pending attempts and marks them synced after a valid receipt", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 3);
    const outbox = new Outbox({ db, client, now: () => NOW });
    await outbox.flush("answer");
    expect(await statuses(db)).toEqual(["synced", "synced", "synced"]);
    expect(serverSequences(server)).toEqual([1, 2, 3]);
    expect(outbox.getStatus()).toMatchObject({ phase: "idle", pending: 0 });
    expect((await db.sync.get(SINGLETON))?.last_server_sequence).toBe(3);
  });

  it("lost reply: keeps the batch, retries the same IDs and gets duplicates without double effects", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    const timers = manualTimers();
    await answerRoute(db, 2);
    server.enqueueFault("lose_receipt");
    const outbox = new Outbox({ db, client, now: () => NOW, random: () => 0.5, ...timers.options });

    await outbox.flush("answer");
    expect(await statuses(db)).toEqual(["pending", "pending"]);
    expect(serverSequences(server)).toEqual([1, 2]); // committed on the server
    expect(outbox.getStatus()).toMatchObject({ phase: "retry_wait", lastIssue: "network" });
    expect(timers.timers).toHaveLength(1);

    await timers.fireLast(outbox);
    expect(await statuses(db)).toEqual(["synced", "synced"]);
    const rows = await db.attempts.toArray();
    expect(rows.map((row) => row.ack)).toEqual(["duplicate", "duplicate"]);
    expect(serverSequences(server)).toEqual([1, 2]); // still exactly one row per attempt
    const syncRequests = server.snapshot().requests.filter(({ path }) => path === "/api/v1/sync");
    expect(syncRequests.map(({ events }) => events)).toEqual([2, 2]);
  });

  it.each(["incomplete_ack", "reorder_ack"] as const)("%s keeps the whole batch pending, then recovers", async (fault) => {
    const db = await installedDb();
    const { server, client } = setup();
    const timers = manualTimers();
    await answerRoute(db, 3);
    server.enqueueFault(fault);
    const outbox = new Outbox({ db, client, now: () => NOW, ...timers.options });
    await outbox.flush("answer");
    expect(await statuses(db)).toEqual(["pending", "pending", "pending"]);
    expect(outbox.getStatus().lastIssue).toBe("invalid_ack");
    await timers.fireLast(outbox);
    expect(await statuses(db)).toEqual(["synced", "synced", "synced"]);
    expect(serverSequences(server)).toEqual([1, 2, 3]);
  });

  it.each(malformedReceipts)("shared malformed receipt $name never confirms attempts", async ({ response }) => {
    const db = await installedDb();
    await answerRoute(db, 2);
    const client: ApiClient = {
      mode: "mock",
      getDemoPack: async () => pack,
      createGuest: async () => guest,
      // Reply with the fixture body regardless of the IDs we sent.
      sync: async () => structuredClone(response) as SyncReceipt,
    };
    const timers = manualTimers();
    // Fixture IDs are fixed; overwrite local IDs so only the malformation differs.
    const rows = await db.attempts.orderBy("sequence").toArray();
    const ids = malformedReceipts[0]!.request.events.map(({ attempt_id }) => attempt_id);
    await db.transaction("rw", db.attempts, async () => {
      for (const [index, row] of rows.entries()) {
        await db.attempts.delete(row.attempt_id);
        await db.attempts.add({ ...row, attempt_id: ids[index]! });
      }
    });
    const outbox = new Outbox({ db, client, now: () => NOW, ...timers.options });
    await outbox.flush("answer");
    expect(await statuses(db)).toEqual(["pending", "pending"]);
    expect(outbox.getStatus()).toMatchObject({ phase: "retry_wait", lastIssue: "invalid_ack", pending: 2 });
  });

  it("honours Retry-After on 429 and 503", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    const timers = manualTimers();
    await answerRoute(db, 1);
    server.enqueueFault("rate_limited", "unavailable");
    const outbox = new Outbox({ db, client, now: () => NOW, ...timers.options });
    await outbox.flush("answer");
    expect(timers.timers.at(-1)!.ms).toBe(1000);
    expect(outbox.getStatus().lastIssue).toBe("rate_limited");
    await timers.fireLast(outbox);
    expect(outbox.getStatus().lastIssue).toBe("unavailable");
    await timers.fireLast(outbox);
    expect(await statuses(db)).toEqual(["synced"]);
  });

  it("backs off exponentially on repeated network failures", async () => {
    const db = await installedDb();
    await answerRoute(db, 1);
    const client: ApiClient = {
      mode: "real",
      getDemoPack: async () => pack,
      createGuest: async () => guest,
      sync: async () => {
        throw new NetworkError();
      },
    };
    const timers = manualTimers();
    const outbox = new Outbox({ db, client, now: () => NOW, random: () => 1, ...timers.options });
    await outbox.flush("start");
    await timers.fireLast(outbox);
    await timers.fireLast(outbox);
    await timers.fireLast(outbox);
    expect(timers.history).toEqual([2000, 4000, 8000, 16000]);
  });

  it("401 stops sync, keeps the queue and never creates a new guest", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 2);
    server.expireGuests();
    const outbox = new Outbox({ db, client, now: () => NOW });
    await outbox.flush("answer");
    expect(outbox.getStatus()).toMatchObject({ phase: "blocked", pending: 2 });
    expect((await db.sync.get(SINGLETON))?.blocked?.reason).toBe("guest_unauthorized");
    expect(await statuses(db)).toEqual(["pending", "pending"]);
    expect(server.snapshot().guests).toHaveLength(1);
    // Automatic triggers stay stopped.
    await outbox.flush("online");
    expect(server.snapshot().requests.filter(({ path }) => path === "/api/v1/sync")).toHaveLength(1);
  });

  it("does not send with a locally expired token", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 1);
    const outbox = new Outbox({ db, client, now: () => Date.parse(guest.expires_at) + 1 });
    await outbox.flush("start");
    expect(outbox.getStatus()).toMatchObject({ phase: "expired", pending: 1 });
    expect(server.snapshot().requests).toHaveLength(0);
  });

  it("waits for connectivity while offline", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 1);
    let online = false;
    const outbox = new Outbox({ db, client, now: () => NOW, isOnline: () => online });
    await outbox.flush("answer");
    expect(outbox.getStatus()).toMatchObject({ phase: "offline", pending: 1 });
    expect(server.snapshot().requests).toHaveLength(0);
    online = true;
    await outbox.flush("online");
    expect(await statuses(db)).toEqual(["synced"]);
  });

  it("recovers a sequence_gap from the local journal, resending confirmed events", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 3);
    const outbox = new Outbox({ db, client, now: () => NOW });
    await outbox.flush("answer");
    // Server restored from an older backup: only [1, 2] remain.
    const state = server.snapshot();
    state.guests[0]!.attempts = state.guests[0]!.attempts.slice(0, 2);
    state.guests[0]!.last_sequence = 2;
    const restored = new MockServer({ packs: [pack], now: () => NOW, state });
    const outbox2 = new Outbox({ db, client: createMockClient({ server: restored }), now: () => NOW });

    const { attempt } = await recordAnswer(db, "p-li-01", "o-a");
    await dismissFeedback(db, attempt.attempt_id);
    await outbox2.flush("answer");
    expect(await statuses(db)).toEqual(["synced", "synced", "synced", "synced"]);
    expect(restored.snapshot().guests[0]!.attempts.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4]);
    const sent = restored.snapshot().requests.slice(1).map(({ status, events }) => [status, events]);
    expect(sent).toEqual([
      [409, 1],
      [200, 2],
    ]);
  });

  it("blocks on other conflicts and resumes only on manual retry", async () => {
    const db = await installedDb();
    const { server, client } = setup();
    await answerRoute(db, 1);
    // Server already holds a different attempt with sequence 1.
    server.handle({
      method: "POST",
      path: "/api/v1/sync",
      headers: { authorization: `Bearer ${guest.access_token}` },
      body: JSON.stringify({
        events: [
          {
            attempt_id: "5c15c717-e3d0-4e97-b9df-000000000099",
            sequence: 1,
            pack_id: pack.pack_id,
            pack_version: 1,
            task_id: "d-01",
            selected_option_id: "o-a",
            hint_used: false,
          },
        ],
      }),
    });
    const outbox = new Outbox({ db, client, now: () => NOW });
    await outbox.flush("answer");
    const blocked = (await db.sync.get(SINGLETON))?.blocked;
    expect(blocked).toMatchObject({ reason: "sync_conflict", details: { reason: "sequence_reused", expected_sequence: 2 } });
    expect(await statuses(db)).toEqual(["pending"]);
    await outbox.flush("manual");
    expect((await db.sync.get(SINGLETON))?.blocked?.reason).toBe("sync_conflict");
  });

  it("sends ordered batches of at most 25 with one request in flight", async () => {
    const db = await installedDb();
    const rows = Array.from({ length: 30 }, (_, index) => ({
      attempt_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      sequence: index + 1,
      pack_id: pack.pack_id,
      pack_version: 1,
      task_id: "d-01",
      selected_option_id: "o-b",
      hint_used: false,
      status: "pending" as const,
      correct: true,
      points: 2,
      created_at: new Date(NOW).toISOString(),
    }));
    await db.attempts.bulkAdd(rows);
    const batches: number[][] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const client: ApiClient = {
      mode: "real",
      getDemoPack: async () => pack,
      createGuest: async () => guest,
      async sync(_token: string, request: SyncRequest) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        batches.push(request.events.map(({ sequence }) => sequence));
        return {
          acknowledgements: request.events.map(({ attempt_id }) => ({ attempt_id, status: "accepted" as const })),
          last_sequence: request.events.at(-1)!.sequence,
        };
      },
    };
    const outbox = new Outbox({ db, client, now: () => NOW });
    await Promise.all([outbox.flush("start"), outbox.flush("answer"), outbox.flush("online")]);
    expect(maxInFlight).toBe(1);
    expect(batches.map((batch) => batch.length)).toEqual([25, 5]);
    expect(batches.flat()).toEqual(rows.map(({ sequence }) => sequence));
  });

  it("keeps the queue on validation errors", async () => {
    const db = await installedDb();
    await answerRoute(db, 1);
    const client: ApiClient = {
      mode: "real",
      getDemoPack: async () => pack,
      createGuest: async () => guest,
      sync: async () => {
        throw new ApiResponseError(422, { error: { code: "validation_error" } });
      },
    };
    const outbox = new Outbox({ db, client, now: () => NOW });
    await outbox.flush("answer");
    expect(outbox.getStatus().phase).toBe("blocked");
    expect(await statuses(db)).toEqual(["pending"]);
  });
});
