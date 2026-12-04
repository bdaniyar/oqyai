import { expect, test, type Page } from "@playwright/test";

import type { MockFault, MockServerState } from "../src/api/mock-server";
import { kkApproved, kkState } from "./kk-state";
import { answer, expectPending, localAttempts, next, reloadOffline, setupAndStart } from "./helpers";

type MockWindow = { __oqyaiMock: { state(): MockServerState; enqueueFault(...f: MockFault[]): void; expireGuests(): void } };

const mockState = (page: Page) => page.evaluate(() => (window as unknown as MockWindow).__oqyaiMock.state());
const enqueue = (page: Page, ...faults: MockFault[]) =>
  page.evaluate((list) => (window as unknown as MockWindow).__oqyaiMock.enqueueFault(...list), faults);
const serverSequences = async (page: Page) => (await mockState(page)).guests[0]?.attempts.map((a) => a.sequence) ?? [];
const syncRequests = async (page: Page) => (await mockState(page)).requests.filter((r) => r.path === "/api/v1/sync");

test("offline journey: reload without network, hint retained, queue synced once on reconnect", async ({ page, context }) => {
  await setupAndStart(page);
  await expect(page.getByText("Диагностика · 1 из 3")).toBeVisible();

  // Online answer is confirmed by the server.
  await answer(page, "o-b");
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Все ответы отправлены");
  expect(await serverSequences(page)).toEqual([1]);
  await next(page);

  // Network off: the real service worker serves the shell on reload.
  await context.setOffline(true);
  await reloadOffline(page);
  await expect(page.getByText("Диагностика · 2 из 3")).toBeVisible();
  await page.getByRole("button", { name: "Показать подсказку" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();

  // Hint survives an offline reload and counts as hint_used.
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await answer(page, "o-a");
  await expect(page.getByText("+1 балл, с подсказкой")).toBeVisible();
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "offline");
  await expectPending(page, 1);

  // Feedback and queue survive another offline reload.
  await reloadOffline(page);
  await expect(page.getByText("+1 балл, с подсказкой")).toBeVisible();
  await expectPending(page, 1);
  await next(page);

  await answer(page, "o-c");
  await next(page);
  await expect(page.getByRole("heading", { name: "Итоги диагностики" })).toBeVisible();
  // d-02 was solved with a hint (1 of 2 points), so main_idea is now the weakest skill.
  await expect(page.getByTestId("focus-skill")).toContainText("Главная мысль");
  await page.getByRole("button", { name: "Начать практику" }).click();
  // Levels 1 and 3 are equally far from level 2: the easier task p-mi-01 comes first.
  await expect(page.getByText(/Практика · Главная мысль · уровень 1/)).toBeVisible();
  await answer(page, "o-c");
  await next(page);

  // App route and progress route both open offline.
  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: "Прогресс по навыкам" })).toBeVisible();
  await page.goto("/learn");
  await expect(page.getByText(/Практика · /)).toBeVisible();

  let local = await localAttempts(page);
  expect(local.map((a) => [a.sequence, a.task_id, a.hint_used, a.status])).toEqual([
    [1, "d-01", false, "synced"],
    [2, "d-02", true, "pending"],
    [3, "d-03", false, "pending"],
    [4, "p-mi-01", false, "pending"],
  ]);
  expect(await serverSequences(page)).toEqual([1]);

  // Reconnect: the online event flushes the queue in order.
  await context.setOffline(false);
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Все ответы отправлены");
  local = await localAttempts(page);
  expect(local.every((a) => a.status === "synced")).toBe(true);
  const state = await mockState(page);
  expect(state.guests).toHaveLength(1);
  expect(state.guests[0]!.attempts.map((a) => a.attempt_id)).toEqual(local.map((a) => a.attempt_id));
  expect(state.guests[0]!.attempts.map((a) => a.hint_used)).toEqual([false, true, false, false]);
});

test("lost ACK: retry repeats the same request, server stores one row per attempt", async ({ page }) => {
  await setupAndStart(page);
  await enqueue(page, "lose_receipt");
  await answer(page, "o-b");

  // Server committed, but the reply was lost: the attempt stays pending.
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "retry_wait");
  await expectPending(page, 1);
  expect(await serverSequences(page)).toEqual([1]);

  // Reload keeps the queue; the start-up flush repeats the same event.
  await page.reload();
  await expectPending(page, 0);
  const local = await localAttempts(page);
  expect(local).toHaveLength(1);
  const state = await mockState(page);
  expect(state.guests[0]!.attempts.map((a) => a.attempt_id)).toEqual([local[0]!.attempt_id]);
  expect((await syncRequests(page)).map((r) => [r.status, r.events])).toEqual([
    [0, 1],
    [200, 1],
  ]);
  expect(await page.evaluate(() => indexedDB.databases().then((dbs) => dbs.length))).toBeGreaterThan(0);
});

