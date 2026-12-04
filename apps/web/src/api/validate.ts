/**
 * Lightweight runtime validators for the v1 wire contract.
 *
 * Kept dependency-free so they ship in the production bundle. Vitest
 * cross-checks them against the canonical JSON Schema with Ajv.
 */
import type { ApiError, Attempt, CoachDemoResponse, Guest, Pack, SyncReceipt, SyncRequest } from "./types";

type Json = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SKILLS = ["locate_information", "main_idea", "inference"] as const;
const CONFLICT_REASONS = ["sequence_gap", "attempt_id_reused", "sequence_reused", "pack_mismatch", "unexpected_task"];
const ERROR_CODES = [
  "pack_unavailable",
  "validation_error",
  "temporarily_unavailable",
  "rate_limited",
  "guest_unauthorized",
  "payload_too_large",
];

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Json, required: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === required.length && required.every((key) => Object.hasOwn(value, key));
}

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
export const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
export const isSafePositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= max;

export function isAttempt(value: unknown): value is Attempt {
  return (
    isObject(value) &&
    exactKeys(value, ["attempt_id", "sequence", "pack_id", "pack_version", "task_id", "selected_option_id", "hint_used"]) &&
    isUuid(value.attempt_id) &&
    isSafePositiveInteger(value.sequence) &&
    isId(value.pack_id) &&
    isSafePositiveInteger(value.pack_version) &&
    isId(value.task_id) &&
    isId(value.selected_option_id) &&
    typeof value.hint_used === "boolean"
  );
}

export function isSyncRequest(value: unknown): value is SyncRequest {
  return (
    isObject(value) &&
    exactKeys(value, ["events"]) &&
    Array.isArray(value.events) &&
    value.events.length >= 1 &&
    value.events.length <= 25 &&
    value.events.every(isAttempt)
  );
}

export function isSyncReceipt(value: unknown): value is SyncReceipt {
  return (
    isObject(value) &&
    exactKeys(value, ["acknowledgements", "last_sequence"]) &&
    isSafePositiveInteger(value.last_sequence) &&
    Array.isArray(value.acknowledgements) &&
    value.acknowledgements.length >= 1 &&
    value.acknowledgements.length <= 25 &&
    value.acknowledgements.every(
      (ack) =>
        isObject(ack) &&
        exactKeys(ack, ["attempt_id", "status"]) &&
        isUuid(ack.attempt_id) &&
        (ack.status === "accepted" || ack.status === "duplicate"),
    )
  );
}

export function isGuest(value: unknown): value is Guest {
  return (
    isObject(value) &&
    exactKeys(value, ["guest_id", "access_token", "expires_at"]) &&
    isUuid(value.guest_id) &&
    isText(value.access_token, 256) &&
    typeof value.expires_at === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(value.expires_at) &&
    !Number.isNaN(Date.parse(value.expires_at))
  );
}

export function isApiError(value: unknown): value is ApiError {
  if (!isObject(value) || !exactKeys(value, ["error"]) || !isObject(value.error)) return false;
  const error = value.error;
  if (error.code === "sync_conflict") {
    const details = error.details;
    return (
      exactKeys(error, ["code", "details"]) &&
      isObject(details) &&
      exactKeys(details, ["reason", "event_index", "expected_sequence"]) &&
      CONFLICT_REASONS.includes(details.reason as string) &&
      typeof details.event_index === "number" &&
      Number.isInteger(details.event_index) &&
      details.event_index >= 0 &&
      details.event_index <= 24 &&
      isSafePositiveInteger(details.expected_sequence)
    );
  }
  return exactKeys(error, ["code"]) && ERROR_CODES.includes(error.code as string);
}

/**
 * Receipt must acknowledge exactly the submitted IDs in order and cover the
 * highest submitted sequence. Anything else keeps the whole batch pending.
 */
export function receiptMatchesBatch(batch: readonly Attempt[], receipt: unknown): receipt is SyncReceipt {
  if (!isSyncReceipt(receipt) || batch.length === 0) return false;
  if (receipt.acknowledgements.length !== batch.length) return false;
  const ids = new Set<string>();
  for (const [index, event] of batch.entries()) {
    const ack = receipt.acknowledgements[index]!;
    if (ack.attempt_id !== event.attempt_id || ids.has(ack.attempt_id)) return false;
    ids.add(ack.attempt_id);
  }
  const maxSequence = Math.max(...batch.map(({ sequence }) => sequence));
  return receipt.last_sequence >= maxSequence;
}

export class PackInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackInvalidError";
  }
}

/** Publication limit for the whole serialized pack (adaptive-engine.md). */
export const MAX_PACK_BYTES = 128 * 1024;
const SOURCE_KINDS = ["original", "licensed", "public_domain"];

/**
 * Full check of a downloaded pack: every constraint of the canonical `Pack`
 * schema (exact keys, types, lengths, enums, collection sizes) plus the
 * publication invariants. Never throws anything but PackInvalidError, whatever
 * the input is.
 */
