import { Dexie, type EntityTable } from "dexie";

import type { Attempt, ConflictDetails, Language, Pack } from "../api/types";
import type { AnswerOutcome, EngineState } from "../engine/engine";

export const SINGLETON = "current";

/** One install per origin: the bound guest and its pinned pack version. */
export interface InstallRecord {
  key: typeof SINGLETON;
  language: Language;
  pack_id: string;
  pack_version: number;
  guest_id: string;
  access_token: string;
  expires_at: string;
  /** Next local sequence number to assign. */
  next_sequence: number;
  created_at: string;
}

export interface PackRecord {
  /** `${pack_id}@${pack_version}` */
  key: string;
  pack: Pack;
}

export interface FeedbackRecord {
  attempt_id: string;
  task_id: string;
  correct: boolean;
  points: AnswerOutcome["points"];
  levelChange: AnswerOutcome["levelChange"];
  previous_level: number;
  level: number;
}

export interface LearnerRecord {
  key: typeof SINGLETON;
  engine: EngineState;
  /** Task whose hint is open; kept until that task is answered. */
  hint_task_id: string | null;
  /** Feedback for the last answer, shown until the learner moves on. */
  feedback: FeedbackRecord | null;
  started: boolean;
  summary_seen: boolean;
}

export type AttemptStatus = "pending" | "synced";

export interface AttemptRecord extends Attempt {
  status: AttemptStatus;
  correct: boolean;
  points: number;
  created_at: string;
  ack?: "accepted" | "duplicate";
}

export type BlockReason =
  | "guest_unauthorized"
  | "sync_conflict"
  | "validation_error"
  | "payload_too_large"
  | "pack_unavailable"
  | "gap_unrecoverable";

export interface SyncRecord {
  key: typeof SINGLETON;
  /** When set, automatic sync is stopped until the learner retries manually. */
  blocked: { reason: BlockReason; details?: ConflictDetails; at: string } | null;
  last_server_sequence: number;
  last_synced_at: string | null;
}

export class OqyDatabase extends Dexie {
  install!: EntityTable<InstallRecord, "key">;
  packs!: EntityTable<PackRecord, "key">;
  learner!: EntityTable<LearnerRecord, "key">;
  attempts!: EntityTable<AttemptRecord, "attempt_id">;
  sync!: EntityTable<SyncRecord, "key">;

  constructor(name = "oqyai") {
    super(name);
    this.version(1).stores({
      install: "key",
      packs: "key",
      learner: "key",
      attempts: "attempt_id, &sequence, status",
      sync: "key",
    });
  }
}

export const packKey = (pack_id: string, pack_version: number) => `${pack_id}@${pack_version}`;
