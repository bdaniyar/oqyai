/**
 * Outbox sender — adaptive-engine.md, "Клиентская очередь".
 *
 * - Ordered batches of up to 25 pending attempts, one in flight per tab
 *   (and across tabs when the Web Locks API is available).
 * - Statuses change only after a receipt that acknowledges exactly the batch,
 *   in order, with last_sequence covering it. Otherwise the batch stays pending.
 * - Lost replies, 429, 503 and protocol errors retry the same events with
 *   backoff and Retry-After. sequence_gap rebuilds a contiguous batch from the
 *   local journal. 401, other conflicts and validation errors stop sync and
 *   keep the queue. A new guest is never created automatically.
 */
import { ApiResponseError, NetworkError } from "../api/errors";
import type { ApiClient, Attempt } from "../api/types";
import { receiptMatchesBatch } from "../api/validate";
import { SINGLETON, type OqyDatabase } from "../storage/db";
import { block, journalFrom, markSynced, pendingBatch, pendingCount, setBlocked } from "../storage/repository";

export type SyncPhase =
  | "idle" // nothing pending
  | "sending"
  | "retry_wait" // transient failure, retry scheduled
  | "offline" // waiting for connectivity
  | "blocked" // stopped until reviewed (401, conflict, validation)
  | "expired"; // guest token expired locally

export type SyncTrigger = "start" | "answer" | "online" | "manual" | "retry";

export interface SyncStatus {
  phase: SyncPhase;
  pending: number;
  /** Reason for the latest transient failure, for display. */
  lastIssue: "network" | "invalid_ack" | "rate_limited" | "unavailable" | "server_error" | null;
  nextRetryAt: number | null;
}

type LockRunner = (callback: () => Promise<void>) => Promise<boolean>;

export interface OutboxOptions {
  db: OqyDatabase;
  client: ApiClient;
  now?: () => number;
  random?: () => number;
  isOnline?: () => boolean;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Runs callback under an exclusive cross-tab lock; resolves false if busy. */
  withLock?: LockRunner;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export const MAX_BATCH = 25;
const MAX_GAP_RECOVERIES = 3;

export function webLockRunner(): LockRunner | undefined {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return undefined;
  return async (callback) => {
    let ran = false;
    await locks.request("oqyai-sync", { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      ran = true;
      await callback();
    });
    return ran;
  };
}

export class Outbox {
  private readonly db: OqyDatabase;
  private readonly client: ApiClient;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly isOnline: () => boolean;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly withLock: LockRunner;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;

  private inFlight: Promise<void> | null = null;
  private rerun = false;
  private failures = 0;
  private timer: unknown = null;
  private stopped = false;
  private listeners = new Set<(status: SyncStatus) => void>();
  private status: SyncStatus = { phase: "idle", pending: 0, lastIssue: null, nextRetryAt: null };

