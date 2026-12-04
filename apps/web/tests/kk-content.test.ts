import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import review from "../../../content/reviews/reading-kk-demo.v1.review.json";
import sharedVectors from "../../../content/review-gate-vectors.v1.json";
import kkPack from "../../../content/packs/reading-kk-demo.v1.json";
import wire from "../../../contracts/schemas/wire.v1.schema.json";
import type { Pack } from "../src/api/types";
import { assertPack } from "../src/api/validate";
import { applyAnswer, initialState, nextTaskId, replay } from "../src/engine/engine";
import { availableLanguages, draftLanguages, kkApproved, kkPilot, messages } from "../src/i18n";
import { REVIEW_CHECKS, verifyKkReview } from "../src/i18n/review-gate";
import { kk } from "../src/i18n/kk";
import { ru } from "../src/i18n/ru";

const pack = kkPack as Pack;
const packFile = new URL("../../../content/packs/reading-kk-demo.v1.json", import.meta.url);

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv, ["uuid", "date-time"]);
ajv.addSchema(wire);

describe("Kazakh pack", () => {
  it("is a valid, publishable Pack with a unique id", () => {
    const validator = ajv.getSchema(`${wire.$id}#/$defs/Pack`)!;
    expect(validator(pack), ajv.errorsText(validator.errors)).toBe(true);
    expect(() => assertPack(pack)).not.toThrow();
    expect(pack.language).toBe("kk");
    expect(pack.pack_id).toBe("reading-kk-demo");
    expect(pack.pack_id).not.toBe("reading-ru-demo");
  });

  it("has 10-15 tasks, three level-2 diagnostics and practice across skills and levels 1-3", () => {
    expect(pack.tasks.length).toBeGreaterThanOrEqual(10);
    expect(pack.tasks.length).toBeLessThanOrEqual(15);
    for (const skill of pack.skills) {
      const levels = pack.tasks.filter((task) => task.phase === "practice" && task.skill === skill).map((task) => task.difficulty);
      expect(new Set(levels), skill).toEqual(new Set([1, 2, 3]));
    }
    for (const task of pack.tasks) {
      expect(new Set(task.options.map((option) => option.text.trim())).size, task.id).toBe(4);
    }
  });

  it("is fully playable by the adaptive engine on every route", () => {
    for (const pick of ["correct", "wrong"] as const) {
      let state = initialState();
      for (let step = 0; step < pack.tasks.length; step += 1) {
        const id = nextTaskId(pack, state);
        if (!id) break;
        const task = pack.tasks.find((candidate) => candidate.id === id)!;
        const option = pick === "correct" ? task.correct_option_id : task.options.find((o) => o.id !== task.correct_option_id)!.id;
        state = applyAnswer(pack, state, { task_id: id, selected_option_id: option, hint_used: step % 3 === 0 }).state;
      }
      expect(nextTaskId(pack, state), pick).toBeNull();
      expect(new Set(state.solved), pick).toEqual(new Set(pack.tasks.map((task) => task.id)));
    }
    expect(replay(pack, []).solved).toEqual([]);
  });
});

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function applyOps(manifest: Json, ops: Json[]): Json {
  for (const op of ops) {
    const kind = (["set", "delete", "pop", "reverse", "append"] as const).find((key) => key in op)!;
    const path: (string | number)[] = op[kind];
    const walk = kind === "set" || kind === "delete" ? path.slice(0, -1) : path;
    let parent = manifest;
    for (const step of walk) parent = parent[step];
    if (kind === "set") parent[path.at(-1)!] = op.value;
    else if (kind === "delete") {
      if (Array.isArray(parent)) parent.splice(Number(path.at(-1)), 1);
      else delete parent[path.at(-1)!];
    } else if (kind === "pop") parent.pop();
    else if (kind === "reverse") parent.reverse();
    else parent.push(op.value);
  }
  return manifest;
}

