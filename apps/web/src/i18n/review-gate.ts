/**
 * Kazakh release gate. Kazakh is offered to learners with complete human review
 * or captain-authorized AI pilot review. The release decision is
 * bound to the exact bytes of the pack and of the interface dictionary.
 *
 * Pure: the caller supplies the pack identity, task IDs and SHA-256 digests. The Vite
 * plugin runs it at build time and fails a build whose approval is stale. The backend
 * twin is apps/api/app/review_gate.py; both are tested against the same vectors
 * (content/review-gate-vectors.v1.json).
 */

export const REVIEW_CHECKS = [
  "text_language",
  "single_answer",
  "distractors",
  "hint",
  "explanation",
  "evidence",
  "age_appropriate",
  "skill_and_level",
] as const;

export interface ReviewInputs {
  packId: string;
  packVersion: number;
  packTaskIds: readonly string[];
  packSha256: string;
  dictionarySha256: string;
}

export interface ReviewVerdict {
  /** True for a complete, current human approval or an authorized pilot. */
  approved: boolean;
  pilot: boolean;
  /** The manifest claims approval. */
  claimsApproval: boolean;
  problems: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function sameKeys(value: Json, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day && !day.startsWith("0000-");
}

const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export function verifyKkReview(manifest: unknown, inputs: ReviewInputs): ReviewVerdict {
  const problems: string[] = [];
  if (!isObject(manifest)) return { approved: false, pilot: false, claimsApproval: false, problems: ["manifest is not an object"] };
  const pilot = manifest.status === "pilot_approved";
  const claimsApproval = pilot || manifest.status === "approved";
  if (!claimsApproval) problems.push(`status is ${String(manifest.status)}`);

  if (manifest.pack_id !== inputs.packId || manifest.pack_version !== inputs.packVersion || manifest.language !== "kk") {
    problems.push("manifest describes a different pack");
  }

  const review = isObject(manifest.review) ? manifest.review : {};
  if (pilot) {
    const ai = isObject(manifest.pilot_review) ? manifest.pilot_review : {};
    if (ai.method !== "ai" || !nonempty(ai.reviewed_by) || !validDate(ai.reviewed_at)) {
      problems.push("pilot AI review is missing or incomplete");
    }
    if (ai.authorized_role !== "captain" || !nonempty(ai.authorized_by) || !validDate(ai.authorized_at)) {
      problems.push("pilot release lacks the captain's authorization");
    }
    if (review.reviewer !== null || review.reviewed_at !== null) {
      problems.push("pilot manifest must leave human review unfilled");
    }
  } else {
    if (!nonempty(review.reviewer)) problems.push("reviewer name is missing");
    if (!validDate(review.reviewed_at)) problems.push("review date is missing or invalid");
  }

  if (!isObject(manifest.checklist_items) || !sameKeys(manifest.checklist_items, REVIEW_CHECKS)) {
    problems.push("checklist items differ from the eight named checks");
  }

  const tasks = Array.isArray(manifest.tasks) ? manifest.tasks : [];
  const ids = tasks.map((task) => (isObject(task) ? task.task_id : undefined));
  if (ids.length !== inputs.packTaskIds.length || ids.some((id, index) => id !== inputs.packTaskIds[index])) {
    problems.push("reviewed tasks do not match the pack tasks exactly");
  }
  tasks.forEach((task, index) => {
    const entry = isObject(task) ? task : {};
    if (pilot && (!isObject(entry.checks) || !sameKeys(entry.checks, REVIEW_CHECKS)
        || !REVIEW_CHECKS.every((key) => (entry.checks as Json)[key] === null))) {
      problems.push(`task ${String(ids[index])}: pilot must leave human checks unfilled`);
    }
    const reviewChecks = entry[pilot ? "ai_checks" : "checks"];
    const checks = isObject(reviewChecks) ? reviewChecks : null;
    if (!checks || !sameKeys(checks, REVIEW_CHECKS)) problems.push(`task #${index + 1}: checks differ from the eight named checks`);
    else if (!REVIEW_CHECKS.every((key) => checks[key] === true)) problems.push(`task ${String(ids[index])}: not every check is approved`);
  });

  if (manifest.pack_sha256 !== inputs.packSha256) problems.push("pack bytes changed after the review");
  const dictionary = isObject(manifest.ui_dictionary) ? manifest.ui_dictionary : {};
  if (dictionary.sha256 !== inputs.dictionarySha256) problems.push("interface dictionary changed after the review");
  if (pilot && dictionary.reviewed !== null) problems.push("pilot must leave human dictionary review unfilled");
  if (dictionary[pilot ? "ai_reviewed" : "reviewed"] !== true) problems.push("interface dictionary is not approved");

  const approved = claimsApproval && problems.length === 0;
  return { approved, pilot: approved && pilot, claimsApproval, problems };
}
