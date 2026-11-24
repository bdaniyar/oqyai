import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import adaptiveCases from "../../../contracts/fixtures/adaptive/cases.v1.json";
import aiDraft from "../../../contracts/fixtures/ai/draft.v1.json";
import guestRequest from "../../../contracts/fixtures/guest/guest-request.v1.json";
import guest from "../../../contracts/fixtures/guest/guest.v1.json";
import enginePack from "../../../contracts/fixtures/packs/engine-only.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import schemaInvalid from "../../../contracts/fixtures/schema-invalid.v1.json";
import syncConflicts from "../../../contracts/fixtures/sync/conflicts.v1.json";
import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import malformedReceipts from "../../../contracts/fixtures/sync/malformed-receipts.v1.json";
import wire from "../../../contracts/schemas/wire.v1.schema.json";

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv, ["uuid", "date-time"]);
ajv.addSchema(wire);

function validate(name: string, value: unknown, valid = true) {
  const validator = ajv.getSchema(`${wire.$id}#/$defs/${name}`);
  if (!validator) throw new Error(`Missing contract schema: ${name}`);
  expect(validator(value), ajv.errorsText(validator.errors)).toBe(valid);
}

describe("Shared wire contracts", () => {
  it("validates the complete packs, guest and AI fixtures", () => {
    validate("Pack", demoPack);
    validate("Pack", enginePack);
    validate("GuestRequest", guestRequest);
    validate("Guest", guest);
    validate("AIDraft", aiDraft);
  });

  it.each(schemaInvalid)("rejects $name", ({ schema, body }) => {
    validate(schema, body, false);
  });

  it.each(adaptiveCases)("validates the inputs and alignment of $name", (scenario) => {
    expect(scenario.expected.steps.map(({ sequence }) => sequence)).toEqual([
      0,
      ...scenario.events.map(({ sequence }) => sequence),
    ]);

    for (const event of scenario.events) {
      validate("Attempt", event);
    }
  });

  it("validates lost ACK exchanges and one acknowledgement per submitted ID", () => {
    for (const exchange of lostAck.exchanges) {
      validate("SyncRequest", exchange.request);
      validate("SyncReceipt", exchange.response);
      expect(exchange.response.acknowledgements.map(({ attempt_id }) => attempt_id)).toEqual(
        exchange.request.events.map(({ attempt_id }) => attempt_id),
      );
    }
  });

  it.each(syncConflicts)("validates the HTTP bodies for $name", ({ exchanges }) => {
    for (const exchange of exchanges) {
      validate("SyncRequest", exchange.request);
      validate(exchange.status === 200 ? "SyncReceipt" : "ApiError", exchange.response);
    }
  });

  it.each(malformedReceipts)("keeps $name as a schema-valid negative case", ({ request, response }) => {
    validate("SyncRequest", request);
    validate("SyncReceipt", response);
    const expectedIds = request.events.map(({ attempt_id }) => attempt_id);
    const acknowledgedIds = response.acknowledgements.map(({ attempt_id }) => attempt_id);
    const matchesRequest =
      JSON.stringify(expectedIds) === JSON.stringify(acknowledgedIds) &&
      response.last_sequence >= Math.max(...request.events.map(({ sequence }) => sequence));

    expect(matchesRequest).toBe(false);
  });
});
