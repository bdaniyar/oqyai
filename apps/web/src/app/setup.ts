import { NetworkError } from "../api/errors";
import type { ApiClient, Language } from "../api/types";
import { PackInvalidError, assertPack } from "../api/validate";
import { ensureOfflineShell, type ShellStatus } from "../pwa/register";
import type { OqyDatabase } from "../storage/db";
import { readSnapshot, saveSetup } from "../storage/repository";

export type SetupStep = "shell" | "pack" | "guest" | "save";
export type SetupFailure = "offline" | "storage" | "pack_invalid" | "server" | "shell";

export class SetupError extends Error {
  constructor(
    public readonly step: SetupStep,
    public readonly failure: SetupFailure,
  ) {
    super(`${step}:${failure}`);
  }
}

export interface SetupProgress {
  onStep(step: SetupStep): void;
  onShell(status: ShellStatus): void;
}

/**
 * First-run setup. The pack and guest are written in one transaction; the
 * offline shell must be controlling the page first (in production builds).
 * If another tab finished setup meanwhile, its binding is adopted.
 */
export async function runSetup(db: OqyDatabase, client: ApiClient, language: Language, progress: SetupProgress) {
  progress.onStep("shell");
  const shell = await ensureOfflineShell();
  progress.onShell(shell);
  if (shell.state === "failed") throw new SetupError("shell", navigator.onLine ? "shell" : "offline");

  if (await readSnapshot(db)) return;

  progress.onStep("pack");
  let pack;
  try {
    pack = await client.getDemoPack(language);
    assertPack(pack);
    if (pack.language !== language) throw new PackInvalidError("language mismatch");
  } catch (error) {
    throw new SetupError("pack", classify(error));
  }

  progress.onStep("guest");
  let guest;
  try {
    guest = await client.createGuest({ pack_id: pack.pack_id, pack_version: pack.pack_version });
  } catch (error) {
    throw new SetupError("guest", classify(error));
  }

  progress.onStep("save");
  try {
    await saveSetup(db, language, pack, guest);
  } catch {
    throw new SetupError("save", "storage");
  }
  try {
    // Ask the browser not to evict the pack and the queue under storage pressure.
    await navigator.storage?.persist?.();
  } catch {
    /* optional */
  }
}

function classify(error: unknown): SetupFailure {
  if (error instanceof NetworkError) return "offline";
  if (error instanceof PackInvalidError) return "pack_invalid";
  return "server";
}
