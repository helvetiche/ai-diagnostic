export type Cached<T> = {
  value: T;
  cached: boolean;
  /** Capture time in epoch milliseconds. */
  at: number;
};

type Entry = {
  value: unknown;
  at: number;
};

export type TtlCache = Map<string, Entry>;

export function createCache(): TtlCache {
  return new Map();
}

/**
 * Reads through a per-run TTL cache. Caching saves probe time; it does not
 * save tokens, because every result still enters the message history.
 */
export async function cached<T>(
  cache: TtlCache,
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
): Promise<Cached<T>> {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.at <= ttlMs) {
    return { value: entry.value as T, cached: true, at: entry.at };
  }

  const value = await load();
  const at = Date.now();
  cache.set(key, { value, at });
  return { value, cached: false, at };
}
