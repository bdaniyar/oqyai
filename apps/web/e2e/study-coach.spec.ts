import { expect, test } from "@playwright/test";

import { answer, localAttempts, next, setupAndStart } from "./helpers";

const endpoint = "**/api/v1/coach/recommendation";

test("shows local and synthetic AI advice separately, validates the request and handles unavailability", async ({ page }) => {
  let count = 0;
  let release = () => {};
  const loading = new Promise<void>((resolve) => { release = resolve; });
  await page.route(endpoint, async (route) => {
    count += 1;
    const request = route.request();
    expect(request.method()).toBe("POST");
    expect(request.headers()["authorization"]).toBeUndefined();
    expect(request.postDataJSON()).toEqual({
      profile_id: count === 1 ? "inference_practice" : "information_practice",
    });
    if (count > 1) {
      await route.fulfill({ status: 503, json: { error: { code: "temporarily_unavailable" } } });
      return;
    }
    await loading;
    await route.fulfill({
      json: {
        profile_id: "inference_practice",
        source: "gemini",
        focus_skill: "inference",
        summary: "Потренируйся делать выводы из текста.",
        reason: "В учебном примере этому навыку помогает дополнительная практика.",
        strategies: ["Собери две подсказки из разных частей текста."],
      },
    });
  });

  await setupAndStart(page);
  await page.goto("/progress");
  const local = page.getByTestId("coach-local");
  const demo = page.getByTestId("coach-demo");
  await expect(local).toContainText("Рекомендация для практики");
  await expect(local).toContainText("Пройди диагностику");
  expect(count).toBe(0);
  const action = page.getByRole("button", { name: "Получить AI-рекомендацию" });
  await action.click();
  try {
    await expect(demo).toContainText("Получаем совет от Gemini");
    await expect(action).toBeDisabled();
  } finally {
    release();
  }
  await expect(demo).toContainText("AI-рекомендация · Gemini");
  await expect(demo).toContainText("Собери две подсказки");
  await expect(local).toContainText("Рекомендация для практики");

  await page.getByLabel("Демонстрационный профиль").selectOption("information_practice");
  await expect(demo).not.toContainText("Собери две подсказки");
  await action.click();
  await expect(demo).toContainText("Gemini сейчас недоступен");
  await expect(demo).not.toContainText("AI-рекомендация · Gemini");
  expect(count).toBe(2);
});

test("offline reload keeps the engine's local recommendation and learning progress", async ({ page, context }) => {
  let calls = 0;
  await page.route(endpoint, async (route) => {
    calls += 1;
    await route.abort();
  });
  await setupAndStart(page);
  for (const option of ["o-b", "o-a", "o-b"]) {
    await answer(page, option);
    await next(page);
  }
  await page.goto("/progress");
  const local = page.getByTestId("coach-local");
  await expect(local).toContainText("Навык для практики");
  await expect(local).toContainText("Пока мало ответов");
  const before = await localAttempts(page);
  expect(before).toHaveLength(3);
  const recommendation = await local.innerText();

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId("coach-demo")).toContainText("Ты офлайн");
  await expect(page.getByRole("button", { name: "Получить AI-рекомендацию" })).toBeDisabled();
  await expect(local).toHaveText(recommendation, { useInnerText: true });
  expect((await localAttempts(page)).map((attempt) => attempt.attempt_id)).toEqual(before.map((attempt) => attempt.attempt_id));
  expect(calls).toBe(0);
});
