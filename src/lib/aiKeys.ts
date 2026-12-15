import { invoke } from "@tauri-apps/api/core";

import type { AiProviderId } from "@/lib/aiConfig";

const PROVIDERS: AiProviderId[] = ["openrouter", "opencode", "opencode-go"];
const SAVE_DELAY_MS = 400;

let cache: Partial<Record<AiProviderId, string>> = {};
const timers = new Map<AiProviderId, number>();
const pending = new Map<AiProviderId, string>();
let hydrated = false;

/** Loads provider keys from Windows Credential Manager before React mounts. */
export async function hydrateApiKeys(): Promise<void> {
  try {
    const keys = await invoke<Record<string, string>>("ai_keys_load");

    cache = {};
    for (const id of PROVIDERS) {
      const key = keys[id];
      if (key) {
        cache[id] = key;
      }
    }
    hydrated = true;
  } catch {
    // A plain browser preview has no Tauri bridge. Keep web-storage keys.
    hydrated = false;
  }
}

export function apiKeysHydrated(): boolean {
  return hydrated;
}

export function cachedApiKey(id: AiProviderId): string {
  return cache[id] ?? "";
}

/**
 * Saves a key after a short pause so typing a key does not write the Windows
 * credential store on every keystroke. An empty key deletes the entry.
 */
export function queueApiKey(id: AiProviderId, key: string): void {
  cache[id] = key;
  pending.set(id, key);

  const existing = timers.get(id);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }

  timers.set(
    id,
    window.setTimeout(() => {
      timers.delete(id);
      void flushKey(id);
    }, SAVE_DELAY_MS),
  );
}

async function flushKey(id: AiProviderId): Promise<void> {
  const key = pending.get(id);
  if (key === undefined) {
    return;
  }

  pending.delete(id);

  try {
    await invoke("ai_key_save", { provider: id, key });
  } catch {
    // Keep the in-memory value for this session; the next edit retries.
  }
}

/** Writes a pending key immediately, for example when the input loses focus. */
export function flushApiKey(id: AiProviderId): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timers.delete(id);
  }

  void flushKey(id);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const id of [...pending.keys()]) {
      void flushKey(id);
    }
  });
}
