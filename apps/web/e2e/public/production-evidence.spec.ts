import { mkdirSync, writeFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { answer, expectPending, next } from "../helpers";

/**
 * Production screenshots and a bounded AI Coach check on the deployed release.
 *   CAPTURE=1 E2E_PUBLIC_URL=https://… npx playwright test e2e/public/production-evidence.spec.ts --project public
 *
 * Creates ONE demo guest with four attempts. Sends at most TWO Gemini requests
 * (one per demo profile); any further /coach/ request is aborted client-side.
 */
test.skip(!process.env.CAPTURE, "set CAPTURE=1 to record production evidence");
test.use({ viewport: { width: 1280, height: 860 }, isMobile: false, hasTouch: false });

const DIR = process.env.EVIDENCE_DIR ?? "docs/evidence/production";
const MAX_COACH_REQUESTS = 2;

async function shot(page: Page, name: string, fullPage = true) {
  await page.screenshot({ path: `${DIR}/${name}.jpg`, fullPage, quality: 60 });
}

test("production screenshots and bounded AI Coach demo", async ({ page }) => {
  test.setTimeout(240_000);
  mkdirSync(DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });

  let coachRequests = 0;
  const coachResults: Record<string, unknown>[] = [];
  await page.route("**/api/v1/coach/**", (route) => {
    if (coachRequests >= MAX_COACH_REQUESTS) return route.abort("blockedbyclient");
    coachRequests += 1;
    return route.continue();
  });
  page.on("response", async (response) => {
    if (!response.url().includes("/api/v1/coach/")) return;
    const entry: Record<string, unknown> = { status: response.status(), cache_control: response.headers()["cache-control"] ?? null };
    try {
      const body = (await response.json()) as Record<string, unknown>;
      entry.source = body.source ?? null;
      entry.profile_id = body.profile_id ?? null;
      entry.focus_skill = body.focus_skill ?? null;
      entry.error_code = (body.error as { code?: string } | undefined)?.code ?? null;
      entry.strategies = Array.isArray(body.strategies) ? body.strategies.length : null;
    } catch {
      entry.body = "unreadable";
    }
    coachResults.push(entry);
  });

  await page.goto("/", { timeout: 120_000 });
  await shot(page, "desktop-01-welcome");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible({ timeout: 60_000 });
  await shot(page, "desktop-02-offline-ready");
  await page.getByRole("button", { name: "Начать диагностику" }).click();

  await page.getByRole("button", { name: "Показать подсказку" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await shot(page, "desktop-03-task-hint");
  await answer(page, "o-b");
  await shot(page, "desktop-04-feedback");
  await next(page);
  await answer(page, "o-a");
  await next(page);
  await answer(page, "o-c");
  await next(page);
  await shot(page, "desktop-05-summary");
  await page.getByRole("button", { name: "Начать практику" }).click();
  await expect(page.getByTestId("why-task")).toBeVisible();
  await shot(page, "desktop-06-practice");
  await page.getByRole("button", { name: "Прогресс" }).click();
  await expect(page.getByTestId("coach-local")).toBeVisible();
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Все ответы отправлены");
  await shot(page, "desktop-07-progress-local-coach");

  // Same session at phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "mobile-390-07-progress-local-coach");

  // AI Coach demo: one request per profile, no more.
  const profile = page.getByLabel("Демонстрационный профиль");
  const demo = page.getByTestId("coach-demo");
  const settled = /AI-рекомендация · Gemini|Gemini сейчас недоступен/;
  for (const [id, label] of [
    ["inference_practice", "desktop-08-coach-inference"],
    ["information_practice", "desktop-09-coach-information"],
  ] as const) {
    await page.setViewportSize({ width: 1280, height: 860 });
    await profile.selectOption(id);
    await page.getByRole("button", { name: "Получить AI-рекомендацию" }).click();
    await expect(demo).toContainText(settled, { timeout: 45_000 });
    await shot(page, label);
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, label.replace("desktop", "mobile-390"));
  }

  expect(coachRequests).toBeLessThanOrEqual(MAX_COACH_REQUESTS);
  writeFileSync(
    `${DIR}/production-check.json`,
    JSON.stringify({ checked_at: new Date().toISOString(), coach_requests_sent: coachRequests, coach_responses: coachResults }, null, 2) + "\n",
  );
});
