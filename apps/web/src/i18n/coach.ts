import type { Language } from "../api/types";

const ruCoach = {
  title: "AI-наставник",
  localSource: "Рекомендация для практики",
  aiSource: "AI-рекомендация · Gemini",
  focus: "Навык для практики",
  strongest: "Лучше всего пока получается",
  localReason: "Движок выбрал этот навык для следующего задания из оставшихся.",
  insufficient: "Пока мало ответов, чтобы делать выводы. Продолжай маршрут и попробуй стратегию ниже.",
  beforePractice: "Пройди диагностику, чтобы получить совет по практике.",
  complete: "Маршрут завершён. Эти стратегии пригодятся при чтении новых текстов.",
  demoTitle: "Демо на учебном примере",
  privacy: "Gemini получает только вымышленные данные примера. Твой прогресс остаётся в приложении.",
  profiles: {
    inference_practice: "Пример: вывод из текста",
    information_practice: "Пример: поиск информации",
  },
  profileLabel: "Демонстрационный профиль",
  action: "Получить AI-рекомендацию",
  loading: "Получаем совет от Gemini…",
  offline: "Ты офлайн. Совет для практики доступен выше.",
  unavailable: "Gemini сейчас недоступен. Совет для практики доступен выше.",
};

/** Only the Russian Study Coach copy has been prepared for this release. */
export function coachMessages(language: Language) {
  return language === "ru" ? ruCoach : undefined;
}