test("incomplete ACK keeps the whole batch until a full receipt; manual retry", async ({ page, context }) => {
  await setupAndStart(page);
  await context.setOffline(true);
  await answer(page, "o-b");
  await next(page);
  await answer(page, "o-a");
  await expectPending(page, 2);

  await enqueue(page, "incomplete_ack", "network_before");
  await context.setOffline(false);
  // First request: committed but ACK misses one ID -> nothing marked synced.
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "retry_wait");
  await expectPending(page, 2);
  expect(await serverSequences(page)).toEqual([1, 2]);

  // Manual retry: second request fails before reaching the server, third succeeds with duplicates.
  await page.getByRole("button", { name: "Отправить сейчас" }).click();
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "retry_wait");
  await page.getByRole("button", { name: "Отправить сейчас" }).click();
  await expectPending(page, 0);
  expect(await serverSequences(page)).toEqual([1, 2]);
  expect((await syncRequests(page)).map((r) => [r.status, r.events])).toEqual([
    [200, 2],
    [0, 2],
    [200, 2],
  ]);
});

test("rejected guest token stops sync, keeps the queue and never creates a new guest", async ({ page }) => {
  await setupAndStart(page);
  await page.evaluate(() => (window as unknown as MockWindow).__oqyaiMock.expireGuests());
  await answer(page, "o-b");
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "blocked");
  await expect(page.getByTestId("sync-bar")).toContainText("отправка остановлена");
  await expectPending(page, 1);

  await page.reload();
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "blocked");
  await expectPending(page, 1);
  // Learning continues locally.
  await next(page);
  await answer(page, "o-a");
  await expectPending(page, 2);
  const state = await mockState(page);
  expect(state.guests).toHaveLength(1);
  expect(state.guests[0]!.attempts).toHaveLength(0);
  expect((await syncRequests(page)).length).toBe(1);
});

test("locally expired guest: no sync requests, attempts preserved", async ({ page }) => {
  await setupAndStart(page);
  await answer(page, "o-b");
  await expectPending(page, 0);
  await next(page);
  const before = (await syncRequests(page)).length;

  await page.clock.setFixedTime(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
  await page.reload();
  await answer(page, "o-a");
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "expired");
  await expect(page.getByTestId("sync-bar")).toContainText("Гостевая сессия истекла");
  await expectPending(page, 1);
  expect((await syncRequests(page)).length).toBe(before);
  expect((await mockState(page)).guests).toHaveLength(1);
});

test("double submit and a second tab cannot create duplicate attempts", async ({ page, context }) => {
  await setupAndStart(page);
  const second = await context.newPage();
  await second.goto("/learn");
  await expect(second.getByText("Диагностика · 1 из 3")).toBeVisible();

  await page.locator('input[type=radio][value="o-b"]').check();
  await second.locator('input[type=radio][value="o-a"]').check();
  const firstSubmit = await page.getByRole("button", { name: "Ответить" }).elementHandle();
  const secondSubmit = await second.getByRole("button", { name: "Ответить" }).elementHandle();
  expect(firstSubmit).not.toBeNull();
  expect(secondSubmit).not.toBeNull();
  // Retain both targets: a winning write can replace the other tab's button
  // before Playwright's actionability checks finish.
  await Promise.all([
    firstSubmit!.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    }),
    secondSubmit!.evaluate((button) => (button as HTMLButtonElement).click()),
  ]);
  await expect(page.getByTestId("feedback-result")).toBeVisible();
  await expect(second.getByTestId("feedback-result")).toBeVisible();
  const local = await localAttempts(page);
  expect(local).toHaveLength(1);
  expect(local[0]!.sequence).toBe(1);
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-pending", "0");
  await expect.poll(() => serverSequences(page)).toEqual([1]);
  await second.close();
});

test("full route reaches the final screen with an upshift", async ({ page }) => {
  await setupAndStart(page);
  for (const option of ["o-b", "o-a", "o-c"]) {
    await answer(page, option);
    await next(page);
  }
  await page.getByRole("button", { name: "Начать практику" }).click();
  await answer(page, "o-a"); // p-li-01
  await next(page);
  await answer(page, "o-c"); // p-li-02 -> level 3
  await expect(page.getByTestId("level-change")).toContainText("уровень повышен до 3");
  await next(page);
  for (const option of ["o-d", "o-b", "o-c", "o-d", "o-b"]) {
    await answer(page, option);
    await next(page);
  }
  await expect(page.getByTestId("final-screen")).toBeVisible();
  await expectPending(page, 0);
  expect(await serverSequences(page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // The service worker never stored API traffic.
  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const key of await caches.keys()) {
      for (const request of await (await caches.open(key)).keys()) urls.push(new URL(request.url).pathname);
    }
    return urls;
  });
  expect(cached).toContain("/index.html");
  expect(cached.some((url) => url.startsWith("/api/"))).toBe(false);
});

test("Kazakh language choice follows its release and pilot state", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const kazakh = page.getByRole("radio", { name: /Қазақша/ });
  if (kkApproved()) {
    await expect(kazakh).toBeVisible();
    await expect(kazakh).not.toContainText("жоба");
    if (kkState() === "pilot_approved") await expect(kazakh).toContainText("Сынақ нұсқасы");
  } else {
    await expect(kazakh).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  }
});