describe("Kazakh review gate", () => {
  const sha = (url: URL) => createHash("sha256").update(readFileSync(url)).digest("hex");
  const dictionaryFile = new URL("../src/i18n/kk.ts", import.meta.url);
  const inputs = {
    packId: pack.pack_id,
    packVersion: pack.pack_version,
    packTaskIds: pack.tasks.map((task) => task.id),
    packSha256: sha(packFile),
    dictionarySha256: sha(dictionaryFile),
  };
  const verdict = verifyKkReview(review, inputs);
  it("the production pilot matches every task and the exact pack and dictionary bytes", () => {
    expect(review.status).toBe("pilot_approved");
    expect(review.pack_id).toBe(pack.pack_id);
    expect(review.pack_version).toBe(pack.pack_version);
    expect(review.tasks.map((task) => task.task_id)).toEqual(inputs.packTaskIds);
    expect(Object.keys(review.checklist_items)).toEqual([...REVIEW_CHECKS]);
    expect(review.authorship.ai_generated).toBe(true);
    expect(pack.tasks).toHaveLength(12);
    expect(review.pack_sha256).toBe(inputs.packSha256);
    expect(review.ui_dictionary.sha256).toBe(inputs.dictionarySha256);
    expect(review.review.reviewer).toBeNull();
    expect(review.ui_dictionary.reviewed).toBeNull();
    expect(verdict).toMatchObject({ approved: true, pilot: true, problems: [] });
    expect(kkPilot).toBe(true);
    expect(kkApproved).toBe(true);
    expect(availableLanguages(true, false)).toEqual(["ru", "kk"]);
    expect(draftLanguages()).toEqual({});
  });

  it("the comparison evidence includes both camps and their conditions", () => {
    const task = pack.tasks.find((entry) => entry.id === "p-mi-03")!;
    const passage = pack.passages.find((entry) => entry.id === task.passage_id)!;
    expect(passage.text).toContain(task.evidence.quote);
    for (const fact of ["Жасыл алқап", "Жас ғалым", "120 000", "60 000"]) {
      expect(task.evidence.quote).toContain(fact);
    }
  });

  // The same vectors run in apps/api/tests/test_review_gate.py: both gates must agree.
  const vectors = sharedVectors as Json;
  const vectorInputs = {
    packId: vectors.inputs.pack_id,
    packVersion: vectors.inputs.pack_version,
    packTaskIds: vectors.inputs.pack_task_ids,
    packSha256: vectors.inputs.pack_sha256,
    dictionarySha256: vectors.inputs.dictionary_sha256,
  };

  it.each(vectors.cases as Json[])("shared vector: $name", (testCase) => {
    const manifest = applyOps(structuredClone(vectors[testCase.base ?? "approved_manifest"]), testCase.ops);
    const result = verifyKkReview(manifest, vectorInputs);
    expect(result.approved).toBe(testCase.approved);
    expect(result.pilot).toBe(testCase.pilot ?? false);
    expect(result.claimsApproval).toBe(testCase.claims_approval);
    expect(result.problems.length === 0).toBe(testCase.approved);
  });

  it("rejects manifests that are not objects", () => {
    for (const value of [null, [], "approved", 1]) expect(verifyKkReview(value, vectorInputs).approved).toBe(false);
  });
});

describe("Kazakh interface dictionary", () => {
  function leaves(value: unknown, path = ""): [string, unknown][] {
    if (typeof value === "function") return [[path, (value as (...a: number[]) => string)(2, 5, 7)]];
    if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, `${path}[${index}]`));
    if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => leaves(item, path ? `${path}.${key}` : key));
    return [[path, value]];
  }

  it("translates every string (no Russian left behind)", () => {
    const ruLeaves = new Map(leaves(ru));
    const kkLeaves = leaves(kk);
    expect(kkLeaves.map(([path]) => path).sort()).toEqual([...ruLeaves.keys()].sort());
    const allowedSame = new Set(["appName", "mockBadge", "route.diagnostic", "progress.open", "route.count"]);
    for (const [path, value] of kkLeaves) {
      expect(typeof value === "string" && value.trim().length > 0, path).toBe(true);
      if (!allowedSame.has(path)) expect(value, path).not.toBe(ruLeaves.get(path));
    }
  });

  it("messages() returns the catalog for each language", () => {
    expect(messages("kk").task.submit).toBe("Жауап беру");
    expect(messages("ru").task.submit).toBe("Ответить");
  });
});
