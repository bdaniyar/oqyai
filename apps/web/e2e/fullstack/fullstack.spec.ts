import { expect, test, type Page } from "@playwright/test";

import { answer, expectPending, localAttempts, next, reloadOffline } from "../helpers";
import { KK_TASKS, kkApproved } from "../kk-state";
import { guestId, lastSequence, serverAttempts, sql } from "./db";

/**
 * Real full stack: FastAPI + PostgreSQL + the real-mode production PWA on one
 * origin. Every scenario checks the database, not only the UI.
 */
async function setup(page: Page, { navigate = true } = {}) {
  if (navigate) await page.goto("/");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible({ timeout: 40_000 }); // cold first install in CI
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.getByRole("button", { name: "Начать диагностику" }).click();
  return guestId(page);
}

test("real stack: guest, pack, offline reloads, hint, reconnect and exactly one row per attempt", async ({ page, context }) => {
  // Real mode: no mock badge, no mock control surface.
  await page.goto("/");
  await expect(page.getByText("Демо-сервер")).toHaveCount(0);
  expect(await page.evaluate(() => "__oqyaiMock" in window)).toBe(false);

  const guest = await setup(page, { navigate: false });
  const row = sql(`SELECT pack_id, pack_version, last_sequence FROM guests WHERE guest_id = '${guest}'`);
  expect(row).toEqual(["reading-ru-demo|2|0"]);

  await answer(page, "o-b");
  await expectPending(page, 0);
  await expect(page.getByTestId("sync-bar")).toContainText("Все ответы отправлены");
  expect(serverAttempts(guest).map((a) => a.task_id)).toEqual(["d-01"]);
  await next(page);

  // Network off: the service worker serves the shell; the hint survives a reload.
  await context.setOffline(true);
  await reloadOffline(page);
  await page.getByRole("button", { name: "Показать подсказку" }).click();
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await reloadOffline(page);
  await expect(page.getByTestId("hint-text")).toBeVisible();
  await answer(page, "o-a");
  await expect(page.getByText("+1 балл, с подсказкой")).toBeVisible();
  await expectPending(page, 1);
  await reloadOffline(page);
  await expectPending(page, 1);
  expect(serverAttempts(guest)).toHaveLength(1);

  // Reconnect: the queue is sent once and matches the local journal exactly.
  await context.setOffline(false);
  await expectPending(page, 0);
  const local = await localAttempts(page);
  const server = serverAttempts(guest);
  expect(server.map((a) => [a.sequence, a.task_id, a.hint_used])).toEqual([
    [1, "d-01", false],
    [2, "d-02", true],
  ]);
  expect(server.map((a) => a.attempt_id)).toEqual(local.map((a) => a.attempt_id));
  expect(lastSequence(guest)).toBe(2);
  expect(sql(`SELECT count(*) FROM guests`).map(Number)[0]).toBeGreaterThanOrEqual(1);

  await page.goto("/progress");
  await expect(page.getByRole("heading", { name: "AI-наставник" })).toBeVisible();
  await expect(page.getByTestId("coach-local")).toContainText("Рекомендация для практики");
  await expect(page.getByTestId("coach-local")).toContainText("Пройди диагностику");
  await page.getByRole("button", { name: "Получить AI-рекомендацию" }).click();
  await expect(page.getByTestId("coach-demo")).toContainText("Gemini сейчас недоступен");
  await expect(page.getByTestId("coach-local")).toContainText("Рекомендация для практики");
});

