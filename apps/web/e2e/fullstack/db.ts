import { execFileSync } from "node:child_process";

import type { Page } from "@playwright/test";

/** Direct PostgreSQL access for the full-stack specs (psql against the per-run database). */
const adminUrl = process.env.E2E_ADMIN_DATABASE_URL!;
const dbUrl = `${adminUrl.slice(0, adminUrl.lastIndexOf("/"))}/${process.env.E2E_DB_NAME}`;

export function sql(query: string): string[] {
  return execFileSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-Atc", query], { encoding: "utf8" }).split("\n").filter(Boolean);
}

/** Guest id of this browser, from its own IndexedDB install record. */
export async function guestId(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const request = indexedDB.open("oqyai");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction("install").objectStore("install").get("current");
          get.onsuccess = () => resolve(get.result.guest_id);
          get.onerror = () => reject(get.error);
        };
      }),
  );
}

export function serverAttempts(guest: string) {
  return sql(`SELECT sequence, task_id, hint_used, attempt_id FROM attempts WHERE guest_id = '${guest}' ORDER BY sequence`).map((row) => {
    const [sequence, task_id, hint, attempt_id] = row.split("|");
    return { sequence: Number(sequence), task_id, hint_used: hint === "t", attempt_id };
  });
}

export function lastSequence(guest: string): number {
  return Number(sql(`SELECT last_sequence FROM guests WHERE guest_id = '${guest}'`)[0]);
}
