/**
 * Service worker registration and offline readiness.
 *
 * Readiness requires a secure context, an active worker that controls this
 * page and a complete precache for the current release.
 */
export type ShellStatus =
  | { state: "unsupported"; reason: "dev" | "insecure" | "no_sw" }
  | { state: "ready"; version: string }
  | { state: "failed" };

let registration: ServiceWorkerRegistration | null = null;
const updateListeners = new Set<(waiting: ServiceWorker) => void>();

function shellUnsupported(): ShellStatus | null {
  if (!import.meta.env.PROD) return { state: "unsupported", reason: "dev" };
  if (!window.isSecureContext) return { state: "unsupported", reason: "insecure" };
  if (!("serviceWorker" in navigator)) return { state: "unsupported", reason: "no_sw" };
  return null;
}

function waitForController(timeoutMs: number): Promise<boolean> {
  if (navigator.serviceWorker.controller) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (value: boolean) => {
      clearInterval(poll);
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
      resolve(value);
    };
    const onChange = () => done(true);
    // Poll as well: controllerchange can fire before the listener is attached.
    const poll = setInterval(() => {
      if (navigator.serviceWorker.controller) done(true);
      else if (Date.now() - started > timeoutMs) done(false);
    }, 100);
    navigator.serviceWorker.addEventListener("controllerchange", onChange);
  });
}

function askStatus(worker: ServiceWorker): Promise<{ version: string; total: number; cached: number }> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error("sw_status_timeout")), 5000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker.postMessage({ type: "STATUS" }, [channel.port2]);
  });
}

function watchUpdates(reg: ServiceWorkerRegistration) {
  const notify = (worker: ServiceWorker) => updateListeners.forEach((listener) => listener(worker));
  if (reg.waiting && navigator.serviceWorker.controller) notify(reg.waiting);
  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    installing?.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) notify(installing);
    });
  });
}

/** Registers the worker early so the shell is cached on the first visit. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (shellUnsupported()) return null;
  if (!registration) {
    registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    watchUpdates(registration);
  }
  return registration;
}

export class ShellTimeoutError extends Error {
  constructor(step: string) {
    super(`sw_${step}_timeout`);
    this.name = "ShellTimeoutError";
  }
}

/** Rejects after `ms` instead of waiting forever. */
export function withTimeout<T>(promise: Promise<T>, ms: number, step: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ShellTimeoutError(step)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Waits for an active worker. A failed install or precache makes the worker
 * "redundant" and `ready` would never settle, so fail fast on that, and in any
 * case after the timeout.
 */
function waitForActive(reg: ServiceWorkerRegistration, timeoutMs: number): Promise<unknown> {
  const failed = new Promise<never>((_, reject) => {
    const watch = (worker: ServiceWorker | null) => {
      if (!worker) return;
      if (worker.state === "redundant" && !reg.active) reject(new Error("sw_install_failed"));
      worker.addEventListener("statechange", () => {
        if (worker.state === "redundant" && !reg.active) reject(new Error("sw_install_failed"));
      });
    };
    // Registered earlier and the install already failed: no worker is left at all.
    if (!reg.installing && !reg.waiting && !reg.active) reject(new Error("sw_install_failed"));
    watch(reg.installing);
    watch(reg.waiting);
    reg.addEventListener("updatefound", () => watch(reg.installing));
  });
  return withTimeout(Promise.race([navigator.serviceWorker.ready, failed]), timeoutMs, "ready");
}

export const SHELL_TIMEOUTS = { registerMs: 15_000, readyMs: 30_000, controllerMs: 10_000 };

/** Resolves once this page is controlled by a worker with a complete precache. */
export async function ensureOfflineShell(): Promise<ShellStatus> {
  const unsupported = shellUnsupported();
  if (unsupported) return unsupported;
  try {
    const reg = await withTimeout(registerServiceWorker(), SHELL_TIMEOUTS.registerMs, "register");
    if (!reg) return { state: "failed" };
    await waitForActive(reg, SHELL_TIMEOUTS.readyMs);
    const controlled = await waitForController(SHELL_TIMEOUTS.controllerMs);
    const controller = navigator.serviceWorker.controller;
    if (!controlled || !controller) return { state: "failed" };
    const status = await askStatus(controller);
    return status.cached === status.total && status.total > 0
      ? { state: "ready", version: status.version }
      : { state: "failed" };
  } catch {
    // Register again on the next attempt so a failed install is retried.
    registration = null;
    return { state: "failed" };
  }
}

export function onUpdateAvailable(listener: (waiting: ServiceWorker) => void): () => void {
  updateListeners.add(listener);
  if (registration?.waiting && navigator.serviceWorker.controller) listener(registration.waiting);
  return () => updateListeners.delete(listener);
}

/** Activates the waiting release and reloads once it controls the page. */
export function applyUpdate(waiting: ServiceWorker) {
  navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload(), { once: true });
  waiting.postMessage({ type: "SKIP_WAITING" });
}
