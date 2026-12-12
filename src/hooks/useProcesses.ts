import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import useSWR from "swr";

import { errorMessage } from "@/lib/errors";
import { SNAPSHOT_SWR_OPTIONS } from "@/lib/swr";
import type { ProcessListSample, ProcessSample } from "@/types/processes";

export type ProcessStreamStatus = "loading" | "live" | "paused" | "error";

export type ProcessHistoryPoint = {
  sampledAt: number;
  cpu: number;
  memory: number;
  gpu: number | null;
};

const HISTORY_LIMIT = 30;
const POLL_INTERVAL = 1000;
/** How long a live event stream suppresses the polling fallback. */
const EVENT_QUIET_MS = 3000;
const EMPTY_PROCESSES: ProcessSample[] = [];

async function fetchProcessSnapshot(): Promise<ProcessListSample> {
  const processes = await invoke<ProcessSample[]>("get_processes");
  return { sampledAt: Date.now(), processes };
}

export function useProcesses() {
  const {
    data,
    error: fetchError,
    isLoading,
    mutate,
  } = useSWR<ProcessListSample>("processes_snapshot", fetchProcessSnapshot, SNAPSHOT_SWR_OPTIONS);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [history, setHistory] = useState<Record<number, ProcessHistoryPoint[]>>({});
  const lastEventAt = useRef(0);

  const applySample = useCallback(
    (sample: ProcessListSample) => {
      void mutate(sample, { revalidate: false });
      setStreamError(null);
    },
    [mutate],
  );

  useEffect(() => {
    if (!data) {
      return;
    }

    setHistory((previous) => {
      const next: Record<number, ProcessHistoryPoint[]> = {};
      for (const process of data.processes) {
        const points = previous[process.pid] ? [...previous[process.pid]] : [];
        points.push({
          sampledAt: data.sampledAt,
          cpu: process.cpu,
          memory: process.memory,
          gpu: process.gpu,
        });
        if (points.length > HISTORY_LIMIT) {
          points.splice(0, points.length - HISTORY_LIMIT);
        }
        next[process.pid] = points;
      }
      return next;
    });
  }, [data]);

  useEffect(() => {
    let cancelled = false;

    async function refresh() {
      try {
        const sample = await fetchProcessSnapshot();
        if (!cancelled) {
          applySample(sample);
        }
      } catch (cause) {
        if (cancelled) {
          return;
        }

        setStreamError(errorMessage(cause));
      }
    }

    const interval = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }

      // The Rust sampler emits a sample every second. Poll only when the
      // event stream has gone quiet, so the process list is not read twice.
      if (Date.now() - lastEventAt.current < EVENT_QUIET_MS) {
        return;
      }

      void refresh();
    }, POLL_INTERVAL);

    let unlisten: (() => void) | undefined;
    void listen<ProcessListSample>("processes:sample", (event) => {
      if (!cancelled) {
        lastEventAt.current = Date.now();
        applySample(event.payload);
      }
    })
      .then((stop) => {
        if (cancelled) {
          stop();
        } else {
          unlisten = stop;
        }
      })
      .catch(() => {
        // Events are optional; the poll above is the fallback.
      });

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      unlisten?.();
    };
  }, [applySample, version]);

  const error = streamError ?? (data ? null : fetchError ? errorMessage(fetchError) : null);
  const status: ProcessStreamStatus =
    isLoading && !data ? "loading" : error ? "error" : data ? "live" : "loading";

  return {
    processes: data?.processes ?? EMPTY_PROCESSES,
    processHistory: history,
    sampledAt: data?.sampledAt ?? null,
    status,
    error,
    retry: () => {
      setStreamError(null);
      setVersion((current) => current + 1);
      void mutate();
    },
  };
}
