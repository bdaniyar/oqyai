import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it, vi } from "vitest";

import guest from "../../../contracts/fixtures/guest/guest.v1.json";
import enginePack from "../../../contracts/fixtures/packs/engine-only.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import schemaInvalid from "../../../contracts/fixtures/schema-invalid.v1.json";
import syncConflicts from "../../../contracts/fixtures/sync/conflicts.v1.json";
import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import malformedReceipts from "../../../contracts/fixtures/sync/malformed-receipts.v1.json";
import wire from "../../../contracts/schemas/wire.v1.schema.json";
import { ApiResponseError, NetworkError, ProtocolError, parseRetryAfter } from "../src/api/errors";
import { createHttpClient } from "../src/api/http-client";
import {
  PackInvalidError,
  assertPack,
  isApiError,
  isAttempt,
  isGuest,
  isSyncReceipt,
  isSyncRequest,
  receiptMatchesBatch,
} from "../src/api/validate";

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv, ["uuid", "date-time"]);
ajv.addSchema(wire);
const schema = (name: string) => ajv.getSchema(`${wire.$id}#/$defs/${name}`)!;

const runtime: Record<string, (value: unknown) => boolean> = {
  Attempt: isAttempt,
  SyncRequest: isSyncRequest,
  SyncReceipt: isSyncReceipt,
  Guest: isGuest,
  ApiError: isApiError,
};

describe("runtime validators agree with the canonical JSON Schema", () => {
  const invalid = schemaInvalid.filter(({ schema: name }) => name in runtime);

  it.each(invalid)("rejects $name", ({ schema: name, body }) => {
    expect(schema(name)(body)).toBe(false);
    expect(runtime[name]!(body)).toBe(false);
  });

  it("accepts every valid wire body in the shared fixtures", () => {
    expect(isGuest(guest)).toBe(true);
    for (const exchange of [...lostAck.exchanges, ...syncConflicts.flatMap(({ exchanges }) => exchanges)]) {
      expect(isSyncRequest(exchange.request)).toBe(true);
      const name = exchange.status === 200 ? "SyncReceipt" : "ApiError";
      expect(schema(name)(exchange.response)).toBe(true);
      expect(runtime[name]!(exchange.response)).toBe(true);
    }
  });

  it("accepts the published pack; the engine-only pack is not publishable", () => {
    expect(() => assertPack(demoPack)).not.toThrow();
    // Schema-valid, but practice exists for one skill only (adaptive-engine.md).
    expect(schema("Pack")(enginePack)).toBe(true);
    expect(() => assertPack(enginePack)).toThrow(/no practice task/);
    const broken = structuredClone(demoPack);
    broken.tasks[0]!.evidence.quote = "Этой цитаты нет в тексте.";
    expect(() => assertPack(broken)).toThrow(PackInvalidError);
    expect(() => assertPack({ ...demoPack, schema_version: 2 })).toThrow(/schema_version/);
  });
});

describe("receipt must match the batch exactly", () => {
  it.each(malformedReceipts)("$name keeps the batch pending", ({ request, response }) => {
    expect(isSyncReceipt(response)).toBe(true);
    expect(receiptMatchesBatch(request.events, response)).toBe(false);
  });

  it("accepts the shared committed receipts", () => {
    for (const exchange of lostAck.exchanges) {
      expect(receiptMatchesBatch(exchange.request.events, exchange.response)).toBe(true);
    }
  });
});

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

describe("real HTTP transport", () => {
  it("uses same-origin paths, bearer auth and no-store", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse(200, lostAck.exchanges[0]!.response),
    );
    const client = createHttpClient({ fetchImpl: fetchImpl as typeof fetch });
    await client.sync("token-1", lostAck.exchanges[0]!.request);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("/api/v1/sync");
    expect(init?.method).toBe("POST");
    expect(init?.cache).toBe("no-store");
    expect(init?.credentials).toBe("omit");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer token-1");
  });

  it("maps documented errors with Retry-After", async () => {
    const fetchImpl = async () => jsonResponse(429, { error: { code: "rate_limited" } }, { "Retry-After": "7" });
    const client = createHttpClient({ fetchImpl: fetchImpl as typeof fetch });
    const error = await client.sync("t", lostAck.exchanges[0]!.request).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiResponseError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 7000 });
  });

  it("treats connection failures and truncated replies as network errors", async () => {
    const failing = createHttpClient({
      fetchImpl: (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    });
    await expect(failing.getDemoPack("ru")).rejects.toBeInstanceOf(NetworkError);
    const truncated = createHttpClient({ fetchImpl: (async () => new Response("{\"ackn", { status: 200 })) as typeof fetch });
    await expect(truncated.sync("t", lostAck.exchanges[0]!.request)).rejects.toBeInstanceOf(NetworkError);
  });

  it("rejects bodies that do not follow the contract", async () => {
    const client = createHttpClient({
      fetchImpl: (async () => jsonResponse(200, { acknowledgements: [], last_sequence: 1 })) as typeof fetch,
    });
    await expect(client.sync("t", lostAck.exchanges[0]!.request)).rejects.toBeInstanceOf(ProtocolError);
    const html = createHttpClient({ fetchImpl: (async () => new Response("<html>", { status: 502 })) as typeof fetch });
    await expect(html.sync("t", lostAck.exchanges[0]!.request)).rejects.toBeInstanceOf(ProtocolError);
  });

  it("parses Retry-After as seconds or HTTP-date", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter("Wed, 25 Nov 2026 12:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
  });
});
