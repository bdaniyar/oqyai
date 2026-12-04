import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";

/**
 * Default (`npm run e2e`): production builds with the backend switched off.
 * - "mock": VITE_API_MODE=mock, server state in localStorage survives reloads.
 * - "real": VITE_API_MODE=real HTTP transport; /api is answered by Playwright
 *   route interception backed by the same contract mock server.
 *
 * Full stack (`npm run e2e:fullstack`, E2E_FULLSTACK=1): real FastAPI + PostgreSQL
 * serving the real-mode PWA on one origin; tests assert database rows.
 */
const fullstack = process.env.E2E_FULLSTACK === "1";
/** Deployed release smoke test: E2E_PUBLIC_URL=https://… npx playwright test --project public */
const publicUrl = process.env.E2E_PUBLIC_URL;
if (fullstack) {
  // Evaluated once in the runner; workers inherit the environment.
  process.env.E2E_DB_NAME ??= `oqyai_e2e_${Date.now()}`;
  process.env.E2E_ADMIN_DATABASE_URL ??= "postgresql://oqyai:oqyai@127.0.0.1:55432/postgres";
}
const FULLSTACK_PORT = Number(process.env.E2E_PORT ?? 4176);

const fullstackConfig: Pick<PlaywrightTestConfig, "projects" | "webServer"> = {
  projects: [{ name: "fullstack", testMatch: /fullstack\/.*\.spec\.ts/, use: { baseURL: `http://localhost:${FULLSTACK_PORT}` } }],
  webServer: [
    {
      command: "bash e2e/fullstack/serve.sh",
      url: `http://localhost:${FULLSTACK_PORT}/readyz`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: "pipe",
      env: { E2E_PORT: String(FULLSTACK_PORT) },
    },
  ],
};
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    ...devices["Pixel 7"],
    trace: "retain-on-failure",
    serviceWorkers: "allow",
  },
  ...(publicUrl ? { projects: [{ name: "public", testMatch: /public\/.*\.spec\.ts/, use: { baseURL: publicUrl } }] } : {}),
  ...(fullstack && !publicUrl ? fullstackConfig : {}),
  ...(fullstack || publicUrl ? {} : { projects: [
    {
      name: "mock",
      testMatch: /(offline-mock|sw-failure|study-coach)\.spec\.ts/,
      use: { baseURL: "http://localhost:4173" },
    },
    {
      name: "evidence",
      testMatch: /evidence\.spec\.ts/,
      use: { baseURL: "http://localhost:4173" },
    },
    {
      name: "evidence-kk",
      testMatch: /ui-evidence\.spec\.ts/,
      use: { baseURL: "http://localhost:4175" },
    },
    {
      name: "kk",
      testMatch: /kk-route\.spec\.ts/,
      use: { baseURL: "http://localhost:4175" },
    },
    {
      name: "real",
      testMatch: /real-transport\.spec\.ts/,
      use: { baseURL: "http://localhost:4174" },
    },
  ],
  webServer: [
    {
      command: "npm run build:e2e:kk && npx vite preview --outDir dist-e2e-kk --port 4175 --strictPort",
      url: "http://localhost:4175",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run build:e2e:mock && npx vite preview --outDir dist-e2e-mock --port 4173 --strictPort",
      url: "http://localhost:4173",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run build:e2e:real && npx vite preview --outDir dist-e2e-real --port 4174 --strictPort",
      url: "http://localhost:4174",
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ] }),
});
