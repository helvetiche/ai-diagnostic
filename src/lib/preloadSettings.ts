export type PreloadTaskId = "printers" | "logs" | "resources" | "thermals";

export type PreloadTaskOption = {
  id: PreloadTaskId;
  label: string;
  detail: string;
};

export const PRELOAD_TASK_OPTIONS: PreloadTaskOption[] = [
  {
    id: "printers",
    label: "Printers and devices",
    detail: "Installed printers, shared queues, saved devices",
  },
  {
    id: "logs",
    label: "System logs",
    detail: "Reliability records, events, devices, storage",
  },
  {
    id: "resources",
    label: "Resource samples",
    detail: "CPU, memory, GPU, disk, network",
  },
  {
    id: "thermals",
    label: "Thermal sensors",
    detail: "CPU and GPU temperatures",
  },
];

export type PreloadSettings = Record<PreloadTaskId, boolean>;

const STORAGE_KEY = "loupe-ai.preload";

export const DEFAULT_PRELOAD_SETTINGS: PreloadSettings = {
  printers: true,
  logs: true,
  resources: true,
  thermals: true,
};

function readEnabled(record: Partial<Record<PreloadTaskId, unknown>>, id: PreloadTaskId) {
  return typeof record[id] === "boolean" ? (record[id] as boolean) : true;
}

export function readPreloadSettings(): PreloadSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_PRELOAD_SETTINGS };
    }

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_PRELOAD_SETTINGS };
    }

    const record = parsed as Partial<Record<PreloadTaskId, unknown>>;
    return {
      printers: readEnabled(record, "printers"),
      logs: readEnabled(record, "logs"),
      resources: readEnabled(record, "resources"),
      thermals: readEnabled(record, "thermals"),
    };
  } catch {
    return { ...DEFAULT_PRELOAD_SETTINGS };
  }
}

export function storePreloadSettings(settings: PreloadSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be blocked; the in-memory settings still apply for this session.
  }
}
