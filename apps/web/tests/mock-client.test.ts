import { expect, it } from "vitest";

import guestRequest from "../../../contracts/fixtures/guest/guest-request.v1.json";
import guest from "../../../contracts/fixtures/guest/guest.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import { createClient } from "../src/api/client";

it("uses the shared published pack by default", async () => {
  const client = createClient(undefined);

  await expect(client.getDemoPack("ru")).resolves.toEqual(demoPack);
  await expect(client.createGuest(guestRequest)).resolves.toEqual(guest);
  await expect(client.getDemoPack("kk")).rejects.toMatchObject({
    status: 404,
    body: { error: { code: "pack_unavailable" } },
  });
});

it("plays the shared lost ACK scenario", async () => {
  const client = createClient("mock");

  for (const exchange of lostAck.exchanges) {
    const response = client.sync(guest.access_token, exchange.request);
    if (exchange.receipt_lost) {
      await expect(response).rejects.toBeInstanceOf(TypeError);
    } else if (exchange.status === 200) {
      await expect(response).resolves.toEqual(exchange.response);
    } else {
      await expect(response).rejects.toMatchObject({
        status: exchange.status,
        body: exchange.response,
      });
    }
  }
});

it("exposes a stub for the real transport", async () => {
  await expect(createClient("real").getDemoPack("ru")).rejects.toThrow(/Core/);
});
