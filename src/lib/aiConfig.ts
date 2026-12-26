import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiKeysHydrated, cachedApiKey, queueApiKey } from "@/lib/aiKeys";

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
  /**
   * Whether the model accepts OpenAI-style tool definitions. Unknown models
   * stay optimistic; the agent falls back once if the provider rejects tools.
   */
  supportsTools: boolean;
  /** The provider's output cap, when it reports one. */
  maxOutputTokens?: number | null;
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
  maxTokens: number | "auto";
  /** True once the old 1024 default has been reviewed on this install. */
  maxTokensMigrated: boolean;
  /** Skip the confirmation card for validated agent action proposals. */
  autoApprove: boolean;
  /** Allow generated commands to change the Windows registry. */
  allowRegistry: boolean;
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

const STORAGE_KEY = "loupe-ai.ai.config.v1";
const LEGACY_STORAGE_KEY = "loupe-ai.openrouter.config.v1";
const CHANGE_EVENT = "loupe-ai:ai-config";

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
  {
    id: "openai/gpt-4o-mini",
    name: "GPT-4o mini",
    free: false,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 16384,
  },
  {
    id: "anthropic/claude-3.5-sonnet",
    name: "Claude 3.5 Sonnet",
    free: false,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 8192,
  },
  {
    id: "meta-llama/llama-3.1-8b-instruct",
    name: "Llama 3.1 8B",
    free: true,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 4096,
  },
];

const OPENCODE_MODELS: AiModel[] = [
  {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    free: false,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 8192,
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    free: false,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 8192,
  },
  {
    id: "kimi-k3",
    name: "Kimi K3",
    free: false,
    temperature: false,
    supportsTools: true,
    maxOutputTokens: 8192,
  },
];

