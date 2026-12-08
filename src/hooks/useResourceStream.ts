import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ResourceSample } from "@/types/resources";

import { preloadCache } from "@/lib/preloadCache";

const HISTORY_LIMIT = 120;
const GAP_MS = 5000;

export type ResourceStreamStatus = "loading" | "live" | "paused" | "error";

type ResourceStreamState = {
  samples: ResourceSample[];
  status: ResourceStreamStatus;
  error: string | null;
};

function trimTrailingRun(samples: ResourceSample[]): ResourceSample[] {
  let start = 0;

  for (let index = samples.length - 1; index > 0; index -= 1) {
    if (samples[index].sampledAt - samples[index - 1].sampledAt > GAP_MS) {
      start = index;
      break;
    }
  }

  const run = samples.slice(start);
  return run.length > HISTORY_LIMIT ? run.slice(run.length - HISTORY_LIMIT) : run;
}

function appendSample(samples: ResourceSample[], sample: ResourceSample): ResourceSample[] {
  const last = samples.at(-1);

  if (last && sample.sampledAt - last.sampledAt > GAP_MS) {
    return [sample];
  }

  const next = [...samples, sample];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

function mergeSamples(history: ResourceSample[], live: ResourceSample[]): ResourceSample[] {
  const byTime = new Map<number, ResourceSample>();

  for (const sample of [...history, ...live]) {
    byTime.set(sample.sampledAt, sample);
  }

  return trimTrailingRun(
    [...byTime.values()].sort((left, right) => left.sampledAt - right.sampledAt),
  );
}

/*
 * The samples live in a module-level store instead of component state so
 * switching screens never stops the event listener or drops the history.
 */
let state: ResourceStreamState | null = null;
const listeners = new Set<() => void>();
let connection: Promise<void> | null = null;
let unlisten: (() => void) | undefined;

function currentState(): ResourceStreamState {
  if (!state) {
    const cached = preloadCache.resourceSamples ?? [];
    state = {
      samples: cached,
      status: cached.length > 0 ? "live" : "loading",
      error: null,
    };
  }
  return state;
}

function setState(patch: Partial<ResourceStreamState>) {
  state = { ...currentState(), ...patch };
  for (const listener of listeners) {
    listener();
  }
}

function getSnapshot(): ResourceStreamState {
  return currentState();
}

function connect(): Promise<void> {
  connection ??= (async () => {
    setState({ error: null });

    try {
      if (!unlisten) {
        unlisten = await listen<ResourceSample>("resource:sample", (event) => {
          setState({ samples: appendSample(currentState().samples, event.payload) });
        });
      }

      const history = await invoke<ResourceSample[]>("resource_history");
      setState({
        samples: mergeSamples(history, currentState().samples),
        status: "live",
      });
    } catch (error) {
      setState({
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      connection = null;
    }
  })();

  return connection;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void connect();

  return () => {
    listeners.delete(listener);
  };
}

export function useResourceStream() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);

  return {
    samples: snapshot.samples,
    status: snapshot.status,
    error: snapshot.error,
    retry: () => {
      void connect();
    },
  };
}
