import { useSyncExternalStore } from "react";

import { createSampleStream, type SampleStreamStatus } from "@/lib/sampleStream";
import { preloadCache } from "@/lib/preloadCache";
import type { ResourceSample } from "@/types/resources";

export type ResourceStreamStatus = SampleStreamStatus;

const stream = createSampleStream<ResourceSample>({
  eventName: "resource:sample",
  historyCommand: "resource_history",
  getCachedSamples: () => preloadCache.resourceSamples,
  historyLimit: 120,
  gapMs: 5000,
});

export function useResourceStream() {
  const snapshot = useSyncExternalStore(stream.subscribe, stream.getSnapshot);

  return {
    samples: snapshot.samples,
    status: snapshot.status,
    error: snapshot.error,
    retry: stream.retry,
  };
}
