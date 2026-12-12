import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { errorMessage } from "@/lib/errors";

export type SampleStreamStatus = "loading" | "live" | "error";

type SampleStreamState<T> = {
  samples: T[];
  status: SampleStreamStatus;
  error: string | null;
};

type SampleStreamOptions<T> = {
  eventName: string;
  historyCommand: string;
  getCachedSamples: () => T[] | null;
  historyLimit: number;
  gapMs: number;
};

type TimedSample = { sampledAt: number };

function trimTrailingRun<T extends TimedSample>(
  samples: T[],
  gapMs: number,
  historyLimit: number,
): T[] {
  let start = 0;

  for (let index = samples.length - 1; index > 0; index -= 1) {
    if (samples[index].sampledAt - samples[index - 1].sampledAt > gapMs) {
      start = index;
      break;
    }
  }

  const run = samples.slice(start);
  return run.length > historyLimit ? run.slice(run.length - historyLimit) : run;
}

function appendSample<T extends TimedSample>(
  samples: T[],
  sample: T,
  gapMs: number,
  historyLimit: number,
): T[] {
  const last = samples.at(-1);

  if (last && sample.sampledAt - last.sampledAt > gapMs) {
    return [sample];
  }

  const next = [...samples, sample];
  return next.length > historyLimit ? next.slice(next.length - historyLimit) : next;
}

function mergeSamples<T extends TimedSample>(
  history: T[],
  live: T[],
  gapMs: number,
  historyLimit: number,
): T[] {
  const byTime = new Map<number, T>();

  for (const sample of [...history, ...live]) {
    byTime.set(sample.sampledAt, sample);
  }

  return trimTrailingRun(
    [...byTime.values()].sort((left, right) => left.sampledAt - right.sampledAt),
    gapMs,
    historyLimit,
  );
}

/**
 * A module-level sample store. Switching screens never stops the event
 * listener or drops the history, and both live streams share one
 * implementation instead of two copies.
 */
export function createSampleStream<T extends TimedSample>({
  eventName,
  historyCommand,
  getCachedSamples,
  historyLimit,
  gapMs,
}: SampleStreamOptions<T>) {
  let state: SampleStreamState<T> | null = null;
  const listeners = new Set<() => void>();
  let connection: Promise<void> | null = null;
  let unlisten: (() => void) | undefined;

  function currentState(): SampleStreamState<T> {
    if (!state) {
      const cached = getCachedSamples() ?? [];
      state = {
        samples: cached,
        status: cached.length > 0 ? "live" : "loading",
        error: null,
      };
    }
    return state;
  }

  function setState(patch: Partial<SampleStreamState<T>>) {
    state = { ...currentState(), ...patch };
    for (const listener of listeners) {
      listener();
    }
  }

  function connect(): Promise<void> {
    connection ??= (async () => {
      setState({ error: null });

      try {
        if (!unlisten) {
          unlisten = await listen<T>(eventName, (event) => {
            setState({
              samples: appendSample(
                currentState().samples,
                event.payload,
                gapMs,
                historyLimit,
              ),
            });
          });
        }

        const history = await invoke<T[]>(historyCommand);
        setState({
          samples: mergeSamples(history, currentState().samples, gapMs, historyLimit),
          status: "live",
        });
      } catch (error) {
        setState({ status: "error", error: errorMessage(error) });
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

  return {
    subscribe,
    getSnapshot: currentState,
    retry: () => {
      void connect();
    },
    reset: () => {
      setState({ samples: [] });
    },
  };
}
