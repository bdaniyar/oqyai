import guestFixture from "../../../contracts/fixtures/guest/guest.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import type { Pack } from "../src/api/types";
import { OqyDatabase } from "../src/storage/db";
import { saveSetup } from "../src/storage/repository";

export const pack = demoPack as Pack;
export const guest = guestFixture;

let counter = 0;
export function freshDbName() {
  counter += 1;
  return `oqyai-test-${Date.now()}-${counter}`;
}

export async function installedDb(name = freshDbName(), token = guest.access_token) {
  const db = new OqyDatabase(name);
  await saveSetup(db, "ru", pack, { ...guest, access_token: token }, new Date("2026-11-25T12:00:00Z"));
  return db;
}

/** Correct answers for the canonical demo route in engine order. */
export const demoRoute: [string, string][] = [
  ["d-01", "o-b"],
  ["d-02", "o-a"],
  ["d-03", "o-c"],
  ["p-li-01", "o-a"],
  ["p-li-02", "o-c"],
  ["p-li-03", "o-d"],
];
