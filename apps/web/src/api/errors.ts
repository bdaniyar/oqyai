import type { ApiError } from "./types";

/** The server answered with a documented error body. */
export class ApiResponseError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: ApiError,
    /** Delay requested by Retry-After, in milliseconds, when present. */
    public readonly retryAfterMs: number | null = null,
  ) {
    super(body.error.code);
    this.name = "ApiResponseError";
  }
}

/** No usable reply: offline, timeout, connection reset or reply lost after commit. */
export class NetworkError extends Error {
  constructor(message = "network_error") {
    super(message);
    this.name = "NetworkError";
  }
}

/** A reply arrived but does not match the contract (bad JSON, unknown shape, unexpected status). */
export class ProtocolError extends Error {
  constructor(
    message: string,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

/** Parses Retry-After as delta-seconds or HTTP-date. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}
