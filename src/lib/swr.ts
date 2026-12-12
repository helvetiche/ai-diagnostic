/**
 * Probe snapshots are read once per screen visit and refreshed on demand.
 * Refetching on focus, reconnect, or stale data only repeats work the screens
 * already do explicitly.
 */
export const SNAPSHOT_SWR_OPTIONS = {
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  revalidateIfStale: false,
  dedupingInterval: 60_000,
};