const OPENCODE_GO_MODELS: AiModel[] = [
  ...OPENCODE_MODELS,
  {
    id: "step-5",
    name: "Step 5",
    free: false,
    temperature: true,
    supportsTools: true,
    maxOutputTokens: 8192,
  },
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

const DEFAULT_CONFIG: AiConfig = {
  provider: "openrouter",
  providers: {
    openrouter: defaultProviderSettings("openrouter"),
    opencode: defaultProviderSettings("opencode"),
    "opencode-go": defaultProviderSettings("opencode-go"),
  },
  temperature: 0.2,
  maxTokens: "auto",
  maxTokensMigrated: false,
  autoApprove: false,
  allowRegistry: false,
};

export const MIN_MAX_TOKENS = 512;
export const MAX_MAX_TOKENS = 8192;
const AUTO_MAX_TOKENS_FALLBACK = 4096;
const MODEL_REQUEST_TIMEOUT_MS = 30_000;

export function activeProvider(config: AiConfig): AiProviderSettings {
  return config.providers[config.provider];
}

/**
 * Resolves the output budget. Auto follows the selected model's reported
 * output cap and falls back to 4096 when the provider does not publish one.
 */
export function resolveMaxTokens(config: AiConfig): number {
  if (config.maxTokens !== "auto") {
    return Math.round(clamp(config.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS));
  }

  const settings = activeProvider(config);
  const model = settings.models.find((item) => item.id === settings.model);
  const cap = model?.maxOutputTokens ?? null;
  if (cap !== null && cap > 0) {
    return Math.round(clamp(cap, MIN_MAX_TOKENS, MAX_MAX_TOKENS));
  }

  return AUTO_MAX_TOKENS_FALLBACK;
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

/** Which OpenCode provider an `opencode.ai` base URL belongs to, if any. */
function openCodeProviderFor(baseUrl: string): AiProviderId | null {
  try {
    const url = new URL(baseUrl);
    if (!/(^|\.)opencode\.ai$/i.test(url.hostname)) {
      return null;
    }
    return url.pathname.toLowerCase().includes("/go") ? "opencode-go" : "opencode";
  } catch {
    return null;
  }
}

/**
 * Earlier builds had one editable provider, so the OpenCode key was often
 * pasted into the OpenRouter slot with an `opencode.ai` base URL (sometimes the
 * retired `zen` endpoint). Move that key to the dedicated provider, restore the
 * canonical endpoint, and strip the vendor prefix from the saved model id.
 */
function healLegacyOpenCodeConfig(
  providers: Record<AiProviderId, AiProviderSettings>,
  active: AiProviderId,
): { providers: Record<AiProviderId, AiProviderSettings>; provider: AiProviderId } {
  const openrouter = providers.openrouter;
  const target = openCodeProviderFor(openrouter.baseUrl);

  if (!target || !openrouter.apiKey) {
    return { providers, provider: active };
  }

  const existing = providers[target];
  const savedModel = openrouter.model.includes("/")
    ? openrouter.model.slice(openrouter.model.lastIndexOf("/") + 1)
    : openrouter.model;

  return {
    provider: active === "openrouter" ? target : active,
    providers: {
      ...providers,
      openrouter: defaultProviderSettings("openrouter"),
      [target]: {
        ...existing,
        apiKey: existing.apiKey || openrouter.apiKey,
        baseUrl: AI_PROVIDERS[target].defaultBaseUrl,
        model: savedModel.length > 0 ? savedModel : existing.model,
      },
    },
  };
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
    supportsTools?: unknown;
    maxOutputTokens?: unknown;
  };

  if (typeof model.id !== "string" || model.id.length === 0) {
    return null;
  }

  return {
    id: model.id,
    name: typeof model.name === "string" && model.name.length > 0 ? model.name : model.id,
    free: model.free === true,
    temperature: model.temperature !== false,
    supportsTools: model.supportsTools !== false,
    maxOutputTokens:
      typeof model.maxOutputTokens === "number" &&
      Number.isFinite(model.maxOutputTokens) &&
      model.maxOutputTokens > 0
        ? Math.round(model.maxOutputTokens)
        : null,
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
    supported_parameters?: unknown;
    top_provider?: { max_completion_tokens?: unknown };
  };
  if (typeof model.id !== "string" || model.id.length === 0) {
    return null;
  }

  const name = typeof model.name === "string" && model.name.length > 0 ? model.name : model.id;
  const looksFree = /(:free\b|\(free\))/i.test(`${model.id} ${name}`);
  const pricedFree =
    readPrice(model.pricing?.prompt) === 0 && readPrice(model.pricing?.completion) === 0;
  const parameters = Array.isArray(model.supported_parameters)
    ? model.supported_parameters.filter((item): item is string => typeof item === "string")
    : [];
  const outputCap = model.top_provider?.max_completion_tokens;

  return {
    id: model.id,
    name,
    free: model.free === true || looksFree || pricedFree,
    // A missing capability list is optimistic; a reported list that omits
    // temperature means the provider rejects it for this model.
    temperature: parameters.length === 0 || parameters.includes("temperature"),
    // An empty list means the provider did not report capabilities; keep the
    // model selectable and let the runtime fallback handle a rejection.
    supportsTools: parameters.length === 0 || parameters.includes("tools"),
    maxOutputTokens:
      typeof outputCap === "number" && Number.isFinite(outputCap) && outputCap > 0
        ? Math.round(outputCap)
        : null,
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
    capabilities?: { temperature?: unknown; tools?: unknown };
    limit?: { output?: unknown };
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
    supportsTools: model.capabilities?.tools !== false,
    maxOutputTokens:
      typeof model.limit?.output === "number" &&
      Number.isFinite(model.limit.output) &&
      model.limit.output > 0
        ? Math.round(model.limit.output)
        : null,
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
        .map((model) => {
          if (model.maxOutputTokens !== null && model.maxOutputTokens !== undefined) {
            return model;
          }
          const fallbackCap = fallback.models.find((item) => item.id === model.id)?.maxOutputTokens;
          return fallbackCap !== null && fallbackCap !== undefined
            ? { ...model, maxOutputTokens: fallbackCap }
            : model;
        })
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
    maxTokensMigrated?: unknown;
    autoApprove?: unknown;
    allowRegistry?: unknown;
  };

  const providers = Object.fromEntries(
    AI_PROVIDER_ORDER.map((id) => [
      id,
      normalizeProviderSettings(id, parsed.providers?.[id]),
    ]),
  ) as Record<AiProviderId, AiProviderSettings>;

  const healed = healLegacyOpenCodeConfig(
    providers,
    isProviderId(parsed.provider) ? parsed.provider : DEFAULT_CONFIG.provider,
  );

  return {
    provider: healed.provider,
    providers: healed.providers,
    temperature:
      typeof parsed.temperature === "number" && Number.isFinite(parsed.temperature)
        ? clamp(parsed.temperature, 0, 1)
        : DEFAULT_CONFIG.temperature,
    maxTokens:
      parsed.maxTokens === "auto"
        ? "auto"
        : typeof parsed.maxTokens === "number" && Number.isFinite(parsed.maxTokens)
          ? Math.round(clamp(parsed.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS))
          : DEFAULT_CONFIG.maxTokens,
    autoApprove: parsed.autoApprove === true,
    allowRegistry: parsed.allowRegistry === true,
    maxTokensMigrated: parsed.maxTokensMigrated === true,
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

type PersistedAiConfig = Omit<AiConfig, "providers"> & {
  providers: Record<AiProviderId, Omit<AiProviderSettings, "apiKey">>;
};

/**
 * Web storage must not hold API keys. The persisted copy omits key fields
 * entirely; the real values live in Windows Credential Manager.
 */
function withoutKeys(config: AiConfig): PersistedAiConfig {
  return {
    ...config,
    providers: Object.fromEntries(
      AI_PROVIDER_ORDER.map((id) => {
        const provider = config.providers[id];
        return [id, { baseUrl: provider.baseUrl, model: provider.model, models: provider.models }];
      }),
    ) as Record<AiProviderId, Omit<AiProviderSettings, "apiKey">>,
  };
}

function withCachedKeys(config: AiConfig): AiConfig {
  return {
    ...config,
    providers: Object.fromEntries(
      AI_PROVIDER_ORDER.map((id) => [
        id,
        { ...config.providers[id], apiKey: cachedApiKey(id) },
      ]),
    ) as Record<AiProviderId, AiProviderSettings>,
  };
}

/** Moves keys from an older localStorage snapshot into Credential Manager. */
function adoptStoredKeys(config: AiConfig): AiConfig {
  if (!apiKeysHydrated()) {
    return config;
  }

  return {
    ...config,
    providers: Object.fromEntries(
      AI_PROVIDER_ORDER.map((id) => {
        const stored = config.providers[id].apiKey;
        const cached = cachedApiKey(id);

        if (!cached && stored) {
          queueApiKey(id, stored);
          return [id, { ...config.providers[id], apiKey: stored }];
        }

        return [id, { ...config.providers[id], apiKey: cached }];
      }),
    ) as Record<AiProviderId, AiProviderSettings>,
  };
}

function persistConfig(config: AiConfig): void {
  if (!apiKeysHydrated()) {
    // Without the credential bridge, keep the existing snapshot rather than
    // writing a keyless copy that would discard the saved keys.
    return;
  }

  for (const id of AI_PROVIDER_ORDER) {
    const key = config.providers[id].apiKey;
    if (key !== cachedApiKey(id)) {
      queueApiKey(id, key);
    }
  }

  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...withoutKeys(config), maxTokensMigrated: true }),
    );
  } catch {
    // Storage can be unavailable (private mode, full quota); keep in-memory state.
  }
}