export function assertPack(value: unknown): asserts value is Pack {
  const fail = (reason: string): never => {
    throw new PackInvalidError(reason);
  };
  const object = (candidate: unknown, keys: readonly string[], where: string): Json => {
    if (!isObject(candidate)) return fail(`${where} is not an object`);
    if (!exactKeys(candidate, keys)) return fail(`${where} has missing or unknown fields`);
    return candidate;
  };
  const array = (candidate: unknown, min: number, max: number, where: string): unknown[] => {
    if (!Array.isArray(candidate)) return fail(`${where} is not an array`);
    if (candidate.length < min || candidate.length > max) return fail(`${where} must have ${min}–${max} items`);
    return candidate;
  };
  const text = (candidate: unknown, max: number, where: string): string =>
    isText(candidate, max) ? candidate : fail(`${where} must be a string of 1–${max} characters`);
  const id = (candidate: unknown, where: string): string => (isId(candidate) ? candidate : fail(`${where} is not a valid id`));

  const pack = object(
    value,
    ["schema_version", "engine_version", "pack_id", "pack_version", "language", "grade_band", "skills", "diagnostic_task_ids", "passages", "tasks"],
    "pack",
  );
  if (pack.schema_version !== 1) fail("unsupported schema_version");
  if (pack.engine_version !== 1) fail("unsupported engine_version");
  id(pack.pack_id, "pack_id");
  if (!isSafePositiveInteger(pack.pack_version)) fail("pack_version must be a safe positive integer");
  if (pack.language !== "ru" && pack.language !== "kk") fail("bad language");
  if (pack.grade_band !== "7-9") fail("bad grade_band");
  const skills = array(pack.skills, 3, 3, "skills");
  if (!skills.every((skill, index) => skill === SKILLS[index])) fail("bad skills");

  const passageText = new Map<string, string>();
  array(pack.passages, 1, 50, "passages").forEach((candidate, index) => {
    const where = `passages[${index}]`;
    const passage = object(candidate, ["id", "title", "text", "source"], where);
    const passageId = id(passage.id, `${where}.id`);
    text(passage.title, 150, `${where}.title`);
    const body = text(passage.text, 1800, `${where}.text`);
    const source = object(passage.source, ["kind", "reference"], `${where}.source`);
    if (!SOURCE_KINDS.includes(source.kind as string)) fail(`${where}.source.kind is not allowed`);
    text(source.reference, 400, `${where}.source.reference`);
    if (passageText.has(passageId)) fail(`duplicate passage id ${passageId}`);
    passageText.set(passageId, body);
  });

  const tasks = new Map<string, Json>();
  array(pack.tasks, 4, 50, "tasks").forEach((candidate, index) => {
    const where = `tasks[${index}]`;
    const task = object(
      candidate,
      ["id", "passage_id", "phase", "skill", "difficulty", "question", "options", "correct_option_id", "hint", "explanation", "evidence"],
      where,
    );
    const taskId = id(task.id, `${where}.id`);
    if (tasks.has(taskId)) fail(`duplicate task id ${taskId}`);
    const passage = passageText.get(id(task.passage_id, `${where}.passage_id`));
    if (passage === undefined) fail(`${where} references an unknown passage`);
    if (task.phase !== "diagnostic" && task.phase !== "practice") fail(`${where}.phase is not allowed`);
    if (!SKILLS.includes(task.skill as (typeof SKILLS)[number])) fail(`${where}.skill is not allowed`);
    if (task.difficulty !== 1 && task.difficulty !== 2 && task.difficulty !== 3) fail(`${where}.difficulty must be 1–3`);
    text(task.question, 240, `${where}.question`);
    text(task.hint, 220, `${where}.hint`);
    text(task.explanation, 400, `${where}.explanation`);
    const optionIds = new Set<string>();
    array(task.options, 4, 4, `${where}.options`).forEach((option, optionIndex) => {
      const entry = object(option, ["id", "text"], `${where}.options[${optionIndex}]`);
      const optionId = id(entry.id, `${where}.options[${optionIndex}].id`);
      text(entry.text, 160, `${where}.options[${optionIndex}].text`);
      if (optionIds.has(optionId)) fail(`${where} has duplicate option ids`);
      optionIds.add(optionId);
    });
    if (!optionIds.has(id(task.correct_option_id, `${where}.correct_option_id`))) fail(`${where}: correct option missing`);
    const evidence = object(task.evidence, ["quote"], `${where}.evidence`);
    const quote = text(evidence.quote, 1800, `${where}.evidence.quote`);
    if (!passage!.includes(quote)) fail(`${where}: evidence quote not found in passage`);
    tasks.set(taskId, task);
  });

  const diagnostic = array(pack.diagnostic_task_ids, 3, 3, "diagnostic_task_ids").map((item, index) =>
    id(item, `diagnostic_task_ids[${index}]`),
  );
  if (new Set(diagnostic).size !== diagnostic.length) fail("diagnostic_task_ids must be unique");
  diagnostic.forEach((taskId, index) => {
    const task = tasks.get(taskId);
    if (!task || task.phase !== "diagnostic" || task.skill !== SKILLS[index] || task.difficulty !== 2) {
      fail("diagnostic_task_ids must list one level-2 diagnostic task per skill in skill order");
    }
  });
  const allDiagnostic = [...tasks.values()].filter((task) => task.phase === "diagnostic").map((task) => task.id);
  if (allDiagnostic.length !== diagnostic.length) fail("every diagnostic task must be listed in diagnostic_task_ids");
  for (const skill of SKILLS) {
    if (![...tasks.values()].some((task) => task.phase === "practice" && task.skill === skill)) {
      fail(`skill ${skill} has no practice task`);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_PACK_BYTES) fail("pack exceeds 128 KiB");
}

export function isCoachDemoResponse(value: unknown): value is CoachDemoResponse {
  return (
    isObject(value) &&
    exactKeys(value, ["profile_id", "source", "focus_skill", "summary", "reason", "strategies"]) &&
    (value.profile_id === "inference_practice" || value.profile_id === "information_practice") &&
    value.source === "gemini" &&
    SKILLS.some((skill) => skill === value.focus_skill) &&
    isText(value.summary, 180) &&
    isText(value.reason, 180) &&
    Array.isArray(value.strategies) &&
    value.strategies.length >= 1 &&
    value.strategies.length <= 2 &&
    value.strategies.every((strategy) => isText(strategy, 180)) &&
    new Set(value.strategies).size === value.strategies.length
  );
}
