import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mutate } from "swr";

import { preloadCache } from "@/lib/preloadCache";
import {
  PRELOAD_TASK_OPTIONS,
  readPreloadSettings,
  type PreloadSettings,
  type PreloadTaskId,
} from "@/lib/preloadSettings";
import type { DeviceCatalogEntry, PrinterScan } from "@/types/device";
import type { LogsBitlockerVolume, LogsSnapshot } from "@/types/logs";
import type { ResourceSample } from "@/types/resources";
import type { ThermalSample } from "@/types/thermal";

export type PreloadTaskStatus = "pending" | "running" | "done" | "error";

export type PreloadTask = {
  id: PreloadTaskId;
  label: string;
  detail: string;
  status: PreloadTaskStatus;
};

const TIMEOUT_MS = 6000;
const MIN_VISIBLE_MS = 900;
const READY_DELAY_MS = 450;
const PROGRESS_WINDOW_MS = 4000;

async function waitWithTimeout(run: () => Promise<void>, ms: number): Promise<void> {
  let timer: number | undefined;
  try {
    await Promise.race([
      run(),
      // Promise.withResolvers is not available in the configured lib/target.
      // oxlint-disable-next-line promise/avoid-new
      new Promise<void>((_resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error("Timed out")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}

async function waitForFirstEvent(eventName: string, historyCommand: string): Promise<void> {
  try {
    const history = await invoke<unknown[]>(historyCommand);
    if (Array.isArray(history) && history.length > 0) {
      return;
    }
  } catch {
    // Fall through to the event listener.
  }

  // Promise.withResolvers is not available in the configured lib/target.
  // oxlint-disable-next-line promise/avoid-new
  await new Promise<void>((resolve) => {
    let settled = false;
    let unlisten: (() => void) | undefined;

    const timer = window.setTimeout(() => finish(), TIMEOUT_MS);

    function finish() {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
      resolve();
    }

    void listen(eventName, () => {
      finish();
    })
      .then((stop) => {
        unlisten = stop;
        if (settled) {
          stop();
        }
      })
      .catch(() => {
        finish();
      });
  });
}

async function preloadLogs(): Promise<void> {
  const results = await Promise.allSettled([
    invoke<unknown>("logs_snapshot"),
    invoke<unknown>("logs_bitlocker"),
  ]);

  const snapshot = results[0];
  const bitlocker = results[1];

  if (snapshot.status === "fulfilled") {
    mutate("logs_snapshot", snapshot.value, false);
    preloadCache.setLogsSnapshot(snapshot.value as LogsSnapshot);
  }
  if (bitlocker.status === "fulfilled") {
    mutate("logs_bitlocker", bitlocker.value, false);
    preloadCache.setLogsBitlocker(bitlocker.value as LogsBitlockerVolume[]);
  }

  if (snapshot.status === "rejected") {
    throw snapshot.reason;
  }
}

function initialTasks(settings: PreloadSettings): PreloadTask[] {
  return PRELOAD_TASK_OPTIONS.filter((option) => settings[option.id]).map(
    (option): PreloadTask => ({
      id: option.id,
      label: option.label,
      detail: option.detail,
      status: "running",
    }),
  );
}

type SetTasks = Dispatch<SetStateAction<PreloadTask[]>>;
type SetProgress = Dispatch<SetStateAction<number>>;
type SetReady = Dispatch<SetStateAction<boolean>>;

function startPreloading(
  settings: PreloadSettings,
  setTasks: SetTasks,
  setProgress: SetProgress,
  setReady: SetReady,
) {
  let cancelled = false;

  void invoke("set_resource_streaming", { streaming: true }).catch(() => {
    // The sampler is not reachable in a plain browser tab.
  });

  const runners: { id: PreloadTaskId; run: () => Promise<void> }[] = [
    {
      id: "printers",
      run: () =>
        waitWithTimeout(async () => {
          const results = await Promise.allSettled([
            invoke<DeviceCatalogEntry[]>("list_devices"),
            invoke<PrinterScan>("list_printers"),
          ]);
          const devices = results[0];
          const printers = results[1];

          if (devices.status === "fulfilled") {
            preloadCache.setDeviceCatalog(devices.value);
          }
          if (printers.status === "fulfilled") {
            preloadCache.setPrinterScan(printers.value);
          }

          if (devices.status === "rejected" && printers.status === "rejected") {
            throw devices.reason;
          }
        }, 10_000),
    },
    { id: "logs", run: () => waitWithTimeout(preloadLogs, 30_000) },
    {
      id: "resources",
      run: async () => {
        await waitWithTimeout(
          () => waitForFirstEvent("resource:sample", "resource_history"),
          15_000,
        );
        try {
          const history = await invoke<ResourceSample[]>("resource_history");
          preloadCache.setResourceSamples(history);
        } catch {
          // Keep whatever was already cached.
        }
      },
    },
    {
      id: "thermals",
      run: async () => {
        await waitWithTimeout(() => waitForFirstEvent("thermal:sample", "thermal_history"), 15_000);
        try {
          const history = await invoke<ThermalSample[]>("thermal_history");
          preloadCache.setThermalSamples(history);
        } catch {
          // Keep whatever was already cached.
        }
      },
    },
  ];

  const enabledRunners = runners.filter(({ id }) => settings[id]);

  let finishTimer: number | undefined;
  let readyTimer: number | undefined;
  const startedAt = Date.now();

  // Progress climbs continuously instead of jumping between fixed values.
  const progressTimer = window.setInterval(() => {
    if (cancelled) {
      return;
    }
    const elapsed = Date.now() - startedAt;
    const next = Math.min(0.9, elapsed / PROGRESS_WINDOW_MS);
    setProgress(next);
  }, 50);

  void Promise.allSettled(
    enabledRunners.map(async ({ id, run }) => {
      try {
        await run();
        if (cancelled) {
          return;
        }
        setTasks((previous) =>
          previous.map((task) => (task.id === id ? { ...task, status: "done" } : task)),
        );
      } catch {
        if (cancelled) {
          return;
        }
        setTasks((previous) =>
          previous.map((task) => (task.id === id ? { ...task, status: "error" } : task)),
        );
      }
    }),
  ).then(() => {
    if (cancelled) {
      return;
    }

    const elapsed = Date.now() - startedAt;
    const waitBeforeFinish = Math.max(0, MIN_VISIBLE_MS - elapsed);

    finishTimer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }
      window.clearInterval(progressTimer);
      setProgress(1);
      readyTimer = window.setTimeout(() => {
        if (!cancelled) {
          setReady(true);
        }
      }, READY_DELAY_MS);
    }, waitBeforeFinish);
  });

  return () => {
    cancelled = true;
    window.clearInterval(progressTimer);
    if (finishTimer !== undefined) {
      window.clearTimeout(finishTimer);
    }
    if (readyTimer !== undefined) {
      window.clearTimeout(readyTimer);
    }
  };
}

export function usePreload() {
  const [tasks, setTasks] = useState<PreloadTask[]>(() => initialTasks(readPreloadSettings()));
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(
    () => startPreloading(readPreloadSettings(), setTasks, setProgress, setReady),
    [],
  );

  return { ready, tasks, progress };
}
