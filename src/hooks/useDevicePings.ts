import { useCallback, useEffect, useRef, useState } from "react";

import { invoke } from "@tauri-apps/api/core";

import { errorMessage } from "@/lib/errors";
import type { DevicePing } from "@/types/device";

const HISTORY_LIMIT = 16;

// Ping replies land one address at a time. Waiting this long before applying
// them lets a whole sweep collapse into a couple of React updates instead of
// one per device, which is what made the list stutter while scrolling.
const FLUSH_DELAY_MS = 80;

export type DevicePingState =
  | { state: "checking"; last: DevicePing | null }
  | { state: "done"; result: DevicePing }
  | { state: "error"; message: string };

export function useDevicePings() {
  const [pings, setPings] = useState<Record<string, DevicePingState>>({});
  const [history, setHistory] = useState<Record<string, number[]>>({});
  const inFlight = useRef(new Set<string>());
  const cleared = useRef(new Set<string>());
  const queued = useRef<Record<string, DevicePingState>>({});
  const queuedRtt = useRef<Record<string, number>>({});
  const flushTimer = useRef<number | null>(null);
  const mounted = useRef(true);

  const flush = useCallback(() => {
    flushTimer.current = null;

    const nextPings = queued.current;
    const nextRtt = queuedRtt.current;
    queued.current = {};
    queuedRtt.current = {};

    if (Object.keys(nextPings).length > 0) {
      setPings((current) => ({ ...current, ...nextPings }));
    }

    if (Object.keys(nextRtt).length > 0) {
      setHistory((current) => {
        const next = { ...current };

        for (const [ip, rtt] of Object.entries(nextRtt)) {
          next[ip] = [...(next[ip] ?? []), rtt].slice(-HISTORY_LIMIT);
        }

        return next;
      });
    }
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimer.current !== null) {
      return;
    }

    flushTimer.current = window.setTimeout(flush, FLUSH_DELAY_MS);
  }, [flush]);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;

      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
      }
    };
  }, []);

  const ping = useCallback(
    (ips: string[]) => {
      // A burst can outlive the polling interval on an unreachable host, so
      // never stack a second burst on the same address.
      const unique = [...new Set(ips)].filter((ip) => !inFlight.current.has(ip));

      if (unique.length === 0) {
        return;
      }

      for (const ip of unique) {
        cleared.current.delete(ip);
        inFlight.current.add(ip);
      }

      setPings((current) => {
        let changed = false;
        const next = { ...current };

        for (const ip of unique) {
          // Re-checking an address keeps its last reply on screen, so only
          // first-time entries need the "checking" state. Replacing every
          // entry on each sweep rerendered every card for no visible change.
          if (!next[ip]) {
            next[ip] = { state: "checking", last: null };
            changed = true;
          }
        }

        return changed ? next : current;
      });

      for (const ip of unique) {
        void invoke<DevicePing>("ping_host", { ip })
          .then((result) => {
            if (!mounted.current || cleared.current.has(ip)) {
              return;
            }

            queued.current[ip] = { state: "done", result };

            if (result.reachable && result.rttMs !== null) {
              queuedRtt.current[ip] = result.rttMs;
            }

            scheduleFlush();
          })
          .catch((error: unknown) => {
            if (!mounted.current || cleared.current.has(ip)) {
              return;
            }

            queued.current[ip] = {
              state: "error",
              message: errorMessage(error),
            };
            scheduleFlush();
          })
          .finally(() => {
            inFlight.current.delete(ip);
          });
      }
    },
    [scheduleFlush],
  );

  const clear = useCallback((ips: string[]) => {
    if (ips.length === 0) {
      return;
    }

    for (const ip of ips) {
      cleared.current.add(ip);
      delete queued.current[ip];
      delete queuedRtt.current[ip];
    }

    setPings((current) => {
      const next = { ...current };

      for (const ip of ips) {
        delete next[ip];
      }

      return next;
    });

    setHistory((current) => {
      const next = { ...current };

      for (const ip of ips) {
        delete next[ip];
      }

      return next;
    });
  }, []);

  return { pings, history, ping, clear };
}
