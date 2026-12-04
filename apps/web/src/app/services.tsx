import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import type { ApiClient } from "../api/types";
import type { ShellStatus } from "../pwa/register";
import type { OqyDatabase } from "../storage/db";
import type { Outbox, SyncStatus } from "../sync/outbox";

export interface Services {
  db: OqyDatabase;
  client: ApiClient;
  outbox: Outbox;
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error("ServicesProvider missing");
  return services;
}

export function useSyncStatus(): SyncStatus {
  const { outbox } = useServices();
  const [status, setStatus] = useState(outbox.getStatus());
  useEffect(() => outbox.subscribe(setStatus), [outbox]);
  return status;
}

/** Shell status shared between the setup flow and the ready screen. */
let shellStatus: ShellStatus | null = null;
const shellListeners = new Set<(status: ShellStatus) => void>();

export function setShellStatus(status: ShellStatus) {
  shellStatus = status;
  shellListeners.forEach((listener) => listener(status));
}

export function useShellStatus(): ShellStatus | null {
  const [status, setStatus] = useState(shellStatus);
  useEffect(() => {
    shellListeners.add(setStatus);
    setStatus(shellStatus);
    return () => void shellListeners.delete(setStatus);
  }, []);
  return status;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}
