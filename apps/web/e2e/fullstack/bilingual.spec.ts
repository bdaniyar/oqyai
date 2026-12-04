import { expect, test, type Page } from "@playwright/test";

import { expectPending, localAttempts, reloadOffline } from "../helpers";
import { KK_TASKS, kkApproved, kkState } from "../kk-state";
import { guestId, lastSequence, serverAttempts, sql } from "./db";

/** Separate guest journals and exact pack versions in the real bilingual release. */
test.skip(!kkApproved(), "Kazakh is not released");

const KK = { start: "Бастау", diag: "Диагностиканы бастау", hint: "Кеңесті көрсету", submit: "Жауап беру" };

async function kkAnswer(page: Page, option: string) {
  await page.locator(`input[type=radio][value="${option}"]`).check();
  await page.getByRole("button", { name: KK.submit }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
}

test("released Kazakh: language choice, KK pack and UI, offline reload, hint and sync into PostgreSQL", async ({ page, context, request }) => {
  const pack = (await (await request.get("/api/v1/demo/pack?language=kk")).json()) as {
    pack_id: string;
    pack_version: number;
    tasks: { phase: string; difficulty: number }[];
  };
  expect(pack).toMatchObject({ pack_id: "reading-kk-demo", pack_version: 1 });
  expect(pack.tasks).toHaveLength(KK_TASKS);
  expect(pack.tasks.filter((task) => task.phase === "diagnostic").map((task) => task.difficulty)).toEqual([2, 2, 2]);

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const kazakh = page.getByRole("radio", { name: /Қазақша/ });
  await expect(page.getByRole("radio", { name: /Русский/ })).toBeVisible();
  await expect(kazakh).not.toContainText("жоба");
  if (kkState() === "pilot_approved") await expect(kazakh).toContainText("Сынақ нұсқасы");
  await kazakh.click();
  await page.reload();
  await expect(page.getByRole("radio", { name: /Қазақша/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: KK.start, exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toContainText("Интернетсіз оқуға болады", { timeout: 40_000 });
  if (kkState() === "pilot_approved") await expect(page.getByTestId("kk-pilot-badge")).toHaveText("Сынақ нұсқасы");
  expect(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)).toBe(true);
  await page.getByRole("button", { name: KK.diag }).click();
  await expect(page.getByText("Диагностика · 1 / 3")).toBeVisible();

  const guest = await guestId(page);
  expect(sql(`SELECT pack_id, pack_version, last_sequence FROM guests WHERE guest_id = '${guest}'`)).toEqual(["reading-kk-demo|1|0"]);

  await kkAnswer(page, "o-b");
  await expectPending(page, 0);
  await page.getByRole("button", { name: "Әрі қарай" }).click();
  await expect(page.getByTestId("feedback-result")).toHaveCount(0);

  await context.setOffline(true);
  await reloadOffline(page);
  await expect(page.getByText("Диагностика · 2 / 3")).toBeVisible();
  await page.getByRole("button", { name: KK.hint }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await kkAnswer(page, "o-a");
  await expect(page.getByText("+1 ұпай, кеңеспен")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Мұндай тапсырмада қалай ойлау керек" })).toBeVisible();
  await expectPending(page, 1);
  await reloadOffline(page);
  await expectPending(page, 1);
  expect(serverAttempts(guest)).toHaveLength(1);

  await context.setOffline(false);
  await expectPending(page, 0);
  const local = await localAttempts(page);
  const rows = serverAttempts(guest);
  expect(rows.map((row) => [row.sequence, row.task_id, row.hint_used])).toEqual([
    [1, "d-01", false],
    [2, "d-02", true],
  ]);
  expect(rows.map((row) => row.attempt_id)).toEqual(local.map((attempt) => attempt.attempt_id));
  expect(lastSequence(guest)).toBe(2);
  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: "Дағдылар бойынша прогресс" })).toBeVisible();
});

test("released Kazakh: RU v2 and KK v1 guests stay on their own packs", async ({ browser, request }) => {
  const response = await request.get("/api/v1/demo/pack?language=ru");
  expect(response.status()).toBe(200);
  const pack = await response.json();
  expect(pack).toMatchObject({ pack_id: "reading-ru-demo", pack_version: 2 });
  expect(pack.tasks).toHaveLength(14);
  async function install(language: "ru" | "kk") {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/");
    if (language === "kk") await page.getByRole("radio", { name: /Қазақша/ }).click();
    await page.getByRole("button", { name: language === "kk" ? KK.start : "Начать", exact: true }).click();
    await expect(page.getByTestId("offline-ready")).toBeVisible({ timeout: 40_000 });
    const guest = await guestId(page);
    await context.close();
    return guest;
  }
  const ru = await install("ru");
  const kk = await install("kk");
  expect(ru).not.toBe(kk);
  expect(sql(`SELECT pack_id, pack_version FROM guests WHERE guest_id = '${ru}'`)).toEqual(["reading-ru-demo|2"]);
  expect(sql(`SELECT pack_id, pack_version FROM guests WHERE guest_id = '${kk}'`)).toEqual(["reading-kk-demo|1"]);
  // The RU pack served by default is unchanged by the Kazakh release.
  expect(sql(`SELECT count(*) FROM pack_versions WHERE pack_id = 'reading-ru-demo'`).map(Number)[0]).toBeGreaterThanOrEqual(1);
});
