import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyKkReview } from "../src/i18n/review-gate";

type KazakhState = "pending" | "approved" | "pilot_approved";

/** Mirrors the release gate. E2E_KK_STATE can pin a deployed release's state. */
export function kkState(): KazakhState {
  const forced = process.env.E2E_KK_STATE;
  if (forced === "approved" || forced === "pilot_approved" || forced === "pending") return forced;
  const repo = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
  const content = process.env.OQYAI_TEST_CONTENT_DIR ? resolve(process.env.OQYAI_TEST_CONTENT_DIR) : resolve(repo, "content");
  const manifestPath = resolve(content, "reviews/reading-kk-demo.v1.review.json");
  const packPath = resolve(content, "packs/reading-kk-demo.v1.json");
  if (!existsSync(manifestPath)) return "pending";
  const pack = JSON.parse(readFileSync(packPath, "utf8")) as { pack_id: string; pack_version: number; tasks: { id: string }[] };
  const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const verdict = verifyKkReview(JSON.parse(readFileSync(manifestPath, "utf8")), {
    packId: pack.pack_id,
    packVersion: pack.pack_version,
    packTaskIds: pack.tasks.map((task) => task.id),
    packSha256: sha(packPath),
    dictionarySha256: sha(resolve(repo, "apps/web/src/i18n/kk.ts")),
  });
  return verdict.pilot ? "pilot_approved" : verdict.approved ? "approved" : "pending";
}

export const kkApproved = () => kkState() !== "pending";

export const KK_TASKS = 12;
