import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { ServiceInfo, ServiceListSnapshot } from "@/types/services";

export type ServiceListStatus = "loading" | "ready" | "error";

export function useServices() {
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [sampledAt, setSampledAt] = useState<number | null>(null);
  const [status, setStatus] = useState<ServiceListStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;

    setStatus("loading");

    invoke<ServiceListSnapshot>("list_services")
      .then((snapshot) => {
        if (cancelled) {
          return;
        }

        setServices(snapshot.services);
        setSampledAt(snapshot.sampledAt);
        setStatus("ready");
        setError(null);
      })
      .catch((cause: unknown) => {
        if (cancelled) {
          return;
        }

        setStatus("error");
        setError(cause instanceof Error ? cause.message : String(cause));
      });

    return () => {
      cancelled = true;
    };
  }, [version]);

  return {
    services,
    sampledAt,
    status,
    error,
    refresh: () => setVersion((current) => current + 1),
  };
}
