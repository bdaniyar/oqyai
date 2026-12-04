import { expect, test, type Page } from "@playwright/test";

import type { MockServerState } from "../src/api/mock-server";
import { kkApproved } from "./kk-state";
import { expectPending, localAttempts, reloadOffline } from "./helpers";

/** Covers Kazakh in the preview build with its current release mark. */
const mockState = (page: Page) =>
  page.evaluate(() => (window as unknown as { __oqyaiMock: { state(): MockServerState } }).__oqyaiMock.state());

async function answer(page: Page, optionId: string) {
  await page.locator(`input[type=radio][value="${optionId}"]`).check();
  await page.getByRole("button", { name: "Жауап беру" }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
}

async function next(page: Page) {
  await page.getByRole("button", { name: /^(Әрі қарай|Диагностика қорытындысы|Қорытындыға)$/ }).click();
  await expect(page.getByTestId("feedback-result")).toHaveCount(0);
}

test("Kazakh route: choice before guest, KK pack and UI, offline reload, hint and sync", async ({ page, context }) => {
  await page.goto("/");
  const kazakh = page.getByRole("radio", { name: /Қазақша/ });
  if (kkApproved()) await expect(kazakh).not.toContainText("жоба");
  else await expect(kazakh).toContainText("жоба, тексерілмеген");
  await kazakh.click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("мәтінді түсінуді үйренеміз");

  // The pre-install choice survives a reload.
  await page.reload();
  await expect(page.getByRole("radio", { name: /Қазақша/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("html")).toHaveAttribute("lang", "kk");

  await page.getByRole("button", { name: "Бастау", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toContainText("Интернетсіз оқуға болады");
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Диагностиканы бастау" }).click();
  await expect(page.getByText("Диагностика · 1 / 3")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Кітап алмасу апталығы" })).toBeVisible();

  await answer(page, "o-b");
  await expect(page.getByRole("heading", { name: "Дұрыс!" })).toBeVisible();
  await expectPending(page, 0);
  await next(page);

  // Offline: the service worker serves the shell, the language stays Kazakh.
  await context.setOffline(true);
  await reloadOffline(page);
  await expect(page.getByText("Диагностика · 2 / 3")).toBeVisible();
  await page.getByRole("button", { name: "Кеңесті көрсету" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await answer(page, "o-a");
  await expect(page.getByText("+1 ұпай, кеңеспен")).toBeVisible();
  await expect(page.getByTestId("sync-bar")).toContainText("Желі жоқ");
  await expectPending(page, 1);

  await context.setOffline(false);
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Барлық жауап жіберілді");

  // One guest, bound to the Kazakh pack; journal and server agree.
  const state = await mockState(page);
  expect(state.guests).toHaveLength(1);
  expect(state.guests[0]!.pack_id).toBe("reading-kk-demo");
  const local = await localAttempts(page);
  expect(local.map((attempt) => [attempt.task_id, attempt.hint_used, attempt.status])).toEqual([
    ["d-01", false, "synced"],
    ["d-02", true, "synced"],
  ]);
  expect(state.guests[0]!.attempts.every((attempt) => attempt.pack_id === "reading-kk-demo")).toBe(true);

  // After setup the language is fixed to the installed pack: no switcher, no reset.
  await page.goto("/");
  await expect(page).toHaveURL(/\/learn$/);
  await expect(page.getByRole("radio", { name: /Русский/ })).toHaveCount(0);
});

test("Kazakh progress screen and full KK diagnostic summary", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("radio", { name: /Қазақша/ }).click();
  await page.getByRole("button", { name: "Бастау", exact: true }).click();
  await page.getByRole("button", { name: "Диагностиканы бастау" }).click();
  for (const option of ["o-b", "o-d", "o-c"]) {
    await answer(page, option);
    await next(page);
  }
  await expect(page.getByRole("heading", { name: "Диагностика қорытындысы" })).toBeVisible();
  await expect(page.getByTestId("focus-skill")).toContainText("Негізгі ой");
  await page.getByRole("button", { name: "Жаттығуды бастау" }).click();
  await expect(page.getByTestId("why-task")).toContainText("«Негізгі ой» дағдысы таңдалды");
  await page.getByRole("button", { name: "Прогресс" }).click();
  await expect(page.getByRole("heading", { name: "Дағдылар бойынша прогресс" })).toBeVisible();
});
