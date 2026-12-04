import { expect, test } from "@playwright/test";

import { answer, next, reloadOffline } from "./helpers";

/**
 * Captures screenshots and a recording of the real UI and offline flow for
 * review. Runs only with CAPTURE=1: `CAPTURE=1 npx playwright test --project evidence`.
 */
test.skip(!process.env.CAPTURE, "set CAPTURE=1 to record evidence");
test.use({ video: { mode: "on", size: { width: 412, height: 915 } } });

const out = (name: string) => `docs/evidence/${name}.png`;

test("record the student journey with an offline reload", async ({ page, context }) => {
  await page.goto("/");
  await page.screenshot({ path: out("01-welcome") });
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible();
  await page.screenshot({ path: out("02-offline-ready") });
  await page.getByRole("button", { name: "Начать диагностику" }).click();
  await page.screenshot({ path: out("03-diagnostic-task"), fullPage: true });
  await answer(page, "o-b");
  await next(page);

  await context.setOffline(true);
  await reloadOffline(page);
  await page.getByRole("button", { name: "Показать подсказку" }).click();
  await page.locator('input[type=radio][value="o-a"]').check();
  await page.screenshot({ path: out("04-offline-hint") });
  await page.getByRole("button", { name: "Ответить" }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
  await page.screenshot({ path: out("05-feedback-evidence"), fullPage: true });
  await next(page);
  await answer(page, "o-b");
  await next(page);
  await page.screenshot({ path: out("06-diagnostic-summary"), fullPage: true });
  await page.getByRole("button", { name: "Начать практику" }).click();
  await answer(page, "o-c");
  await next(page);
  await reloadOffline(page);
  await page.screenshot({ path: out("07-practice-offline-after-reload"), fullPage: true });
  await page.getByRole("button", { name: "Прогресс" }).click();
  await page.screenshot({ path: out("08-progress"), fullPage: true });

  await context.setOffline(false);
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-pending", "0");
  await page.screenshot({ path: out("09-synced"), fullPage: true });
});
