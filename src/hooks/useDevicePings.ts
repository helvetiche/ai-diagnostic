import { useCallback, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import type { DevicePing } from "@/types/device";

export type DevicePingState =
  | { state: "checking" }
  | { state: "done"; result: DevicePing }
  | { state: "error"; message: string };

export function useDevicePings() {
  const [pings, setPings] = useState<Record<string, DevicePingState>>({});

  const ping = useCallback((ips: string[]) => {
    const unique = [...new Set(ips)];

    if (unique.length === 0) {
      return;
    }

    setPings((current) => {
      const next = { ...current };

      for (const ip of unique) {
        next[ip] = { state: "checking" };
      }

      return next;
    });

    for (const ip of unique) {
      void invoke<DevicePing>("ping_host", { ip })
        .then((result) => {
          setPings((current) => ({ ...current, [ip]: { state: "done", result } }));
        })
        .catch((error: unknown) => {
          setPings((current) => ({
            ...current,
            [ip]: {
              state: "error",
              message: error instanceof Error ? error.message : String(error),
            },
          }));
        });
    }
  }, []);

  return { pings, ping };
}
