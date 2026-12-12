import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import useSWR from "swr";

import { errorMessage } from "@/lib/errors";
import { SNAPSHOT_SWR_OPTIONS } from "@/lib/swr";
import type { PowerSnapshot } from "@/types/power";

export type PowerHistoryStatus = "loading" | "ready" | "error";

export function usePowerHistory() {
  const {
    data: snapshot,
    error,
    isLoading,
    mutate,
  } = useSWR<PowerSnapshot>(
    "power_history",
    () => invoke<PowerSnapshot>("power_history"),
    SNAPSHOT_SWR_OPTIONS,
  );

  const refresh = useCallback(() => {
    void mutate();
  }, [mutate]);

  const status: PowerHistoryStatus = isLoading && !snapshot ? "loading" : error ? "error" : "ready";

  return {
    snapshot: snapshot ?? null,
    status,
    error: error ? errorMessage(error) : null,
    refresh,
  };
}
