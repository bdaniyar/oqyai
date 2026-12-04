import { describe, expect, it } from "vitest";

import { nextTaskId, replay } from "../src/engine/engine";
import { OqyDatabase, SINGLETON } from "../src/storage/db";
import {
  StaleTaskError,
  dismissFeedback,
  journalFrom,
  openHint,
  pendingBatch,
  readSnapshot,
  recordAnswer,
  saveSetup,
} from "../src/storage/repository";
import { demoRoute, freshDbName, guest, installedDb, pack } from "./helpers";

async function answer(db: OqyDatabase, taskId: string, optionId: string) {
  const result = await recordAnswer(db, taskId, optionId);
  await dismissFeedback(db, result.attempt.attempt_id);
  return result;
}

describe("durable setup", () => {
  it("stores pack, guest binding, learner and sync state together", async () => {
    const db = await installedDb();
    const snapshot = await readSnapshot(db);
    expect(snapshot?.install).toMatchObject({
      guest_id: guest.guest_id,
      access_token: guest.access_token,
      pack_id: "reading-ru-demo",
      pack_version: 1,
      next_sequence: 1,
    });
    expect(snapshot?.pack).toEqual(pack);
    expect(nextTaskId(snapshot!.pack, snapshot!.learner.engine)).toBe("d-01");
  });

  it("a second tab adopts the existing binding instead of overwriting it", async () => {
    const name = freshDbName();
    const db = await installedDb(name);
    const other = new OqyDatabase(name);
    const result = await saveSetup(other, "ru", pack, { ...guest, access_token: "other-token" });
    expect(result.adopted).toBe(true);
    expect((await db.install.get(SINGLETON))?.access_token).toBe(guest.access_token);
  });
});

describe("answer transaction", () => {
  it("writes UUID, sequence, state and position atomically and survives reload", async () => {
    const name = freshDbName();
    const db = await installedDb(name);
    for (const [task, option] of demoRoute.slice(0, 4)) await answer(db, task, option);
    db.close();

    const reopened = new OqyDatabase(name);
    const snapshot = (await readSnapshot(reopened))!;
    const attempts = await reopened.attempts.orderBy("sequence").toArray();
    expect(attempts.map((attempt) => attempt.sequence)).toEqual([1, 2, 3, 4]);
    expect(new Set(attempts.map((attempt) => attempt.attempt_id)).size).toBe(4);
    expect(attempts.every((attempt) => /^[0-9a-f-]{36}$/.test(attempt.attempt_id))).toBe(true);
    expect(snapshot.install.next_sequence).toBe(5);
    // Snapshot equals deterministic replay of the local journal.
    expect(snapshot.learner.engine).toEqual(replay(pack, attempts));
    expect(nextTaskId(pack, snapshot.learner.engine)).toBe("p-li-02");
  });

  it("keeps an opened hint across reload and records hint_used", async () => {
    const name = freshDbName();
    const db = await installedDb(name);
    await openHint(db, "d-01");
    db.close();

    const reopened = new OqyDatabase(name);
    expect((await reopened.learner.get(SINGLETON))?.hint_task_id).toBe("d-01");
    const { attempt, outcome } = await recordAnswer(reopened, "d-01", "o-b");
    expect(attempt.hint_used).toBe(true);
    expect(outcome.points).toBe(1);
    expect((await reopened.learner.get(SINGLETON))?.hint_task_id).toBeNull();
  });

  it("rejects a stale card and a double submit", async () => {
    const db = await installedDb();
    await answer(db, "d-01", "o-b");
    await expect(recordAnswer(db, "d-01", "o-b")).rejects.toBeInstanceOf(StaleTaskError);
    await expect(openHint(db, "d-01")).rejects.toBeInstanceOf(StaleTaskError);
    await expect(recordAnswer(db, "d-03", "o-c")).rejects.toBeInstanceOf(StaleTaskError);
  });

  it("allows exactly one of two concurrent submits from two tabs", async () => {
    const name = freshDbName();
    const tabA = await installedDb(name);
    const tabB = new OqyDatabase(name);
    const results = await Promise.allSettled([recordAnswer(tabA, "d-01", "o-b"), recordAnswer(tabB, "d-01", "o-a")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(StaleTaskError);
    expect(await tabA.attempts.count()).toBe(1);
  });

  it("blocks answering the next task while feedback is still open", async () => {
    const db = await installedDb();
    await recordAnswer(db, "d-01", "o-b");
    await expect(recordAnswer(db, "d-02", "o-a")).rejects.toBeInstanceOf(StaleTaskError);
  });
});

describe("journal", () => {
  it("returns ordered pending batches and contiguous journal slices", async () => {
    const db = await installedDb();
    for (const [task, option] of demoRoute) await answer(db, task, option);
    await db.attempts.where("sequence").belowOrEqual(2).modify({ status: "synced" });

    expect((await pendingBatch(db)).map(({ sequence }) => sequence)).toEqual([3, 4, 5, 6]);
    expect((await pendingBatch(db, 2)).map(({ sequence }) => sequence)).toEqual([3, 4]);
    expect((await journalFrom(db, 2))?.map(({ sequence }) => sequence)).toEqual([2, 3, 4, 5, 6]);
    expect(await journalFrom(db, 9)).toBeNull();
    // Wire shape only: no local-only fields leak into the request.
    expect(Object.keys((await pendingBatch(db))[0]!).sort()).toEqual(
      ["attempt_id", "hint_used", "pack_id", "pack_version", "selected_option_id", "sequence", "task_id"].sort(),
    );
  });
});
