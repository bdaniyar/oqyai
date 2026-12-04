import { createContext, useContext, type ReactNode } from "react";

import type { Language } from "../api/types";
import { messages } from "./index";
import type { Messages } from "./ru";

const LanguageContext = createContext<Language>("ru");

/** Interface language for the subtree; the learner's pack language once installed. */
export function I18nProvider({ language, children }: { language: Language; children: ReactNode }) {
  return <LanguageContext.Provider value={language}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): Language {
  return useContext(LanguageContext);
}

export function useT(): Messages {
  return messages(useLanguage());
}
