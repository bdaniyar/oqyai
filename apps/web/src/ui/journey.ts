/**
 * Read-only view model of the learning route for the UI. Derives everything
 * from the pack and the engine state; never changes either.
 */
import type { Pack, Skill } from "../api/types";
import { SKILL_ORDER, diagnosticAnswered, isDiagnosticComplete, nextTaskId, scoreRatio, weakestSkill, type EngineState } from "../engine/engine";

export type Stage = "diagnostic" | "practice" | "done";

export interface SkillProgress {
  skill: Skill;
  /** Practice tasks of this skill answered / available in the pack. */
  practiceSolved: number;
  practiceTotal: number;
  /** Answers recorded for this skill (diagnostic + practice). */
  observations: number;
  /** Share of points e/(2n), or null before the first answer. */
  score: number | null;
  points: number;
  maxPoints: number;
  level: number;
}

export interface Journey {
  stage: Stage;
  diagnosticDone: number;
  diagnosticTotal: number;
  practiceSolved: number;
  practiceTotal: number;
  solved: number;
  total: number;
  skills: SkillProgress[];
  /** Skill the engine targets next (practice), or null. */
  focus: Skill | null;
}

export function journeyOf(pack: Pack, state: EngineState): Journey {
  const solved = new Set(state.solved);
  const practice = pack.tasks.filter((task) => task.phase === "practice");
  const skills = SKILL_ORDER.map((skill): SkillProgress => {
    const mine = practice.filter((task) => task.skill === skill);
    const s = state.skills[skill];
    return {
      skill,
      practiceSolved: mine.filter((task) => solved.has(task.id)).length,
      practiceTotal: mine.length,
      observations: s.n,
      score: scoreRatio(s),
      points: s.e,
      maxPoints: 2 * s.n,
      level: s.level,
    };
  });
  const diagnosticComplete = isDiagnosticComplete(pack, state);
  return {
    stage: !diagnosticComplete ? "diagnostic" : nextTaskId(pack, state) ? "practice" : "done",
    diagnosticDone: diagnosticAnswered(pack, state),
    diagnosticTotal: pack.diagnostic_task_ids.length,
    practiceSolved: practice.filter((task) => solved.has(task.id)).length,
    practiceTotal: practice.length,
    solved: state.solved.length,
    total: pack.tasks.length,
    skills,
    focus: diagnosticComplete ? weakestSkill(pack, state) : null,
  };
}

/** Observations below this are shown as "too little data". */
export const MIN_OBSERVATIONS = 3;
