import { useCallback, useEffect, useRef, useState } from "react";

export type AiProviderId = "openrouter" | "opencode" | "opencode-go";

export type AiModel = {
  id: string;
  name: string;
  free: boolean;
  /**
   * Most chat-completions models accept `temperature`, but reasoning models
   * such as the GPT and Claude families reject it. `false` means omit it.
   */
  temperature: boolean;
};

export type AiProviderSettings = {
  apiKey: string;
  baseUrl: string;
  model: string;
  models: AiModel[];
};

export type AiConfig = {
  provider: AiProviderId;
  providers: Record<AiProviderId, AiProviderSettings>;
  temperature: number;
  maxTokens: number;
};

export type AiProvider = {
  id: AiProviderId;
  label: string;
  shortLabel: string;
  keyPlaceholder: string;
  defaultBaseUrl: string;
  modelsPath: string;
  chatPath: string;
  /** Browser fetch works for OpenRouter; OpenCode has no CORS and uses Rust. */
  transport: "fetch" | "native";
  needsSession: boolean;
  note: string;
};

const STORAGE_KEY = "wit-rcs.ai.config.v1";
const LEGACY_STORAGE_KEY = "wit-rcs.openrouter.config.v1";
const CHANGE_EVENT = "wit-rcs:ai-config";

export const AI_PROVIDER_ORDER: AiProviderId[] = ["openrouter", "opencode", "opencode-go"];

export const AI_PROVIDERS: Record<AiProviderId, AiProvider> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    shortLabel: "OpenRouter",
    keyPlaceholder: "sk-or-…",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    modelsPath: "/models",
    chatPath: "/chat/completions",
    transport: "fetch",
    needsSession: false,
    note: "Any chat model OpenRouter offers, billed to your OpenRouter account.",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    shortLabel: "OpenCode",
    keyPlaceholder: "oc_sk_…",
    defaultBaseUrl: "https://opencode.ai/inference",
    modelsPath: "/v1/models",
    chatPath: "/openai/v1/chat/completions",
    transport: "native",
    needsSession: false,
    note: "OpenCode Models paid from your Console balance. Free-tier and Messages/Responses-only models are hidden here.",
  },
  "opencode-go": {
    id: "opencode-go",
    label: "OpenCode Go",
    shortLabel: "Go",
    keyPlaceholder: "oc_sk_…",
    defaultBaseUrl: "https://opencode.ai/inference/go",
    modelsPath: "/v1/models",
    chatPath: "/openai/v1/chat/completions",
    transport: "native",
    needsSession: true,
    note: "Go subscription models. Intended for coding-agent traffic; OpenCode routes these with a per-conversation session header.",
  },
};

const OPENROUTER_MODELS: AiModel[] = [
  { id: "openai/gpt-4o-mini", name: "GPT-4o mini", free: false, temperature: true },
  { id: "anthropic/claude-3.5-sonnet", name: "Claude 3.5 Sonnet", free: false, temperature: true },
  {
    id: "meta-llama/llama-3.1-8b-instruct",
    name: "Llama 3.1 8B",
    free: true,
    temperature: true,
  },
];

const OPENCODE_MODELS: AiModel[] = [
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", free: false, temperature: true },
  { id: "glm-5.3", name: "GLM-5.3", free: false, temperature: true },
  { id: "kimi-k3", name: "Kimi K3", free: false, temperature: false },
];

const OPENCODE_GO_MODELS: AiModel[] = [
  ...OPENCODE_MODELS,
  { id: "step-5", name: "Step 5", free: false, temperature: true },
];

function defaultProviderSettings(id: AiProviderId): AiProviderSettings {
  const provider = AI_PROVIDERS[id];
  const models =
    id === "openrouter"
      ? OPENROUTER_MODELS
      : id === "opencode-go"
        ? OPENCODE_GO_MODELS
        : OPENCODE_MODELS;

  return {
    apiKey: "",
    baseUrl: provider.defaultBaseUrl,
    model: models[0]?.id ?? "",
    models,
  };
}

