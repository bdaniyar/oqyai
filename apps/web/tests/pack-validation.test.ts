import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import wire from "../../../contracts/schemas/wire.v1.schema.json";
import { MAX_PACK_BYTES, PackInvalidError, assertPack } from "../src/api/validate";

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv, ["uuid", "date-time"]);
ajv.addSchema(wire);
const packSchema = ajv.getSchema(`${wire.$id}#/$defs/Pack`)!;

type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function mutate(change: (pack: Mutable) => void): unknown {
  const pack = structuredClone(demoPack) as Mutable;
  change(pack);
  return pack;
}

function expectRejected(value: unknown) {
  let error: unknown;
  try {
    assertPack(value);
  } catch (reason) {
    error = reason;
  }
  expect(error, "assertPack must reject").toBeInstanceOf(PackInvalidError);
}

const longText = (n: number) => "а".repeat(n);

/** Each mutation violates the canonical JSON Schema. */
const schemaViolations: [string, (pack: Mutable) => void][] = [
  ["unknown top-level field", (p) => (p.extra = true)],
  ["missing top-level field", (p) => delete p.grade_band],
  ["schema_version as string", (p) => (p.schema_version = "1")],
  ["engine_version 2", (p) => (p.engine_version = 2)],
  ["pack_version 0", (p) => (p.pack_version = 0)],
  ["pack_version not integer", (p) => (p.pack_version = 1.5)],
  ["pack_version beyond safe range", (p) => (p.pack_version = 2 ** 53)],
  ["pack_id with space", (p) => (p.pack_id = "reading ru")],
  ["pack_id too long", (p) => (p.pack_id = "a".repeat(65))],
  ["unknown language", (p) => (p.language = "en")],
  ["wrong grade band", (p) => (p.grade_band = "5-6")],
  ["skills reordered", (p) => (p.skills = ["main_idea", "locate_information", "inference"])],
  ["two diagnostic ids", (p) => p.diagnostic_task_ids.pop()],
  ["duplicate diagnostic ids", (p) => (p.diagnostic_task_ids = ["d-01", "d-01", "d-03"])],
  ["no passages", (p) => (p.passages = [])],
  ["51 passages", (p) => (p.passages = Array.from({ length: 51 }, (_, i) => ({ ...p.passages[0], id: `t-${i}` })))],
  ["three tasks", (p) => (p.tasks = p.tasks.slice(0, 3))],
  ["51 tasks", (p) => (p.tasks = Array.from({ length: 51 }, (_, i) => ({ ...p.tasks[3], id: `x-${i}` })))],
  ["passage is null", (p) => (p.passages[0] = null)],
  ["passage unknown field", (p) => (p.passages[0].author = "x")],
  ["passage missing source", (p) => delete p.passages[0].source],
  ["source unknown kind", (p) => (p.passages[0].source.kind = "web")],
  ["source unknown field", (p) => (p.passages[0].source.url = "https://example.org")],
  ["source empty reference", (p) => (p.passages[0].source.reference = "")],
  ["source reference too long", (p) => (p.passages[0].source.reference = longText(401))],
  ["passage title too long", (p) => (p.passages[0].title = longText(151))],
  ["passage text too long", (p) => (p.passages[0].text = longText(1801))],
  ["task is null", (p) => (p.tasks[4] = null)],
  ["task is an array", (p) => (p.tasks[4] = [])],
  ["task unknown field", (p) => (p.tasks[4].author = "x")],
  ["task missing hint", (p) => delete p.tasks[4].hint],
  ["task bad phase", (p) => (p.tasks[4].phase = "exam")],
  ["task bad skill", (p) => (p.tasks[4].skill = "spelling")],
  ["difficulty 4", (p) => (p.tasks[4].difficulty = 4)],
  ["difficulty as string", (p) => (p.tasks[4].difficulty = "2")],
  ["question too long", (p) => (p.tasks[4].question = longText(241))],
  ["hint too long", (p) => (p.tasks[4].hint = longText(221))],
  ["explanation too long", (p) => (p.tasks[4].explanation = longText(401))],
  ["three options", (p) => p.tasks[4].options.pop()],
  ["option is null", (p) => (p.tasks[4].options[0] = null)],
  ["option unknown field", (p) => (p.tasks[4].options[0].correct = true)],
  ["option text too long", (p) => (p.tasks[4].options[0].text = longText(161))],
  ["evidence unknown field", (p) => (p.tasks[4].evidence.page = 1)],
  ["evidence is a string", (p) => (p.tasks[4].evidence = "quote")],
];

/** Schema-valid packs that break publication invariants. */
const publicationViolations: [string, (pack: Mutable) => void][] = [
  ["duplicate task id", (p) => (p.tasks[5].id = p.tasks[4].id)],
  ["duplicate passage id", (p) => (p.passages[1].id = p.passages[0].id)],
  ["duplicate option id", (p) => (p.tasks[4].options[1].id = p.tasks[4].options[0].id)],
  ["correct option missing", (p) => (p.tasks[4].correct_option_id = "o-z")],
  ["unknown passage reference", (p) => (p.tasks[4].passage_id = "text-99")],
  ["evidence not in passage", (p) => (p.tasks[4].evidence.quote = "Этой цитаты нет в тексте.")],
  ["diagnostic order differs from skills", (p) => (p.diagnostic_task_ids = ["d-02", "d-01", "d-03"])],
  ["diagnostic id points to practice", (p) => (p.diagnostic_task_ids[0] = "p-li-01")],
  ["diagnostic task not level 2", (p) => (p.tasks[0].difficulty = 3)],
  ["unlisted diagnostic task", (p) => (p.tasks[9].phase = "diagnostic")],
  ["skill without practice", (p) => (p.tasks = p.tasks.filter((t: Mutable) => !(t.phase === "practice" && t.skill === "inference")))],
  [
    "serialized pack over 128 KiB",
    (p) => {
      // 50 valid tasks with long (but schema-valid) texts push the pack past the limit.
      const filler = p.tasks.filter((t: Mutable) => t.phase === "practice");
      while (p.tasks.length < 50) p.tasks.push({ ...filler[p.tasks.length % filler.length], id: `f-${p.tasks.length}` });
      for (const task of p.tasks) {
        task.explanation = longText(400);
        task.hint = longText(220);
        task.question = longText(240);
        task.options = task.options.map((o: Mutable) => ({ ...o, text: longText(160) }));
      }
    },
  ],
];

describe("assertPack mirrors the canonical Pack schema", () => {
  it("accepts the published fixture", () => {
    expect(packSchema(demoPack)).toBe(true);
    expect(() => assertPack(demoPack)).not.toThrow();
  });

  it.each(schemaViolations)("rejects: %s", (_name, change) => {
    const pack = mutate(change);
    expect(packSchema(pack), "fixture mutation must violate the schema").toBe(false);
    expectRejected(pack);
  });
});

describe("assertPack enforces publication invariants", () => {
  it.each(publicationViolations)("rejects: %s", (name, change) => {
    const pack = mutate(change);
    expect(packSchema(pack), `${name} must still be schema-valid`).toBe(true);
    if (name.includes("128 KiB")) expect(new TextEncoder().encode(JSON.stringify(pack)).length).toBeGreaterThan(MAX_PACK_BYTES);
    expectRejected(pack);
  });
});

describe("assertPack handles arbitrary input safely", () => {
  it.each([null, undefined, 0, "pack", [], [demoPack], { tasks: [null] }, { ...demoPack, passages: "x" }, { ...demoPack, tasks: [1, 2, 3, 4] }])(
    "throws PackInvalidError for %j",
    (value) => expectRejected(value),
  );
});
