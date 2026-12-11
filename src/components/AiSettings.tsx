import { ArrowsClockwiseIcon, EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { useState } from "react";

import { Button } from "@/components/primitives/Button";
import {
  AI_PROVIDER_ORDER,
  AI_PROVIDERS,
  activeProvider,
  fetchAiModels,
  updateActiveProvider,
  useAiConfig,
} from "@/lib/aiConfig";
import { cn } from "@/lib/utils";

export function AiSettingsFields() {
  const { config, setConfig } = useAiConfig();
  const provider = AI_PROVIDERS[config.provider];
  const settings = activeProvider(config);
  const [showKey, setShowKey] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);

  async function refreshModels() {
    const providerId = config.provider;
    const target = AI_PROVIDERS[providerId];
    setFetching(true);
    setStatus(null);
    setStatusError(false);

    try {
      const models = await fetchAiModels(config);

      setConfig((current) => {
        const existing = current.providers[providerId];

        return {
          ...current,
          providers: {
            ...current.providers,
            [providerId]: {
              ...existing,
              models,
              model: models.some((model) => model.id === existing.model)
                ? existing.model
                : (models[0]?.id ?? existing.model),
            },
          },
        };
      });
      setStatus(`Loaded ${models.length} models from ${target.label}.`);
    } catch (cause) {
      setStatusError(true);
      setStatus(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setFetching(false);
    }
  }

  const listId = `ai-model-options-${config.provider}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
          Provider
        </span>
        <div className="grid grid-cols-3 border border-border" role="group" aria-label="AI provider">
          {AI_PROVIDER_ORDER.map((id) => {
            const item = AI_PROVIDERS[id];
            const isActive = config.provider === id;

            return (
              <button
                key={id}
                type="button"
                aria-pressed={isActive}
                onClick={() => {
                  setStatus(null);
                  setConfig({ ...config, provider: id });
                }}
                className={cn(
                  "h-9 border-r border-border px-2 font-mono text-[10px] last:border-r-0 transition-colors duration-[120ms] ease-soft",
                  isActive
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
                )}
              >
                {item.shortLabel}
              </button>
            );
          })}
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">{provider.note}</p>
      </div>

      <div className="grid gap-3">
        <div className="flex flex-col gap-1.5">
          <span
            id="ai-api-key-label"
            className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
          >
            {provider.label} API key
          </span>
          <div className="flex gap-2">
            <input
              type={showKey ? "text" : "password"}
              aria-labelledby="ai-api-key-label"
              value={settings.apiKey}
              onChange={(event) =>
                setConfig(updateActiveProvider(config, { apiKey: event.target.value }))
              }
              placeholder={provider.keyPlaceholder}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:outline-none"
            />
            <button
              type="button"
              aria-label={showKey ? "Hide API key" : "Show API key"}
              onClick={() => setShowKey((value) => !value)}
              className="border border-border px-2 text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface-muted hover:text-foreground"
            >
              {showKey ? (
                <EyeSlashIcon size={13} aria-hidden="true" />
              ) : (
                <EyeIcon size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            Base URL
          </span>
          <input
            type="url"
            value={settings.baseUrl}
            onChange={(event) =>
              setConfig(updateActiveProvider(config, { baseUrl: event.target.value }))
            }
            spellCheck={false}
            className="w-full border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none"
          />
        </label>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="ai-model-input"
            className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
          >
            Model
          </label>
          <div className="flex gap-2">
            <input
              id="ai-model-input"
              list={listId}
              value={settings.model}
              onChange={(event) =>
                setConfig(updateActiveProvider(config, { model: event.target.value }))
              }
              spellCheck={false}
              className="min-w-0 flex-1 border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none"
            />
            <datalist id={listId}>
              {settings.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </datalist>
            <Button type="button" onClick={() => void refreshModels()} disabled={fetching}>
              <ArrowsClockwiseIcon size={12} aria-hidden="true" />
              {fetching ? "Loading" : "Fetch models"}
            </Button>
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="flex items-baseline justify-between font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            Temperature
            <span className="text-foreground">{config.temperature.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={config.temperature}
            onChange={(event) =>
              setConfig({ ...config, temperature: Number(event.target.value) })
            }
            className="h-2 w-full cursor-pointer appearance-none bg-surface-muted accent-primary"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            Max tokens
          </span>
          <input
            type="number"
            min={64}
            max={8192}
            step={64}
            value={config.maxTokens}
            onChange={(event) => {
              const raw = event.target.value;
              if (raw.trim() === "") {
                return;
              }
              const parsed = Number(raw);
              if (!Number.isFinite(parsed)) {
                return;
              }
              setConfig({ ...config, maxTokens: parsed });
            }}
            className="w-full border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none"
          />
        </label>
      </div>

      <p
        className={`text-[11px] leading-4 ${statusError ? "text-critical" : "text-muted-foreground"}`}
      >
        {status ??
          "Saved locally in this app. The key is sent only to the selected provider."}
      </p>
    </div>
  );
}
