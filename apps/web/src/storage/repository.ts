import type { Attempt, Guest, Language, Pack, SyncReceipt } from "../api/types";
import { EngineRejection, applyAnswer, initialState, nextTaskId, type AnswerOutcome } from "../engine/engine";
import {
  SINGLETON,
  packKey,
  type AttemptRecord,
  type BlockReason,
  type InstallRecord,
  type LearnerRecord,
  type OqyDatabase,
  type SyncRecord,
} from "./db";

/** The card is no longer the next task (answered in another tab, double submit, stale UI). */
export class StaleTaskError extends Error {
  constructor() {
    super("stale_task");
    this.name = "StaleTaskError";
  }
}

export class NotInstalledError extends Error {
  constructor() {
    super("not_installed");
    this.name = "NotInstalledError";
  }
}

export interface Snapshot {
  install: InstallRecord;
  pack: Pack;
  learner: LearnerRecord;
  sync: SyncRecord;
}

export async function readSnapshot(db: OqyDatabase): Promise<Snapshot | null> {
  return db.transaction("r", [db.install, db.packs, db.learner, db.sync], async () => {
    const install = await db.install.get(SINGLETON);
    if (!install) return null;
    const [packRecord, learner, sync] = await Promise.all([
      db.packs.get(packKey(install.pack_id, install.pack_version)),
      db.learner.get(SINGLETON),
      db.sync.get(SINGLETON),
    ]);
    if (!packRecord || !learner || !sync) return null;
    return { install, pack: packRecord.pack, learner, sync };
  });
}

/**
 * Durable setup: pack, guest binding, learner state and sync record in one
 * transaction. If another tab already installed, its binding wins and is returned.
 */
export async function saveSetup(
  db: OqyDatabase,
  language: Language,
  pack: Pack,
  guest: Guest,
  now = new Date(),
): Promise<{ adopted: boolean; install: InstallRecord }> {
  return db.transaction("rw", [db.install, db.packs, db.learner, db.sync], async () => {
    const existing = await db.install.get(SINGLETON);
    if (existing) return { adopted: true, install: existing };
    const install: InstallRecord = {
      key: SINGLETON,
      language,
      pack_id: pack.pack_id,
      pack_version: pack.pack_version,
      guest_id: guest.guest_id,
      access_token: guest.access_token,
      expires_at: guest.expires_at,
      next_sequence: 1,
      created_at: now.toISOString(),
    };
    await db.packs.put({ key: packKey(pack.pack_id, pack.pack_version), pack });
    await db.install.put(install);
    await db.learner.put({
      key: SINGLETON,
      engine: initialState(),
      hint_task_id: null,
      feedback: null,
      started: false,
      summary_seen: false,
    });
    await db.sync.put({ key: SINGLETON, blocked: null, last_server_sequence: 0, last_synced_at: null });
    return { adopted: false, install };
  });
}

async function mustLoad(db: OqyDatabase) {
  const install = await db.install.get(SINGLETON);
  const learner = await db.learner.get(SINGLETON);
  if (!install || !learner) throw new NotInstalledError();
  const record = await db.packs.get(packKey(install.pack_id, install.pack_version));
  if (!record) throw new NotInstalledError();
  return { install, learner, pack: record.pack };
}

export async function updateLearnerFlags(
  db: OqyDatabase,
  changes: Partial<Pick<LearnerRecord, "started" | "summary_seen">>,
): Promise<void> {
  await db.learner.update(SINGLETON, changes);
}

/** Persists that the hint for the current card was shown. */
export async function openHint(db: OqyDatabase, taskId: string): Promise<void> {
  await db.transaction("rw", [db.install, db.packs, db.learner], async () => {
    const { learner, pack } = await mustLoad(db);
    if (learner.feedback || nextTaskId(pack, learner.engine) !== taskId) throw new StaleTaskError();
    if (learner.hint_task_id !== taskId) await db.learner.update(SINGLETON, { hint_task_id: taskId });
  });
}

export interface RecordedAnswer {
  attempt: AttemptRecord;
  outcome: AnswerOutcome;
}

/**
 * Writes the attempt (UUID + sequence), the new engine state and the position
 * in one transaction. Rejects if the card is not the current next task.
 */
