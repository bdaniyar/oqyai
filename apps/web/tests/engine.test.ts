import { describe, expect, it } from "vitest";

import adaptiveCases from "../../../contracts/fixtures/adaptive/cases.v1.json";
import enginePack from "../../../contracts/fixtures/packs/engine-only.v1.json";
import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import type { Pack } from "../src/api/types";
import {
  EngineRejection,
  applyAnswer,
  initialState,
  nextTaskId,
  replay,
  type EngineState,
  type SkillState,
} from "../src/engine/engine";

const packs: Record<string, Pack> = {
  "packs/engine-only.v1.json": enginePack as Pack,
  "packs/reading-ru-demo.v1.json": demoPack as Pack,
};

type Column = keyof SkillState;

function project(state: EngineState, skillOrder: string[], columns: string[]) {
  return skillOrder.map((skill) =>
    columns.map((column) => state.skills[skill as keyof EngineState["skills"]][column as Column]),
  );
}

describe("adaptive engine v1 golden traces", () => {
  it("covers every shared golden case", () => {
    expect(adaptiveCases.length).toBeGreaterThanOrEqual(7);
  });

  it.each(adaptiveCases)("reproduces $name step by step", (scenario) => {
    const pack = packs[scenario.pack_file];
    if (!pack) throw new Error(`Unknown pack ${scenario.pack_file}`);
    const { skill_order, columns, steps } = scenario.expected;

    let state = initialState();
    const [start, ...rest] = steps;
    expect(project(state, skill_order, columns)).toEqual(start!.skills);
    expect(nextTaskId(pack, state)).toBe(start!.next_task_id);

    scenario.events.forEach((event, index) => {
      state = applyAnswer(pack, state, event).state;
      const step = rest[index]!;
      expect(step.sequence).toBe(event.sequence);
      expect(project(state, skill_order, columns), `after sequence ${event.sequence}`).toEqual(step.skills);
      expect(nextTaskId(pack, state), `next after sequence ${event.sequence}`).toBe(step.next_task_id);
      // Solved IDs are the prefix of events.
      expect(state.solved).toEqual(scenario.events.slice(0, index + 1).map(({ task_id }) => task_id));
    });

    // Replay from scratch equals the incremental result (reload / server replay).
    expect(replay(pack, scenario.events)).toEqual(state);
  });
});

describe("adaptive engine rejections", () => {
  const pack = demoPack as Pack;

  it("rejects an unexpected task before changing state", () => {
    const state = initialState();
    const snapshot = structuredClone(state);
    expect(() => applyAnswer(pack, state, { task_id: "d-02", selected_option_id: "o-a", hint_used: false })).toThrow(
      EngineRejection,
    );
    expect(state).toEqual(snapshot);
  });

  it("rejects an unknown option and a repeated task", () => {
    const state = initialState();
    expect(() =>
      applyAnswer(pack, state, { task_id: "d-01", selected_option_id: "o-unknown", hint_used: false }),
    ).toThrow(/unknown_option/);
    const after = applyAnswer(pack, state, { task_id: "d-01", selected_option_id: "o-b", hint_used: false }).state;
    expect(() => applyAnswer(pack, after, { task_id: "d-01", selected_option_id: "o-b", hint_used: false })).toThrow(
      /unexpected_task/,
    );
  });

  it("replay skips rejected events without changing progress", () => {
    const events = [
      { task_id: "d-01", selected_option_id: "o-b", hint_used: false },
      { task_id: "d-01", selected_option_id: "o-b", hint_used: false },
      { task_id: "d-02", selected_option_id: "o-zzz", hint_used: false },
      { task_id: "d-02", selected_option_id: "o-a", hint_used: true },
    ];
    const state = replay(pack, events);
    expect(state.solved).toEqual(["d-01", "d-02"]);
    expect(state.skills.main_idea).toEqual({ e: 1, n: 1, level: 2, correct_streak: 0, incorrect_streak: 0 });
  });

  it("rejects answers once the bank is exhausted", () => {
    const engine = enginePack as Pack;
    const state = replay(engine, [
      { task_id: "d-01", selected_option_id: "o-b", hint_used: false },
      { task_id: "d-02", selected_option_id: "o-a", hint_used: false },
      { task_id: "d-03", selected_option_id: "o-c", hint_used: false },
      { task_id: "p-li-01", selected_option_id: "o-a", hint_used: false },
      { task_id: "p-li-02", selected_option_id: "o-c", hint_used: false },
      { task_id: "p-li-03", selected_option_id: "o-d", hint_used: true },
    ]);
    expect(nextTaskId(engine, state)).toBeNull();
    expect(() => applyAnswer(engine, state, { task_id: "p-li-01", selected_option_id: "o-a", hint_used: false })).toThrow(
      /exhausted/,
    );
  });
});
