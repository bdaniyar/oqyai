import { expect, test } from "@playwright/test";

test("failed precache shows a retryable error instead of endless loading", async ({ page, context }) => {
  // Fail one precached file while the service worker installs.
  let failPrecache = true;
  await context.route("**/manifest.webmanifest", (route) => (failPrecache ? route.abort("failed") : route.continue()));
  await page.goto("/");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Не удалось сохранить приложение для работы без сети", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("offline-ready")).toHaveCount(0);

  failPrecache = false;
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
});
