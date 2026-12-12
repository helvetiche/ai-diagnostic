import { useSyncExternalStore } from "react";

import { createSampleStream, type SampleStreamStatus } from "@/lib/sampleStream";
import { preloadCache } from "@/lib/preloadCache";
import type { ThermalSample } from "@/types/thermal";

export type ThermalStreamStatus = SampleStreamStatus;

const stream = createSampleStream<ThermalSample>({
  eventName: "thermal:sample",
  historyCommand: "thermal_history",
  getCachedSamples: () => preloadCache.thermalSamples,
  historyLimit: 300,
  gapMs: 10_000,
});

export function useThermalStream() {
  const snapshot = useSyncExternalStore(stream.subscribe, stream.getSnapshot);

  return {
    samples: snapshot.samples,
    status: snapshot.status,
    error: snapshot.error,
    retry: stream.retry,
    reset: stream.reset,
  };
}