export const DEFAULT_CONFIG: AiConfig = {
  provider: "openrouter",
  providers: {
    openrouter: defaultProviderSettings("openrouter"),
    opencode: defaultProviderSettings("opencode"),
    "opencode-go": defaultProviderSettings("opencode-go"),
  },
  temperature: 0.2,
  maxTokens: 1024,
};

export function activeProvider(config: AiConfig): AiProviderSettings {
  return config.providers[config.provider];
}

export function updateActiveProvider(
  config: AiConfig,
  patch: Partial<AiProviderSettings>,
): AiConfig {
  return {
    ...config,
    providers: {
      ...config.providers,
      [config.provider]: { ...config.providers[config.provider], ...patch },
    },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && value in AI_PROVIDERS;
}

function readPrice(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (typeof value === "object" && value !== null && "price" in value) {
    return readPrice((value as { price?: unknown }).price);
  }

  return null;
}

function parseStoredModel(value: unknown): AiModel | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const model = value as {
    id?: unknown;
    name?: unknown;
    free?: unknown;
    temperature?: unknown;
  };

  if (typeof model.id !== "string" || model.id.length === 0) {
    return null;
  }

  return {
    id: model.id,
    name: typeof model.name === "string" && model.name.length > 0 ? model.name : model.id,
    free: model.free === true,
    temperature: model.temperature !== false,
  };
}

function parseOpenRouterModel(value: unknown): AiModel | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const model = value as {
    id?: unknown;
    name?: unknown;
    free?: unknown;
    pricing?: { prompt?: unknown; completion?: unknown };
  };
  if (typeof model.id !== "string" || model.id.length === 0) {
    return null;
  }

  const name = typeof model.name === "string" && model.name.length > 0 ? model.name : model.id;
  const looksFree = /(:free\b|\(free\))/i.test(`${model.id} ${name}`);
  const pricedFree =
    readPrice(model.pricing?.prompt) === 0 && readPrice(model.pricing?.completion) === 0;

  return {
    id: model.id,
    name,
    free: model.free === true || looksFree || pricedFree,
    temperature: true,
  };
}

function parseOpenCodeModel(value: unknown, provider: AiProviderId): AiModel | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const model = value as {
    id?: unknown;
    name?: unknown;
    type?: unknown;
    cost?: { text?: { input?: unknown; output?: unknown } };
    capabilities?: { temperature?: unknown };
    api?: Record<string, unknown>;
  };

  if (typeof model.id !== "string" || model.id.length === 0) {
    return null;
  }

  if (typeof model.type === "string" && model.type !== "chat") {
    return null;
  }

  // Console serves each model on its native API family. This client speaks
  // chat completions, so hide models that only expose Messages or Responses.
  // Go translates every text model to chat completions.
  if (provider === "opencode") {
    const api = model.api;
    if (typeof api !== "object" || api === null || !("chat-completions" in api)) {
      return null;
    }
  }

  const input = readPrice(model.cost?.text?.input);
  const output = readPrice(model.cost?.text?.output);
  const free = input === 0 && output === 0;

  // Console free-tier chat models are rejected for non-OpenCode clients.
  if (provider === "opencode" && free) {
    return null;
  }

  return {
    id: model.id,
    name: typeof model.name === "string" && model.name.length > 0 ? model.name : model.id,
    free,
    temperature: model.capabilities?.temperature !== false,
  };
}

function normalizeProviderSettings(
  id: AiProviderId,
  value: unknown,
): AiProviderSettings {
  const fallback = defaultProviderSettings(id);

  if (typeof value !== "object" || value === null) {
    return fallback;
  }

  const parsed = value as {
    apiKey?: unknown;
    baseUrl?: unknown;
    model?: unknown;
    models?: unknown;
  };

  const models = Array.isArray(parsed.models)
    ? parsed.models
        .map(parseStoredModel)
        .filter((model): model is AiModel => model !== null)
    : fallback.models;

  return {
    apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
    baseUrl:
      typeof parsed.baseUrl === "string" && parsed.baseUrl.trim().length > 0
        ? parsed.baseUrl.trim()
        : fallback.baseUrl,
    model:
      typeof parsed.model === "string" && parsed.model.length > 0
        ? parsed.model
        : (models[0]?.id ?? fallback.model),
    models: models.length > 0 ? models : fallback.models,
  };
}