export async function recordAnswer(
  db: OqyDatabase,
  taskId: string,
  selectedOptionId: string,
  now = new Date(),
  randomUUID: () => string = () => crypto.randomUUID(),
): Promise<RecordedAnswer> {
  return db.transaction("rw", [db.install, db.packs, db.learner, db.attempts], async () => {
    const { install, learner, pack } = await mustLoad(db);
    if (learner.feedback || nextTaskId(pack, learner.engine) !== taskId) throw new StaleTaskError();

    const hintUsed = learner.hint_task_id === taskId;
    let result: ReturnType<typeof applyAnswer>;
    try {
      result = applyAnswer(pack, learner.engine, {
        task_id: taskId,
        selected_option_id: selectedOptionId,
        hint_used: hintUsed,
      });
    } catch (error) {
      if (error instanceof EngineRejection && error.reason !== "unknown_option") throw new StaleTaskError();
      throw error;
    }

    const attempt: AttemptRecord = {
      attempt_id: randomUUID(),
      sequence: install.next_sequence,
      pack_id: install.pack_id,
      pack_version: install.pack_version,
      task_id: taskId,
      selected_option_id: selectedOptionId,
      hint_used: hintUsed,
      status: "pending",
      correct: result.outcome.correct,
      points: result.outcome.points,
      created_at: now.toISOString(),
    };
    await db.attempts.add(attempt);
    await db.install.update(SINGLETON, { next_sequence: install.next_sequence + 1 });
    await db.learner.put({
      ...learner,
      engine: result.state,
      hint_task_id: null,
      feedback: {
        attempt_id: attempt.attempt_id,
        task_id: taskId,
        correct: result.outcome.correct,
        points: result.outcome.points,
        levelChange: result.outcome.levelChange,
        previous_level: result.outcome.previous.level,
        level: result.outcome.current.level,
      },
    });
    return { attempt, outcome: result.outcome };
  });
}

export async function dismissFeedback(db: OqyDatabase, attemptId: string): Promise<void> {
  await db.transaction("rw", [db.learner], async () => {
    const learner = await db.learner.get(SINGLETON);
    if (learner?.feedback?.attempt_id === attemptId) await db.learner.update(SINGLETON, { feedback: null });
  });
}

/* ---------- Outbox helpers ---------- */

export function toWire(record: AttemptRecord): Attempt {
  return {
    attempt_id: record.attempt_id,
    sequence: record.sequence,
    pack_id: record.pack_id,
    pack_version: record.pack_version,
    task_id: record.task_id,
    selected_option_id: record.selected_option_id,
    hint_used: record.hint_used,
  };
}

export async function pendingBatch(db: OqyDatabase, limit = 25): Promise<Attempt[]> {
  const pending = await db.attempts.where("status").equals("pending").sortBy("sequence");
  return pending.slice(0, limit).map(toWire);
}

export async function pendingCount(db: OqyDatabase): Promise<number> {
  return db.attempts.where("status").equals("pending").count();
}

/**
 * Contiguous journal slice starting at `fromSequence`, including already
 * synced events. Returns null when the journal cannot fill the gap.
 */
export async function journalFrom(db: OqyDatabase, fromSequence: number, limit = 25): Promise<Attempt[] | null> {
  const rows = await db.attempts.where("sequence").aboveOrEqual(fromSequence).limit(limit).toArray();
  rows.sort((a, b) => a.sequence - b.sequence);
  if (rows.length === 0 || rows[0]!.sequence !== fromSequence) return null;
  const batch: Attempt[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.sequence !== fromSequence + index) break;
    batch.push(toWire(row));
  }
  return batch;
}

/** Applies a validated receipt: every acknowledged attempt becomes synced. */
export async function markSynced(db: OqyDatabase, batch: readonly Attempt[], receipt: SyncReceipt, now = new Date()) {
  await db.transaction("rw", [db.attempts, db.sync], async () => {
    for (const [index, event] of batch.entries()) {
      const ack = receipt.acknowledgements[index]!;
      const row = await db.attempts.get(event.attempt_id);
      if (!row) continue;
      await db.attempts.update(event.attempt_id, { status: "synced", ack: ack.status });
    }
    const sync = await db.sync.get(SINGLETON);
    await db.sync.put({
      key: SINGLETON,
      blocked: null,
      last_server_sequence: Math.max(sync?.last_server_sequence ?? 0, receipt.last_sequence),
      last_synced_at: now.toISOString(),
    });
  });
}

export async function setBlocked(db: OqyDatabase, blocked: SyncRecord["blocked"]): Promise<void> {
  await db.sync.update(SINGLETON, { blocked });
}

export function block(reason: BlockReason, details?: NonNullable<SyncRecord["blocked"]>["details"]) {
  return { reason, details, at: new Date().toISOString() };
}
