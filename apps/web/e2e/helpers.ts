import { expect, type Page } from "@playwright/test";

export interface LocalAttempt {
  attempt_id: string;
  sequence: number;
  task_id: string;
  hint_used: boolean;
  status: "pending" | "synced";
}

/** Reads the attempts journal straight from IndexedDB (no app code involved). */
export async function localAttempts(page: Page): Promise<LocalAttempt[]> {
  return page.evaluate(
    () =>
      new Promise<LocalAttempt[]>((resolve, reject) => {
        const request = indexedDB.open("oqyai");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("attempts")) {
            db.close();
            resolve([]);
            return;
          }
          const all = db.transaction("attempts").objectStore("attempts").getAll();
          all.onsuccess = () => {
            db.close();
            resolve((all.result as LocalAttempt[]).sort((a, b) => a.sequence - b.sequence));
          };
          all.onerror = () => reject(all.error);
        };
      }),
  );
}

export async function answer(page: Page, optionId: string) {
  await page.locator(`input[type=radio][value="${optionId}"]`).check();
  await page.getByRole("button", { name: "Ответить" }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
}

export async function next(page: Page) {
  await page.getByRole("button", { name: /^(Дальше|Итоги диагностики|К итогам)$/ }).click();
  // Wait until the dismissal is committed and the next screen is shown.
  await expect(page.getByTestId("feedback-result")).toHaveCount(0);
}

export async function setupAndStart(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible();
  // Offline readiness means a service worker controls the page.
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page).toHaveURL(/\/learn$/);
  await page.getByRole("button", { name: "Начать диагностику" }).click();
}

export async function expectPending(page: Page, pending: number) {
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-pending", String(pending));
}

export async function reloadOffline(page: Page) {
  await page.reload();
  await expect(page.getByTestId("sync-bar")).toBeVisible();
}
