import { expect, test, type BrowserContext } from "@playwright/test";

import demoPack from "../../../contracts/fixtures/packs/reading-ru-demo.v1.json" with { type: "json" };
import { MockServer, type MockFault } from "../src/api/mock-server";
import type { Pack } from "../src/api/types";
import { answer, expectPending, localAttempts, next, reloadOffline } from "./helpers";

/**
 * VITE_API_MODE=real build. Same-origin /api requests are answered by
 * Playwright route interception backed by the contract mock server, so the
 * real fetch transport, auth header and error mapping are exercised.
 */
async function interceptApi(context: BrowserContext) {
  const server = new MockServer({ packs: [demoPack as Pack] });
  const seen: { path: string; authorization?: string; cacheControl?: string }[] = [];
  const net = { offline: false, down: false };
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (net.offline || net.down) return route.abort("internetdisconnected");
    const response = server.handle({
      method: request.method() as "GET" | "POST",
      path: url.pathname + url.search,
      headers: request.headers(),
      body: request.postData() ?? undefined,
    });
    seen.push({ path: url.pathname, authorization: request.headers().authorization });
    if (response.unreachable) return route.abort("failed");
    if (response.lost) return route.abort("connectionreset");
    return route.fulfill({
      status: response.status,
      headers: { "Content-Type": "application/json", ...response.headers },
      body: JSON.stringify(response.body),
    });
  });
  return {
    server,
    seen,
    net,
    fault: (...faults: MockFault[]) => server.enqueueFault(...faults),
    async setOffline(offline: boolean) {
      net.offline = offline;
      await context.setOffline(offline);
    },
  };
}

test("real transport: no mock fallback, bearer auth, offline reload and lost reply", async ({ page, context }) => {
  const api = await interceptApi(context);

  // Backend down at first visit: the real build shows an error, never mock data.
  api.net.down = true;
  await page.goto("/");
  await expect(page.getByText("Демо-сервер")).toHaveCount(0);
  expect(await page.evaluate(() => "__oqyaiMock" in window)).toBe(false);
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Нет соединения");

  api.net.down = false;
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByTestId("offline-ready")).toBeVisible();
  await page.getByRole("button", { name: "Начать диагностику" }).click();
  const guest = api.server.snapshot().guests[0]!;

  await answer(page, "o-b");
  await expectPending(page, 0);
  const syncCall = api.seen.find((call) => call.path === "/api/v1/sync")!;
  expect(syncCall.authorization).toBe(`Bearer ${guest.token}`);
  await next(page);

  await api.setOffline(true);
  await reloadOffline(page);
  await expect(page.getByText("Диагностика · 2 из 3")).toBeVisible();
  await answer(page, "o-a");
  await expectPending(page, 1);

  // Reply lost after the server commit, then the online event retries.
  api.fault("lose_receipt");
  await api.setOffline(false);
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "retry_wait");
  expect(api.server.snapshot().guests[0]!.attempts).toHaveLength(2);
  await page.getByRole("button", { name: "Отправить сейчас" }).click();
  await expectPending(page, 0);

  const local = await localAttempts(page);
  expect(api.server.snapshot().guests[0]!.attempts.map((a) => a.attempt_id)).toEqual(local.map((a) => a.attempt_id));
  expect(api.server.snapshot().guests).toHaveLength(1);

  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const key of await caches.keys()) {
      for (const request of await (await caches.open(key)).keys()) urls.push(new URL(request.url).pathname);
    }
    return urls;
  });
  expect(cached.some((url) => url.startsWith("/api/"))).toBe(false);
});

test("real transport: 401 stops sync and keeps the queue", async ({ page, context }) => {
  const api = await interceptApi(context);
  await page.goto("/");
  await page.getByRole("button", { name: "Начать", exact: true }).click();
  await page.getByRole("button", { name: "Начать диагностику" }).click();
  api.server.expireGuests();
  await answer(page, "o-b");
  await expect(page.getByTestId("sync-bar")).toHaveAttribute("data-phase", "blocked");
  await expectPending(page, 1);
  expect(api.server.snapshot().guests).toHaveLength(1);
});