function normalizeConfig(value: unknown): AiConfig {
  if (typeof value !== "object" || value === null) {
    return DEFAULT_CONFIG;
  }

  const parsed = value as {
    provider?: unknown;
    providers?: Record<string, unknown>;
    temperature?: unknown;
    maxTokens?: unknown;
  };

  const providers = Object.fromEntries(
    AI_PROVIDER_ORDER.map((id) => [
      id,
      normalizeProviderSettings(id, parsed.providers?.[id]),
    ]),
  ) as Record<AiProviderId, AiProviderSettings>;

  return {
    provider: isProviderId(parsed.provider) ? parsed.provider : DEFAULT_CONFIG.provider,
    providers,
    temperature:
      typeof parsed.temperature === "number" && Number.isFinite(parsed.temperature)
        ? clamp(parsed.temperature, 0, 1)
        : DEFAULT_CONFIG.temperature,
    maxTokens:
      typeof parsed.maxTokens === "number" && Number.isFinite(parsed.maxTokens)
        ? Math.round(clamp(parsed.maxTokens, 64, 8192))
        : DEFAULT_CONFIG.maxTokens,
  };
}

function migrateLegacyConfig(): AiConfig | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as {
      apiKey?: unknown;
      baseUrl?: unknown;
      model?: unknown;
      models?: unknown;
      temperature?: unknown;
      maxTokens?: unknown;
    };

    return normalizeConfig({
      provider: "openrouter",
      providers: {
        openrouter: {
          apiKey: parsed.apiKey,
          baseUrl: parsed.baseUrl,
          model: parsed.model,
          models: parsed.models,
        },
      },
      temperature: parsed.temperature,
      maxTokens: parsed.maxTokens,
    });
  } catch {
    return null;
  }
}

export function loadConfig(): AiConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return normalizeConfig(JSON.parse(raw));
    }
  } catch {
    // Fall through to the legacy key or defaults.
  }

  const migrated = migrateLegacyConfig();
  if (migrated) {
    saveConfig(migrated);
    return migrated;
  }

  return DEFAULT_CONFIG;
}

export function saveConfig(config: AiConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage can be unavailable (private mode, full quota); keep in-memory state.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useAiConfig() {
  const [config, setConfigState] = useState<AiConfig>(() => loadConfig());
  const configRef = useRef(config);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    function sync() {
      setConfigState(loadConfig());
    }

    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const setConfig = useCallback((next: AiConfig | ((current: AiConfig) => AiConfig)) => {
    const value = typeof next === "function" ? next(configRef.current) : next;
    configRef.current = value;
    saveConfig(value);
    setConfigState(value);
  }, []);

  return { config, setConfig } as const;
}

export function joinProviderUrl(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}${path}`;
}

export async function fetchAiModels(config: AiConfig): Promise<AiModel[]> {
  const provider = AI_PROVIDERS[config.provider];
  const settings = activeProvider(config);
  const response = await fetch(joinProviderUrl(settings.baseUrl, provider.modelsPath), {
    headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey.trim()}` } : undefined,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `${provider.label} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
    );
  }

  const payload = (await response.json()) as { data?: unknown };
  if (!Array.isArray(payload.data)) {
    throw new TypeError(`Unexpected response from ${provider.label}`);
  }

  const parse =
    provider.transport === "fetch"
      ? parseOpenRouterModel
      : (item: unknown) => parseOpenCodeModel(item, config.provider);

  const models = payload.data.map(parse).filter((model): model is AiModel => model !== null);

  if (models.length === 0) {
    throw new Error(
      `${provider.label} returned no chat models this app can call. Check the key and plan.`,
    );
  }

  return models;
}
