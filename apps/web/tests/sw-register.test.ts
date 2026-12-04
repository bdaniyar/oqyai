import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Minimal fakes of the Service Worker API for registration paths. */
class FakeWorker extends EventTarget {
  constructor(public state: ServiceWorkerState) {
    super();
  }
  postMessage() {}
  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = new FakeWorker("installing");
  waiting: FakeWorker | null = null;
  active: FakeWorker | null = null;
}

function stubBrowser(options: { register?: () => Promise<FakeRegistration> } = {}) {
  const registrations: FakeRegistration[] = [];
  const container = Object.assign(new EventTarget(), {
    controller: null,
    // A failed install never resolves `ready`.
    ready: new Promise(() => {}),
    register: vi.fn(
      options.register ??
        (async () => {
          const registration = new FakeRegistration();
          registrations.push(registration);
          return registration;
        }),
    ),
  });
  vi.stubGlobal("window", { isSecureContext: true, location: { reload() {} } });
  vi.stubGlobal("navigator", { serviceWorker: container, onLine: true });
  return { container, registrations };
}

async function loadRegister() {
  vi.resetModules();
  vi.stubEnv("PROD", true);
  return import("../src/pwa/register");
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("hung")), ms))]);
}

describe("offline shell readiness never waits forever", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fails fast when install/precache fails (worker becomes redundant)", async () => {
    const { registrations } = stubBrowser();
    const { ensureOfflineShell } = await loadRegister();
    const pending = ensureOfflineShell();
    await vi.waitFor(() => expect(registrations).toHaveLength(1));
    registrations[0]!.installing!.become("redundant");
    await expect(within(pending, 500)).resolves.toEqual({ state: "failed" });
  });

  it("times out when `ready` never settles", async () => {
    stubBrowser();
    const register = await loadRegister();
    register.SHELL_TIMEOUTS.readyMs = 50;
    await expect(within(register.ensureOfflineShell(), 1000)).resolves.toEqual({ state: "failed" });
  });

  it("times out when registration itself hangs", async () => {
    stubBrowser({ register: () => new Promise(() => {}) });
    const register = await loadRegister();
    register.SHELL_TIMEOUTS.registerMs = 50;
    await expect(within(register.ensureOfflineShell(), 1000)).resolves.toEqual({ state: "failed" });
  });

  it("registers again on retry after a failure", async () => {
    const { container } = stubBrowser();
    const register = await loadRegister();
    register.SHELL_TIMEOUTS.readyMs = 30;
    await register.ensureOfflineShell();
    await register.ensureOfflineShell();
    expect(container.register).toHaveBeenCalledTimes(2);
  });

  it("setup reports a retryable shell failure instead of loading forever", async () => {
    stubBrowser();
    const register = await loadRegister();
    register.SHELL_TIMEOUTS.readyMs = 30;
    const { runSetup, SetupError } = await import("../src/app/setup");
    const onShell = vi.fn();
    const error = await within(
      runSetup({} as never, {} as never, "ru", { onStep: () => {}, onShell }),
      1000,
    ).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SetupError);
    expect(error).toMatchObject({ step: "shell", failure: "shell" });
    expect(onShell).toHaveBeenCalledWith({ state: "failed" });
  });
});

describe("install that already failed before setup started", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fails immediately when the registration has no worker left", async () => {
    const { registrations } = stubBrowser();
    const register = await loadRegister();
    await register.registerServiceWorker();
    // The early install failed: the worker is gone from the registration.
    registrations[0]!.installing = null;
    register.SHELL_TIMEOUTS.readyMs = 10_000;
    await expect(within(register.ensureOfflineShell(), 500)).resolves.toEqual({ state: "failed" });
  });
});