/**
 * 1024 was the old default. Reasoning models can spend that many tokens before
 * writing an answer, so an untouched saved config gets more room once.
 */
function migrateMaxTokens(config: AiConfig): AiConfig {
  if (config.maxTokensMigrated || config.maxTokens !== 1024) {
    return config;
  }

  try {
    const next = { ...config, maxTokens: DEFAULT_CONFIG.maxTokens, maxTokensMigrated: true };
    persistConfig(next);
    return next;
  } catch {
    return config;
  }
}

export function loadConfig(): AiConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const loaded = adoptStoredKeys(normalizeConfig(JSON.parse(raw)));
      const migrated = migrateMaxTokens(loaded);
      // Rewrite immediately so a legacy key does not stay in web storage.
      if (migrated === loaded) {
        persistConfig(loaded);
      }
      if (apiKeysHydrated()) {
        try {
          window.localStorage.removeItem(LEGACY_STORAGE_KEY);
        } catch {
          // Storage can be unavailable.
        }
      }
      return migrated;
    }
  } catch {
    // Fall through to the legacy key or defaults.
  }

  const migrated = migrateLegacyConfig();
  if (migrated) {
    const adopted = adoptStoredKeys(migrated);
    const next = migrateMaxTokens(adopted);
    if (next === adopted) {
      persistConfig(adopted);
    }
    if (apiKeysHydrated()) {
      try {
        // The legacy snapshot carries a raw key; it must not stay in web storage.
        window.localStorage.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // Storage can be unavailable.
      }
    }
    return next;
  }

  return withCachedKeys(DEFAULT_CONFIG);
}

export function saveConfig(config: AiConfig): void {
  persistConfig(config);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Re-reads keys after Credential Manager hydration finishes. */
export function refreshAiConfig(): void {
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
  const apiKey = settings.apiKey.trim();
  const url = joinProviderUrl(settings.baseUrl, provider.modelsPath);

  let payload: { data?: unknown } = {};

  if (provider.transport === "native") {
    // OpenCode rejects the WebView origin, so the request goes through Rust.
    const body = await invoke<string>("ai_models", {
      url,
      apiKey: apiKey || null,
      provider: provider.label,
    });

    try {
      payload = JSON.parse(body) as { data?: unknown };
    } catch {
      throw new TypeError(`Unexpected response from ${provider.label}`);
    }
  } else {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), MODEL_REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `${provider.label} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
        );
      }

      payload = (await response.json()) as { data?: unknown };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new Error(`${provider.label} did not respond in time.`);
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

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
