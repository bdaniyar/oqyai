#!/usr/bin/env node
/** CI-only copy of release content with Kazakh intentionally left pending. */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] ?? "");
if (!process.argv[2] || (process.argv[3] && process.argv[3] !== "pending")) {
  console.error("usage: kk-test-fixture.mjs <output-dir> [pending]");
  process.exit(2);
}
const content = resolve(root, "content");
if (out === content || out.startsWith(content + sep)) {
  console.error("refusing to write inside the real content/ directory");
  process.exit(2);
}
mkdirSync(resolve(out, "packs"), { recursive: true });
mkdirSync(resolve(out, "reviews"), { recursive: true });
cpSync(resolve(content, "packs/reading-kk-demo.v1.json"), resolve(out, "packs/reading-kk-demo.v1.json"));

const name = "reading-kk-demo.v1.review.json";
const manifest = JSON.parse(readFileSync(resolve(content, "reviews", name), "utf8"));
manifest.status = "pending_review";
delete manifest.pilot_review;
delete manifest.ui_dictionary.ai_reviewed;
manifest.ui_dictionary.reviewed = null;
manifest.review.reviewer = null;
manifest.review.reviewed_at = null;
for (const task of manifest.tasks) {
  delete task.ai_checks;
  for (const key of Object.keys(task.checks)) task.checks[key] = null;
}
writeFileSync(resolve(out, "reviews", name), JSON.stringify(manifest, null, 2) + "\n");
console.log(`unreviewed fixture written to ${out}`);
