import { ApiResponseError, NetworkError, ProtocolError, parseRetryAfter } from "./errors";
import type { ApiClient } from "./types";
import { isApiError, isGuest, isSyncReceipt } from "./validate";

export interface HttpClientOptions {
  /** Base URL; defaults to same origin. */
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Reads the whole body, failing as soon as the request is aborted even if the
 * underlying stream ignores the signal.
 */
function readBody(response: Response, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      void response.body?.cancel().catch(() => undefined);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    response.text().then(
      (text) => {
        signal.removeEventListener("abort", onAbort);
        resolve(text);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Real transport over same-origin HTTP. Never falls back to mock data. */
export function createHttpClient(options: HttpClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? "";
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request(path: string, init: RequestInit, expected: number): Promise<unknown> {
    const controller = new AbortController();
    // One deadline for headers *and* body: a stalled body must not hang the caller.
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          ...init,
          cache: "no-store",
          credentials: "omit",
          signal: controller.signal,
          headers: { Accept: "application/json", ...init.headers },
        });
      } catch {
        throw new NetworkError(controller.signal.aborted ? "timeout" : "network_error");
      }

      let text: string;
      try {
        text = await readBody(response, controller.signal);
      } catch {
        // Timeout or connection reset while the body was streaming: no usable reply.
        throw new NetworkError(controller.signal.aborted ? "timeout" : "reply_interrupted");
      }

      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        // A body cut off mid-transfer looks the same as a lost reply.
        if (response.status === expected) throw new NetworkError("reply_truncated");
        throw new ProtocolError(`unreadable body for HTTP ${response.status}`, response.status);
      }

      if (response.status === expected) return body;
      if (isApiError(body)) {
        throw new ApiResponseError(response.status, body, parseRetryAfter(response.headers.get("Retry-After")));
      }
      throw new ProtocolError(`unexpected HTTP ${response.status}`, response.status);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    mode: "real",

    async getDemoPack(language) {
      // Pack shape is validated by the caller (assertPack) before it is stored.
      return (await request(`/api/v1/demo/pack?language=${encodeURIComponent(language)}`, { method: "GET" }, 200)) as never;
    },

    async createGuest(guestRequest) {
      const body = await request(
        "/api/v1/guest",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(guestRequest) },
        201,
      );
      if (!isGuest(body)) throw new ProtocolError("invalid Guest body", 201);
      return body;
    },

    async sync(accessToken, syncRequest) {
      const body = await request(
        "/api/v1/sync",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify(syncRequest),
        },
        200,
      );
      // Structure only; the outbox checks that it matches the batch.
      if (!isSyncReceipt(body)) throw new ProtocolError("invalid SyncReceipt body", 200);
      return body;
    },
  };
}