test("real stack: reply dropped after commit, exact retry is a duplicate with no new row", async ({ page }) => {
  const guest = await setup(page);
  const acks: string[] = [];
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/v1/sync") && response.status() === 200) {
      const body = (await response.json()) as { acknowledgements: { status: string }[] };
      acks.push(...body.acknowledgements.map((ack) => ack.status));
    }
  });

  // The request reaches FastAPI and commits; the browser never sees the reply.
  let dropped = false;
  await page.route("**/api/v1/sync", async (route) => {
    if (dropped) return route.continue();
    dropped = true;
    await route.fetch();
    await route.abort("connectionreset");
  });

  await answer(page, "o-b");
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "retry_wait");
  await expectPending(page, 1);
  expect(serverAttempts(guest)).toHaveLength(1); // committed despite the lost reply

  await page.getByRole("button", { name: "Отправить сейчас" }).click();
  await expectPending(page, 0);
  expect(acks).toEqual(["duplicate"]);
  const server = serverAttempts(guest);
  expect(server).toHaveLength(1);
  expect(server[0]!.attempt_id).toBe((await localAttempts(page))[0]!.attempt_id);
  expect(lastSequence(guest)).toBe(1);
});

test("real stack: full route, final screen and server projection equal to the client engine", async ({ page }) => {
  const guest = await setup(page);
  for (const option of ["o-b", "o-a", "o-c"]) {
    await answer(page, option);
    await next(page);
  }
  await page.getByRole("button", { name: "Начать практику" }).click();
  for (const option of ["o-a", "o-c", "o-d", "o-b", "o-c", "o-d", "o-b", "o-d", "o-a", "o-c", "o-b"]) {
    await answer(page, option);
    await next(page);
  }
  await expect(page.getByTestId("final-screen")).toBeVisible();
  await expectPending(page, 0);

  const server = serverAttempts(guest);
  expect(server.map((a) => a.sequence)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));
  expect(new Set(server.map((a) => a.attempt_id)).size).toBe(14);
  expect(lastSequence(guest)).toBe(14);

  // Server-side adaptive projection matches the browser's engine state.
  const clientSkills = await page.evaluate(
    () =>
      new Promise<Record<string, { e: number; n: number; level: number }>>((resolve, reject) => {
        const request = indexedDB.open("oqyai");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction("learner").objectStore("learner").get("current");
          get.onsuccess = () => resolve(get.result.engine.skills);
        };
      }),
  );
  const serverSkills = Object.fromEntries(
    sql(`SELECT skill, e, n, level FROM skill_progress WHERE guest_id = '${guest}'`).map((line) => {
      const [skill, e, n, level] = line.split("|");
      return [skill, { e: Number(e), n: Number(n), level: Number(level) }];
    }),
  );
  for (const [skill, state] of Object.entries(clientSkills)) {
    expect(serverSkills[skill], skill).toEqual({ e: state.e, n: state.n, level: state.level });
  }
});

test("real stack: startup failure is retryable and the SPA fallback is strict", async ({ page, request }) => {
  // API unreachable during the first visit: error + retry, never mock data.
  let down = true;
  await page.route("**/api/v1/**", (route) => (down ? route.abort("internetdisconnected") : route.continue()));
  await page.goto("/");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Нет соединения");
  down = false;
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible();

  // Deep links render the shell; missing assets and unknown API paths never become HTML.
  for (const path of ["/learn", "/progress"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/html");
    expect(response.headers()["cache-control"]).toBe("no-cache");
  }
  for (const path of ["/assets/missing-123.js", "/api/v1/missing", "/learn/deeper"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    expect(response.headers()["content-type"]).not.toContain("text/html");
  }
  expect((await request.get("/sw.js")).headers()["cache-control"]).toBe("no-cache");
  const guestResponse = await request.post("/api/v1/guest", { data: { pack_id: "reading-ru-demo", pack_version: 2 } });
  expect(guestResponse.status()).toBe(201);
  expect(guestResponse.headers()["cache-control"]).toBe("no-store");
  // Kazakh is published only after a complete human review (state-aware, never both).
  const kk = await request.get("/api/v1/demo/pack?language=kk");
  if (kkApproved()) {
    expect(kk.status()).toBe(200);
    expect(((await kk.json()) as { tasks: unknown[] }).tasks).toHaveLength(KK_TASKS);
  } else {
    expect(kk.status()).toBe(404);
  }
});
