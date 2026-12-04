import { expect, it } from "vitest";

import guestRequest from "../../../contracts/fixtures/guest/guest-request.v1.json";
import guest from "../../../contracts/fixtures/guest/guest.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import kkPack from "../../../content/packs/reading-kk-demo.v1.json";
import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import { resolveApiMode } from "../src/api/client";
import { NetworkError } from "../src/api/errors";
import { createMockClient } from "../src/api/mock-client";
import { MockServer } from "../src/api/mock-server";
import type { Pack } from "../src/api/types";
import { isGuest } from "../src/api/validate";

it("serves the shared published pack and a valid guest", async () => {
  const client = createMockClient();

  await expect(client.getDemoPack("ru")).resolves.toEqual(demoPack);
  const issued = await client.createGuest(guestRequest);
  expect(isGuest(issued)).toBe(true);
  // The Kazakh draft pack is served by language; the UI decides whether to offer it.
  await expect(client.getDemoPack("kk")).resolves.toEqual(kkPack);
});

it("plays the shared lost ACK scenario through the client", async () => {
  const server = new MockServer({ packs: [demoPack as Pack] });
  server.seedGuest(guest, "reading-ru-demo", 1);
  const client = createMockClient({ server });
  server.enqueueFault("lose_receipt");

  for (const exchange of lostAck.exchanges) {
    const response = client.sync(guest.access_token, exchange.request);
    if (exchange.receipt_lost) {
      await expect(response).rejects.toBeInstanceOf(NetworkError);
    } else {
      await expect(response).resolves.toEqual(exchange.response);
    }
  }
  expect(server.snapshot().guests[0]!.attempts).toHaveLength(3);
});

it("fails like a network error while the emulated network is down", async () => {
  const client = createMockClient({ isOnline: () => false });
  await expect(client.getDemoPack("ru")).rejects.toBeInstanceOf(NetworkError);
});

it("never falls back to mock implicitly in production", () => {
  expect(resolveApiMode(undefined, true)).toBe("real");
  expect(resolveApiMode("", true)).toBe("real");
  expect(resolveApiMode(undefined, false)).toBe("mock");
  expect(resolveApiMode("mock", true)).toBe("mock");
  expect(() => resolveApiMode("fake", false)).toThrow(/Неизвестный/);
});
