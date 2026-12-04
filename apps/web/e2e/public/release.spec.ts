import { expect, test } from "@playwright/test";

import { answer, expectPending, next, reloadOffline } from "../helpers";
import { KK_TASKS, kkApproved, kkState } from "../kk-state";

/**
 * Browser smoke test of a deployed release (E2E_PUBLIC_URL, HTTPS).
 * Creates one demo guest with two attempts in the production database.
 */
test("public release: install, offline reload with hint, reconnect and sync", async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.goto("/", { timeout: 120_000 }); // free tier may be waking up
  await expect(page.getByText("Демо-сервер")).toHaveCount(0);
  expect(await page.evaluate(() => "__oqyaiMock" in window)).toBe(false);
  // Kazakh follows its review state: hidden while pending, with a badge in the pilot.
  const kazakh = page.getByRole("radio", { name: /Қазақша/ });
  if (kkApproved()) {
    await expect(kazakh).toBeVisible();
    await expect(kazakh).not.toContainText("жоба");
    if (kkState() === "pilot_approved") await expect(kazakh).toContainText("Сынақ нұсқасы");
  } else {
    await expect(kazakh).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.getByRole("button", { name: "Начать диагностику" }).click();

  await answer(page, "o-b");
  await expectPending(page, 0);
  await next(page);

  await context.setOffline(true);
  await reloadOffline(page);
  await page.getByRole("button", { name: "Показать подсказку" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await answer(page, "o-a");
  await expectPending(page, 1);
  await reloadOffline(page);
  await expectPending(page, 1);

  await context.setOffline(false);
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Все ответы отправлены");
});

/** Approved state only: the Kazakh route end to end on the deployed release. */
test("public release (Kazakh approved): KK pack, UI, offline reload with hint, reconnect and sync", async ({ page, context, request }) => {
  test.skip(!kkApproved(), "Kazakh is pending release");
  test.setTimeout(180_000);

  const kk = await request.get("/api/v1/demo/pack?language=kk", { timeout: 120_000 });
  expect(kk.status()).toBe(200);
  const pack = (await kk.json()) as { pack_id: string; language: string; tasks: unknown[] };
  expect([pack.pack_id, pack.language, pack.tasks.length]).toEqual(["reading-kk-demo", "kk", KK_TASKS]);

  await page.goto("/", { timeout: 120_000 });
  await page.getByRole("radio", { name: /Қазақша/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("мәтінді түсінуді үйренеміз");
  await page.getByRole("button", { name: "Бастау", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toContainText("Интернетсіз оқуға болады", { timeout: 60_000 });
  if (kkState() === "pilot_approved") await expect(page.getByTestId("kk-pilot-badge")).toHaveText("Сынақ нұсқасы");
  await page.getByRole("button", { name: "Диагностиканы бастау" }).click();
  await expect(page.getByText("Диагностика · 1 / 3")).toBeVisible();

  const kkAnswer = async (option: string) => {
    await page.locator(`input[type=radio][value="${option}"]`).check();
    await page.getByRole("button", { name: "Жауап беру" }).click();
    await expect(page.getByTestId("feedback-result")).toBeVisible();
  };
  await kkAnswer("o-b");
  await expectPending(page, 0);
  await page.getByRole("button", { name: "Әрі қарай" }).click();
  await expect(page.getByTestId("feedback-result")).toHaveCount(0);

  await context.setOffline(true);
  await reloadOffline(page);
  await page.getByRole("button", { name: "Кеңесті көрсету" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await kkAnswer("o-a");
  await expectPending(page, 1);
  await context.setOffline(false);
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Барлық жауап жіберілді");
});

test("public release (Kazakh pending): the Kazakh pack is not published", async ({ request }) => {
  test.skip(kkApproved(), "Kazakh is approved: its pack must be published instead");
  const kk = await request.get("/api/v1/demo/pack?language=kk", { timeout: 120_000 });
  expect(kk.status()).toBe(404);
  expect(await kk.json()).toEqual({ error: { code: "pack_unavailable" } });
});