  constructor(options: OutboxOptions) {
    this.db = options.db;
    this.client = options.client;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.isOnline = options.isOnline ?? (() => true);
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.withLock = options.withLock ?? (async (callback) => (await callback(), true));
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  subscribe(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  private publish(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener(this.status);
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** Starts a flush; concurrent calls join the running one and trigger a rerun. */
  flush(trigger: SyncTrigger): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.inFlight) {
      this.rerun = true;
      if (trigger === "manual") this.manualPending = true;
      return this.inFlight;
    }
    if (trigger === "manual") this.manualPending = true;
    this.inFlight = (async () => {
      try {
        do {
          this.rerun = false;
          const ran = await this.withLock(() => this.run());
          if (!ran) {
            // Another tab is sending; check back later.
            await this.refreshPending();
            this.schedule(this.baseDelayMs * 2, null);
          }
        } while (this.rerun && !this.stopped);
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  private manualPending = false;

  private async refreshPending() {
    this.publish({ pending: await pendingCount(this.db) });
  }

  private schedule(delayMs: number, issue: SyncStatus["lastIssue"]) {
    if (this.stopped) return;
    if (this.timer !== null) this.clearTimer(this.timer);
    const at = this.now() + delayMs;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.flush("retry");
    }, delayMs);
    this.publish({
      phase: this.isOnline() ? "retry_wait" : "offline",
      lastIssue: issue ?? this.status.lastIssue,
      nextRetryAt: at,
    });
  }

  private backoff(retryAfterMs: number | null): number {
    if (retryAfterMs !== null) return Math.min(Math.max(retryAfterMs, 250), 5 * 60_000);
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** Math.min(this.failures, 10));
    // Up to 20% jitter so tabs/devices do not retry in lockstep.
    return Math.round(exp * (0.8 + 0.2 * this.random()));
  }

  private async run(): Promise<void> {
    const manual = this.manualPending;
    this.manualPending = false;
    let override: Attempt[] | null = null;
    let gapRecoveries = 0;

    for (;;) {
      if (this.stopped) return;
      const install = await this.db.install.get(SINGLETON);
      const sync = await this.db.sync.get(SINGLETON);
      const pending = await pendingCount(this.db);
      if (!install || !sync) {
        this.publish({ phase: "idle", pending: 0 });
        return;
      }
      if (sync.blocked) {
        if (!manual) {
          this.publish({ phase: "blocked", pending, nextRetryAt: null });
          return;
        }
        await setBlocked(this.db, null);
      }
      if (Date.parse(install.expires_at) <= this.now()) {
        // Keep history and queue; never create a replacement guest.
        this.publish({ phase: "expired", pending, nextRetryAt: null });
        return;
      }

      const batch = override ?? (await pendingBatch(this.db, MAX_BATCH));
      override = null;
      if (batch.length === 0) {
        this.failures = 0;
        this.publish({ phase: "idle", pending: 0, lastIssue: null, nextRetryAt: null });
        return;
      }
      if (!this.isOnline()) {
        this.publish({ phase: "offline", pending, nextRetryAt: null });
        return; // the "online" event triggers the next flush
      }

      this.publish({ phase: "sending", pending, nextRetryAt: null });
      let receipt: unknown;
      try {
        receipt = await this.client.sync(install.access_token, { events: batch });
      } catch (error) {
        const next = await this.handleError(error, gapRecoveries);
        if (next === "stop") return;
        gapRecoveries += 1;
        override = next;
        continue;
      }

      if (!receiptMatchesBatch(batch, receipt)) {
        // Incomplete / reordered / duplicated ACK: keep the whole batch pending.
        this.failures += 1;
        this.schedule(this.backoff(null), "invalid_ack");
        return;
      }
      await markSynced(this.db, batch, receipt, new Date(this.now()));
      this.failures = 0;
      gapRecoveries = 0;
      this.publish({ lastIssue: null });
    }
  }

  /** Returns a rebuilt batch for sequence_gap, or "stop". */
  private async handleError(error: unknown, gapRecoveries: number): Promise<Attempt[] | "stop"> {
    const pending = await pendingCount(this.db);
    if (error instanceof ApiResponseError) {
      const { status, body } = error;
      if (status === 429 || status === 503) {
        this.failures += 1;
        this.schedule(this.backoff(error.retryAfterMs), status === 429 ? "rate_limited" : "unavailable");
        return "stop";
      }
      if (status === 401) {
        await setBlocked(this.db, block("guest_unauthorized"));
        this.publish({ phase: "blocked", pending, nextRetryAt: null });
        return "stop";
      }
      if (body.error.code === "sync_conflict") {
        const details = body.error.details;
        if (details.reason === "sequence_gap" && gapRecoveries < MAX_GAP_RECOVERIES) {
          const rebuilt = await journalFrom(this.db, details.expected_sequence, MAX_BATCH);
          if (rebuilt && rebuilt.length > 0) return rebuilt;
          await setBlocked(this.db, block("gap_unrecoverable", details));
        } else {
          await setBlocked(this.db, block("sync_conflict", details));
        }
        this.publish({ phase: "blocked", pending, nextRetryAt: null });
        return "stop";
      }
      if (status >= 500) {
        this.failures += 1;
        this.schedule(this.backoff(error.retryAfterMs), "server_error");
        return "stop";
      }
      const code = body.error.code;
      const reason =
        code === "payload_too_large" ? "payload_too_large" : code === "pack_unavailable" ? "pack_unavailable" : "validation_error";
      await setBlocked(this.db, block(reason));
      this.publish({ phase: "blocked", pending, nextRetryAt: null });
      return "stop";
    }

    // NetworkError (offline, timeout, lost reply) or ProtocolError: retry same events.
    this.failures += 1;
    this.schedule(this.backoff(null), error instanceof NetworkError ? "network" : "invalid_ack");
    return "stop";
  }
}
