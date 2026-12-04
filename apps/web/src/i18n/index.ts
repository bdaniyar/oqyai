import type { Language } from "../api/types";
import { kk } from "./kk";
import { ru, type Messages } from "./ru";

const catalogs: Record<Language, Messages> = { ru, kk };

export const languageNames: Record<Language, string> = { ru: "Русский", kk: "Қазақша" };

/**
 * Computed at build time by the Vite KK gate (see review-gate.ts): true only for
 * a complete release approval bound to the current pack and dictionary bytes.
 */
export const kkApproved: boolean = __KK_APPROVED__;
export const kkPilot: boolean = __KK_PILOT__;
/** Reviewer/E2E preview of the unreviewed Kazakh route, clearly labelled as a draft. */
export const kkPreview = import.meta.env.VITE_KK_PREVIEW === "1";

export function availableLanguages(approved = kkApproved, preview = kkPreview): Language[] {
  return approved || preview ? ["ru", "kk"] : ["ru"];
}

/** Languages shown with a "draft, not reviewed" badge. */
export function draftLanguages(approved = kkApproved, preview = kkPreview): Partial<Record<Language, boolean>> {
  return !approved && preview ? { kk: true } : {};
}

export function messages(language: Language = "ru"): Messages {
  return catalogs[language] ?? ru;
}
