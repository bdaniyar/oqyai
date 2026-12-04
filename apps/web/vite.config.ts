import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig, type Plugin } from "vitest/config";

import { verifyKkReview } from "./src/i18n/review-gate";

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

/**
 * Emits dist/sw.js with a complete, versioned precache list of the build
 * output (HTML shell, hashed assets, manifest, icons). The version is a hash
 * of every precached file, so any change produces a new cache.
 */
function precacheServiceWorker(): Plugin {
  let outDir = "dist";
  return {
    name: "oqyai-precache-sw",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = listFiles(outDir)
        .map((path) => relative(outDir, path).split(sep).join("/"))
        .filter((path) => path !== "sw.js" && !path.endsWith(".map"))
        .sort();
      const hash = createHash("sha256");
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)));
      const version = hash.digest("hex").slice(0, 16);
      const template = readFileSync(fileURLToPath(new URL("./src/pwa/sw.js", import.meta.url)), "utf8");
      const sw = template
        .replace("__OQYAI_VERSION__", version)
        .replace("__OQYAI_PRECACHE__", JSON.stringify(files.map((file) => `/${file}`)));
      writeFileSync(join(outDir, "sw.js"), sw);
    },
  };
}

const repo = fileURLToPath(new URL("../..", import.meta.url));
const sha256 = (path: string) => createHash("sha256").update(readFileSync(join(repo, path))).digest("hex");

/**
 * Kazakh release gate, evaluated at build/test time. Only a complete, current
 * release approval enables KK; an approval that no longer matches the pack or the
 * dictionary bytes fails the build. Preview of the draft is never allowed in a
 * real-API (release) build.
 */
function kkGate(command: "build" | "serve", mode: string) {
  const env = { ...loadEnv(mode, repo, "VITE_"), ...process.env };
  // Test-only: CI points the gate at a generated content directory (packs/ + reviews/) to exercise
  // the pending path. Never honoured outside CI, and the release Dockerfile never sets it.
  const override = env.OQYAI_TEST_CONTENT_DIR;
  if (override && env.CI !== "true") throw new Error("OQYAI_TEST_CONTENT_DIR is a CI-only test override");
  const contentDir = override ? resolve(override) : join(repo, "content");
  const packPath = join(contentDir, "packs/reading-kk-demo.v1.json");
  const manifestPath = join(contentDir, "reviews/reading-kk-demo.v1.review.json");

  let approved = false;
  let pilot = false;
  if (existsSync(manifestPath)) {
    const pack = JSON.parse(readFileSync(packPath, "utf8")) as { pack_id: string; pack_version: number; tasks: { id: string }[] };
    const verdict = verifyKkReview(JSON.parse(readFileSync(manifestPath, "utf8")), {
      packId: pack.pack_id,
      packVersion: pack.pack_version,
      packTaskIds: pack.tasks.map((task) => task.id),
      packSha256: createHash("sha256").update(readFileSync(packPath)).digest("hex"),
      dictionarySha256: sha256("apps/web/src/i18n/kk.ts"),
    });
    if (verdict.claimsApproval && !verdict.approved) {
      throw new Error(`Kazakh review approval is incomplete or stale: ${verdict.problems.join("; ")}`);
    }
    approved = verdict.approved;
    pilot = verdict.pilot;
  } // No manifest: Kazakh stays hidden (the backend refuses to publish it as well).

  const releaseBuild = command === "build" && (env.VITE_API_MODE ?? "") !== "mock";
  if (releaseBuild && env.VITE_KK_PREVIEW === "1") {
    throw new Error("VITE_KK_PREVIEW=1 is not allowed in a real-API (release) build");
  }
  return { approved, pilot };
}

export default defineConfig(({ command, mode }) => {
  const { approved, pilot } = kkGate(command, mode);
  return {
    define: {
      __KK_APPROVED__: JSON.stringify(approved),
      __KK_PILOT__: JSON.stringify(pilot),
    },
    envDir: fileURLToPath(new URL("../..", import.meta.url)),
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "oqyai-kk-release-state",
        transformIndexHtml() {
          return [{
            tag: "meta",
            attrs: { name: "oqyai-kk-release", content: pilot ? "pilot_approved" : approved ? "approved" : "pending" },
          }];
        },
      },
      precacheServiceWorker(),
    ],
    build: {
      target: "es2022",
      sourcemap: false,
    },
    server: {
      fs: {
        allow: [
          fileURLToPath(new URL(".", import.meta.url)),
          fileURLToPath(new URL("../../contracts", import.meta.url)),
          fileURLToPath(new URL("../../content", import.meta.url)),
        ],
      },
      // Same-origin API in development when VITE_API_MODE=real.
      proxy: { "/api": "http://127.0.0.1:8000", "/healthz": "http://127.0.0.1:8000" },
    },
    test: {
      include: ["tests/**/*.test.ts"],
      setupFiles: ["tests/setup.ts"],
    },
  };
});
