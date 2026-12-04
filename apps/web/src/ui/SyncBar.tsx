import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";

import { useOnline, useServices, useSyncStatus } from "../app/services";
import { useT } from "../i18n/context";
import { SINGLETON } from "../storage/db";
import { pendingCount } from "../storage/repository";
import { Button } from "./components";
import { Icons } from "./icons";

type Tone = "ok" | "wait" | "warn" | "stop";

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * Honest sync status: what is saved locally vs. what the server confirmed.
 * Pending count comes from IndexedDB, so it is accurate across tabs and reloads.
 */
export function SyncBar() {
  const t = useT();
  const { db, outbox } = useServices();
  const status = useSyncStatus();
  const online = useOnline();
  const loadedPending = useLiveQuery(() => pendingCount(db), [db]);
  const pending = loadedPending ?? 0;
  const total = useLiveQuery(() => db.attempts.count(), [db]) ?? 0;
  const syncRecord = useLiveQuery(() => db.sync.get(SINGLETON), [db]);
  const now = useNow(status.phase === "retry_wait");

  const blocked = syncRecord?.blocked ?? null;
  let tone: Tone = "ok";
  let text: string;
  if (status.phase === "expired") {
    tone = "stop";
    text = t.sync.expired;
  } else if (blocked) {
    tone = "stop";
    text = t.sync.blocked[blocked.reason];
  } else if (!online || status.phase === "offline") {
    tone = "warn";
    text = pending > 0 ? `${t.sync.offline} · ${t.sync.pending(pending)}` : t.sync.offline;
  } else if (status.phase === "sending") {
    tone = "wait";
    text = t.sync.sending;
  } else if (pending > 0 && status.phase === "retry_wait" && status.nextRetryAt) {
    tone = "warn";
    const seconds = Math.max(0, Math.ceil((status.nextRetryAt - now) / 1000));
    text = `${status.lastIssue === "invalid_ack" ? t.sync.invalidAck : t.sync.retry_wait(seconds)} · ${t.sync.pending(pending)}`;
  } else if (pending > 0) {
    tone = "wait";
    text = t.sync.pending(pending);
  } else {
    text = total === 0 ? t.sync.nothing : t.sync.idle;
  }

  const canRetry = pending > 0 && online && status.phase !== "sending" && status.phase !== "expired";
  const styles = {
    ok: { box: "border-oq-200 bg-oq-50/80 text-oq-900", icon: <Icons.cloudUp size={18} /> },
    wait: { box: "border-sky-200 bg-sky-50 text-sky-950", icon: <Icons.cloudUp size={18} className="animate-pulse" /> },
    warn: { box: "border-amber-200 bg-amber-50 text-amber-950", icon: <Icons.wifiOff size={18} /> },
    stop: { box: "border-rose-200 bg-rose-50 text-rose-950", icon: <Icons.alert size={18} /> },
  }[tone];

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl border px-3 py-2 text-sm ${styles.box}`}
      data-testid="sync-bar"
      data-phase={blocked ? "blocked" : status.phase}
      data-pending={loadedPending}
    >
      <p className="flex min-w-0 items-center gap-2 font-semibold" role="status" aria-live="polite">
        <span className="shrink-0" aria-hidden="true">
          {styles.icon}
        </span>
        <span>{text}</span>
      </p>
      {canRetry && (
        <Button variant="ghost" className="min-h-10 px-3 text-sm" onClick={() => void outbox.flush("manual")}>
          {t.sync.retryNow}
        </Button>
      )}
    </div>
  );
}
