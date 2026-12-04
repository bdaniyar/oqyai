/**
 * Pure adaptive engine v1 — mirrors contracts/adaptive-engine.md.
 *
 * No network, randomness, clock or locale-dependent sorting. The same pack and
 * the same ordered attempts always produce the same state and next task.
 */
import type { Pack, Skill, Task } from "../api/types";

export const ENGINE_VERSION = 1;
export const SKILL_ORDER: readonly Skill[] = ["locate_information", "main_idea", "inference"];

export interface SkillState {
  e: number;
  n: number;
  level: number;
  correct_streak: number;
  incorrect_streak: number;
}

export interface EngineState {
  skills: Record<Skill, SkillState>;
  /** Task IDs answered so far, in sequence order. */
  solved: string[];
}

export interface AnswerInput {
  task_id: string;
  selected_option_id: string;
  hint_used: boolean;
}

export interface AnswerOutcome {
  task: Task;
  correct: boolean;
  points: 0 | 1 | 2;
  previous: SkillState;
  current: SkillState;
  /** "fallback" — the task difficulty differed from the recommended level. */
  levelChange: "up" | "down" | "none";
}

export type RejectReason = "unexpected_task" | "unknown_option" | "exhausted";

export class EngineRejection extends Error {
  readonly reason: RejectReason;
  constructor(reason: RejectReason) {
    super(reason);
    this.reason = reason;
  }
}

export function initialSkill(): SkillState {
  return { e: 0, n: 0, level: 2, correct_streak: 0, incorrect_streak: 0 };
}

export function initialState(): EngineState {
  return {
    skills: {
      locate_information: initialSkill(),
      main_idea: initialSkill(),
      inference: initialSkill(),
    },
    solved: [],
  };
}

export function cloneState(state: EngineState): EngineState {
  return {
    skills: {
      locate_information: { ...state.skills.locate_information },
      main_idea: { ...state.skills.main_idea },
      inference: { ...state.skills.inference },
    },
    solved: [...state.solved],
  };
}

export function taskById(pack: Pack, taskId: string): Task | undefined {
  return pack.tasks.find((task) => task.id === taskId);
}

/** Returns <0 when skill a is weaker than b, 0 when equal. Unknown (n=0) ranks first. */
export function compareScore(a: SkillState, b: SkillState): number {
  if (a.n === 0 || b.n === 0) return (a.n === 0 ? 0 : 1) - (b.n === 0 ? 0 : 1);
  // e_a/(2 n_a) vs e_b/(2 n_b) without division or rounding.
  return a.e * b.n - b.e * a.n;
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function diagnosticAnswered(pack: Pack, state: EngineState): number {
  const solved = new Set(state.solved);
  return pack.diagnostic_task_ids.filter((id) => solved.has(id)).length;
}

export function isDiagnosticComplete(pack: Pack, state: EngineState): boolean {
  return diagnosticAnswered(pack, state) >= pack.diagnostic_task_ids.length;
}

/** Practice skill the engine would target next, or null once practice is exhausted. */
export function weakestSkill(pack: Pack, state: EngineState): Skill | null {
  const solved = new Set(state.solved);
  let best: Skill | null = null;
  for (const skill of SKILL_ORDER) {
    const available = pack.tasks.some(
      (task) => task.phase === "practice" && task.skill === skill && !solved.has(task.id),
    );
    if (!available) continue;
    if (best === null || compareScore(state.skills[skill], state.skills[best]) < 0) best = skill;
  }
  return best;
}

export function nextTaskId(pack: Pack, state: EngineState): string | null {
  const solved = new Set(state.solved);
  if (!isDiagnosticComplete(pack, state)) {
    return pack.diagnostic_task_ids.find((id) => !solved.has(id)) ?? null;
  }

  const skill = weakestSkill(pack, state);
  if (skill === null) return null;
  const level = state.skills[skill].level;
  const candidates = pack.tasks
    .filter((task) => task.phase === "practice" && task.skill === skill && !solved.has(task.id))
    .sort(
      (a, b) =>
        Math.abs(a.difficulty - level) - Math.abs(b.difficulty - level) ||
        a.difficulty - b.difficulty ||
        asciiCompare(a.id, b.id),
    );
  return candidates[0]?.id ?? null;
}

/** Applies one answer. Throws EngineRejection before mutating anything. */
export function applyAnswer(
  pack: Pack,
  state: EngineState,
  answer: AnswerInput,
): { state: EngineState; outcome: AnswerOutcome } {
  const expected = nextTaskId(pack, state);
  if (expected === null) throw new EngineRejection("exhausted");
  if (answer.task_id !== expected) throw new EngineRejection("unexpected_task");
  const task = taskById(pack, expected);
  if (!task) throw new EngineRejection("unexpected_task");
  if (!task.options.some((option) => option.id === answer.selected_option_id)) {
    throw new EngineRejection("unknown_option");
  }

  const next = cloneState(state);
  const previous = { ...state.skills[task.skill] };
  const skill = next.skills[task.skill];
  const correct = answer.selected_option_id === task.correct_option_id;
  const points: 0 | 1 | 2 = correct ? (answer.hint_used ? 1 : 2) : 0;

  skill.e += points;
  skill.n += 1;

  if (task.phase === "diagnostic") {
    skill.level = correct ? 2 : 1;
    skill.correct_streak = 0;
    skill.incorrect_streak = 0;
  } else if (task.difficulty !== skill.level) {
    // Fallback level: points count, both streaks reset.
    skill.correct_streak = 0;
    skill.incorrect_streak = 0;
  } else if (correct && !answer.hint_used) {
    skill.correct_streak += 1;
    skill.incorrect_streak = 0;
    if (skill.correct_streak >= 2) {
      skill.level = Math.min(3, skill.level + 1);
      skill.correct_streak = 0;
    }
  } else if (correct) {
    skill.correct_streak = 0;
    skill.incorrect_streak = 0;
  } else {
    skill.incorrect_streak += 1;
    skill.correct_streak = 0;
    if (skill.incorrect_streak >= 2) {
      skill.level = Math.max(1, skill.level - 1);
      skill.incorrect_streak = 0;
    }
  }

  next.solved.push(task.id);
  const levelChange =
    task.phase === "practice" && skill.level > previous.level
      ? "up"
      : task.phase === "practice" && skill.level < previous.level
        ? "down"
        : "none";
  return { state: next, outcome: { task, correct, points, previous, current: { ...skill }, levelChange } };
}

/** Replays attempts already ordered by sequence. Rejected events leave the state unchanged. */
export function replay(pack: Pack, answers: readonly AnswerInput[]): EngineState {
  let state = initialState();
  for (const answer of answers) {
    try {
      state = applyAnswer(pack, state, answer).state;
    } catch (error) {
      if (!(error instanceof EngineRejection)) throw error;
    }
  }
  return state;
}

export function scoreRatio(skill: SkillState): number | null {
  return skill.n === 0 ? null : skill.e / (2 * skill.n);
}
