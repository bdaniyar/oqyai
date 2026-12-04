import { describe, expect, it } from "vitest";

import guest from "../../../contracts/fixtures/guest/guest.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import syncConflicts from "../../../contracts/fixtures/sync/conflicts.v1.json";
import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import { MockServer, type MockFault } from "../src/api/mock-server";
import type { Pack } from "../src/api/types";

const pack = demoPack as Pack;
const auth = { authorization: `Bearer ${guest.access_token}` };

function seededServer(now = Date.parse("2026-11-25T12:00:00Z")) {
  const server = new MockServer({ packs: [pack], now: () => now });
  server.seedGuest(guest, pack.pack_id, pack.pack_version);
  return server;
}

function post(server: MockServer, body: unknown, headers: Record<string, string> = auth) {
  return server.handle({ method: "POST", path: "/api/v1/sync", headers, body: JSON.stringify(body) });
}

describe("mock server reproduces the shared sync fixtures", () => {
  it("lost ACK: commits, loses the reply, then answers duplicates", () => {
    const server = seededServer();
    for (const exchange of lostAck.exchanges) {
      if (exchange.receipt_lost) server.enqueueFault("lose_receipt");
      const response = post(server, exchange.request);
      expect(response.status).toBe(exchange.status);
      expect(response.body).toEqual(exchange.response);
      expect(Boolean(response.lost)).toBe(exchange.receipt_lost);
      expect(response.headers["Cache-Control"]).toBe("no-store");
      expect(server.snapshot().guests[0]!.attempts.map(({ sequence }) => sequence)).toEqual(exchange.committed_sequences);
    }
  });

  it.each(syncConflicts)("$name", ({ exchanges }) => {
    const server = seededServer();
    for (const exchange of exchanges) {
      const response = post(server, exchange.request);
      expect(response.status).toBe(exchange.status);
      expect(response.body).toEqual(exchange.response);
      expect(server.snapshot().guests[0]!.attempts.map(({ sequence }) => sequence)).toEqual(exchange.committed_sequences);
    }
  });
});

describe("mock server contract behaviour", () => {
  it("issues guests bound to the published pack with a seven-day token", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    let counter = 0;
    const server = new MockServer({
      packs: [pack],
      now: () => now,
      randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
    });
    const response = server.handle({
      method: "POST",
      path: "/api/v1/guest",
      body: JSON.stringify({ pack_id: pack.pack_id, pack_version: 1 }),
    });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ expires_at: "2026-12-02T12:00:00.000Z" });
    expect(
      server.handle({ method: "POST", path: "/api/v1/guest", body: JSON.stringify({ pack_id: "nope", pack_version: 1 }) })
        .status,
    ).toBe(404);
    expect(server.handle({ method: "GET", path: "/api/v1/demo/pack?language=kk" }).status).toBe(404);
    expect(server.handle({ method: "GET", path: "/api/v1/demo/pack?language=en" }).status).toBe(422);
  });

  it("accepts arbitrary valid attempt IDs, not only scripted ones", () => {
    const server = seededServer();
    const events = ["d-01", "d-02", "d-03"].map((task_id, index) => ({
      attempt_id: crypto.randomUUID(),
      sequence: index + 1,
      pack_id: pack.pack_id,
      pack_version: 1,
      task_id,
      selected_option_id: "o-a",
      hint_used: index === 1,
    }));
    const response = post(server, { events });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      acknowledgements: events.map(({ attempt_id }) => ({ attempt_id, status: "accepted" })),
      last_sequence: 3,
    });
  });

  it("rejects missing or expired tokens and oversized bodies", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    const server = seededServer(now);
    const body = { events: [lostAck.exchanges[0]!.request.events[0]] };
    expect(post(server, body, {}).status).toBe(401);
    expect(post(server, body, { authorization: "Bearer wrong" }).status).toBe(401);
    expect(post(server, body, { authorization: "Bearer " + "x".repeat(70_000) }).status).toBe(401);
    const big = server.handle({ method: "POST", path: "/api/v1/sync", headers: auth, body: " ".repeat(70_000) });
    expect(big.status).toBe(413);
    server.expireGuests();
    expect(post(server, body).body).toEqual({ error: { code: "guest_unauthorized" } });
  });

  it("rejects unknown fields and wrong types with validation_error", () => {
    const server = seededServer();
    const event = lostAck.exchanges[0]!.request.events[0]!;
    expect(post(server, { events: [{ ...event, extra: 1 }] }).status).toBe(422);
    expect(post(server, { events: [{ ...event, sequence: "1" }] }).status).toBe(422);
    expect(post(server, { events: [{ ...event, attempt_id: event.attempt_id.toUpperCase() }] }).status).toBe(422);
    expect(post(server, { events: [] }).status).toBe(422);
  });

  it.each<[MockFault, number]>([
    ["rate_limited", 429],
    ["unavailable", 503],
    ["unauthorized", 401],
  ])("fault %s returns %i without committing", (fault, status) => {
    const server = seededServer();
    server.enqueueFault(fault);
    const response = post(server, lostAck.exchanges[0]!.request);
    expect(response.status).toBe(status);
    expect(server.snapshot().guests[0]!.attempts).toHaveLength(0);
    if (status !== 401) expect(response.headers["Retry-After"]).toBe("1");
  });
});
