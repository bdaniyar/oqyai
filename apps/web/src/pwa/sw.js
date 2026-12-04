/* OqyAI service worker. Built by vite-plugin-precache: placeholders are replaced at build time. */
/* eslint-disable no-restricted-globals */
const VERSION = "__OQYAI_VERSION__";
/** @type {string[]} */
const PRECACHE = __OQYAI_PRECACHE__;
const CACHE = `oqyai-shell-${VERSION}`;
const SHELL = "/index.html";

/** API, health checks and credentials are never served from or written to the cache. */
function isBypassed(url, request) {
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname === "/healthz" ||
    url.pathname === "/readyz" ||
    request.headers.has("Authorization")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // cache: "reload" bypasses the HTTP cache so the precache matches this release.
      await cache.addAll(PRECACHE.map((path) => new Request(path, { cache: "reload" })));
      // First install takes over immediately; updates wait for an explicit SKIP_WAITING.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith("oqyai-shell-") && key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isBypassed(url, request)) return;

  if (request.mode === "navigate") {
    // SPA navigation: the active release's shell, so HTML and assets always match.
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(SHELL, { ignoreVary: true });
        return cached ?? fetch(request);
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      // ignoreVary: module scripts carry an Origin header the precache request did not.
      const cached = await cache.match(request.url, { ignoreVary: true });
      return cached ?? fetch(request);
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SKIP_WAITING") {
    void self.skipWaiting();
    return;
  }
  if (data.type === "STATUS" && event.ports[0]) {
    const port = event.ports[0];
    (async () => {
      const cache = await caches.open(CACHE);
      const present = await Promise.all(PRECACHE.map((path) => cache.match(path, { ignoreVary: true }).then(Boolean)));
      port.postMessage({ version: VERSION, total: PRECACHE.length, cached: present.filter(Boolean).length });
    })();
  }
});
