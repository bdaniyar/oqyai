import { describe, expect, it } from "vitest";

import lostAck from "../../../contracts/fixtures/sync/lost-ack.v1.json";
import { ApiResponseError, NetworkError } from "../src/api/errors";
import { createHttpClient } from "../src/api/http-client";

const batch = lostAck.exchanges[0]!.request;
const receipt = JSON.stringify(lostAck.exchanges[0]!.response);
const encoder = new TextEncoder();

type Plan = { headersAfterMs?: number; chunks: { text: string; afterMs: number }[]; end: "close" | "hang" | "error"; status?: number };

/**
 * Fake fetch with a streaming body. Like a real fetch, an abort rejects the
 * pending headers and errors the body stream.
 */
function streamingFetch(plan: Plan): typeof fetch {
  return ((_url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      const respond = () => {
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            signal?.addEventListener("abort", () => {
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                /* already closed */
              }
            });
            for (const chunk of plan.chunks) {
              await new Promise((r) => setTimeout(r, chunk.afterMs));
              if (signal?.aborted) return;
              controller.enqueue(encoder.encode(chunk.text));
            }
            if (plan.end === "close") controller.close();
            if (plan.end === "error") controller.error(new TypeError("network error: connection reset"));
            // "hang": never close.
          },
        });
        resolve(new Response(body, { status: plan.status ?? 200, headers: { "Content-Type": "application/json" } }));
      };
      setTimeout(respond, plan.headersAfterMs ?? 0);
    })) as typeof fetch;
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms)),
  ]);
}

describe("HTTP transport deadline covers headers and body", () => {
  it("times out when headers never arrive", async () => {
    const client = createHttpClient({ timeoutMs: 50, fetchImpl: streamingFetch({ headersAfterMs: 10_000, chunks: [], end: "close" }) });
    await expect(within(client.sync("t", batch), 1000)).rejects.toMatchObject({ name: "NetworkError", message: "timeout" });
  });

  it("times out when the body stalls after the headers", async () => {
    const client = createHttpClient({
      timeoutMs: 80,
      fetchImpl: streamingFetch({ chunks: [{ text: receipt.slice(0, 20), afterMs: 5 }], end: "hang" }),
    });
    const error = await within(client.sync("t", batch), 1000).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as Error).message).toBe("timeout");
  });

  it("times out when a slow body exceeds the deadline even though headers were fast", async () => {
    const chunks = receipt.match(/.{1,10}/g)!.map((text) => ({ text, afterMs: 30 }));
    const client = createHttpClient({ timeoutMs: 100, fetchImpl: streamingFetch({ chunks, end: "close" }) });
    await expect(within(client.sync("t", batch), 2000)).rejects.toMatchObject({ message: "timeout" });
  });

  it("treats a body interrupted mid-stream as a network error, for any status", async () => {
    const ok = createHttpClient({
      timeoutMs: 1000,
      fetchImpl: streamingFetch({ chunks: [{ text: receipt.slice(0, 30), afterMs: 5 }], end: "error" }),
    });
    await expect(ok.sync("t", batch)).rejects.toMatchObject({ name: "NetworkError", message: "reply_interrupted" });
    const unavailable = createHttpClient({
      timeoutMs: 1000,
      fetchImpl: streamingFetch({ status: 503, chunks: [{ text: '{"error":', afterMs: 5 }], end: "error" }),
    });
    await expect(unavailable.sync("t", batch)).rejects.toBeInstanceOf(NetworkError);
  });

  it("still succeeds when a chunked body completes within the deadline", async () => {
    const chunks = receipt.match(/.{1,40}/g)!.map((text) => ({ text, afterMs: 2 }));
    const client = createHttpClient({ timeoutMs: 1000, fetchImpl: streamingFetch({ chunks, end: "close" }) });
    await expect(client.sync("t", batch)).resolves.toEqual(lostAck.exchanges[0]!.response);
  });

  it("parses a streamed error body", async () => {
    const client = createHttpClient({
      timeoutMs: 1000,
      fetchImpl: streamingFetch({ status: 401, chunks: [{ text: '{"error":{"code":"guest_unauthorized"}}', afterMs: 2 }], end: "close" }),
    });
    await expect(client.sync("t", batch)).rejects.toBeInstanceOf(ApiResponseError);
  });
});
