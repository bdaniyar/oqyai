import { expect, test, type Page } from "@playwright/test";


/**
 * Screenshots of the redesigned UI at phone and desktop widths.
 * Runs only with CAPTURE=1: `CAPTURE=1 npx playwright test --project evidence`.
 * Optional: LANG_CHOICE=kk to pick the Kazakh route when it is offered.
 */
test.skip(!process.env.CAPTURE, "set CAPTURE=1 to record evidence");

const DIR = process.env.EVIDENCE_DIR ?? "docs/evidence/ui-v2";
const lang = process.env.LANG_CHOICE ?? "ru";

const viewports = [
  { name: "360", viewport: { width: 360, height: 780 }, isMobile: true, full: true },
  { name: "390", viewport: { width: 390, height: 844 }, isMobile: true, full: false },
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false, full: false },
];

const labels = {
  ru: { start: "Начать", diag: "Начать диагностику", hint: "Показать подсказку", submit: "Ответить", practice: "Начать практику", progress: "Прогресс" },
  kk: { start: "Бастау", diag: "Диагностиканы бастау", hint: "Кеңесті көрсету", submit: "Жауап беру", practice: "Жаттығуды бастау", progress: "Прогресс" },
}[lang as "ru" | "kk"];

const nextName = lang === "kk" ? /^(Әрі қарай|Диагностика қорытындысы|Қорытындыға)$/ : /^(Дальше|Итоги диагностики|К итогам)$/;

async function next(page: Page) {
  await page.getByRole("button", { name: nextName }).click();
  await expect(page.getByTestId("feedback-result")).toHaveCount(0);
}

for (const vp of viewports) {
  test.describe(`${lang} ${vp.name}`, () => {
    test.use({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.isMobile });

    test(`screens at ${vp.name}`, async ({ page }) => {
      const shot = (name: string, fullPage = vp.full) => page.screenshot({ path: `${DIR}/${lang}-${vp.name}-${name}.jpg`, fullPage, quality: 60 });
      // Freeze entrance animations so screenshots show the final state.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      if (lang !== "ru") await page.getByRole("radio", { name: /Қазақша/ }).click();
      await shot("01-welcome", true);
      await page.getByRole("button", { name: labels.start, exact: true }).click();
      await expect(page.getByTestId("offline-ready")).toBeVisible();
      await shot("02-ready");
      await page.getByRole("button", { name: labels.diag }).click();
      await page.getByRole("button", { name: labels.hint }).click();
      await page.locator("input[type=radio]").nth(1).check();
      await shot("03-task-hint", true);
      await page.getByRole("button", { name: labels.submit }).click();
      await expect(page.getByTestId("feedback-result")).toBeVisible();
      await shot("04-feedback-correct", true);
      await next(page);
      await answerWrong(page);
      await shot("05-feedback-incorrect", true);
      await next(page);
      await answerFirst(page);
      await next(page);
      await shot("06-summary", true);
      await page.getByRole("button", { name: labels.practice }).click();
      await expect(page.getByTestId("why-task")).toBeVisible();
      await shot("07-practice-task", true);
      await page.getByRole("button", { name: labels.progress }).click();
      await shot("08-progress", true);
    });
  });
}

async function answerWrong(page: Page) {
  // Option D is not the key of the second diagnostic task in either pack.
  await page.locator("input[type=radio]").nth(3).check();
  await page.getByRole("button", { name: labels.submit }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
}

async function answerFirst(page: Page) {
  await page.locator("input[type=radio]").nth(2).check();
  await page.getByRole("button", { name: labels.submit }).click();
  await expect(page.getByTestId("feedback-result")).toBeVisible();
}

