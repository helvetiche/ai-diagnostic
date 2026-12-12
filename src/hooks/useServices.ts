import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import useSWR from "swr";

import { errorMessage } from "@/lib/errors";
import { SNAPSHOT_SWR_OPTIONS } from "@/lib/swr";
import type { ServiceInfo, ServiceListSnapshot } from "@/types/services";

export type ServiceListStatus = "loading" | "ready" | "error";

const EMPTY_SERVICES: ServiceInfo[] = [];

export function useServices() {
  const {
    data: snapshot,
    error,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<ServiceListSnapshot>(
    "list_services",
    () => invoke<ServiceListSnapshot>("list_services"),
    SNAPSHOT_SWR_OPTIONS,
  );

  const refresh = useCallback(() => {
    void mutate();
  }, [mutate]);

  const status: ServiceListStatus = isLoading && !snapshot ? "loading" : error ? "error" : "ready";

  return {
    services: snapshot?.services ?? EMPTY_SERVICES,
    sampledAt: snapshot?.sampledAt ?? null,
    status,
    error: error ? errorMessage(error) : null,
    refreshing: isValidating,
    refresh,
  };
}
