import { ArrowsClockwiseIcon, EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { Button } from "@/components/primitives/Button";
import {
  AI_PROVIDER_ORDER,
  AI_PROVIDERS,
  MAX_MAX_TOKENS,
  MIN_MAX_TOKENS,
  activeProvider,
  fetchAiModels,
  resolveMaxTokens,
  updateActiveProvider,
  useAiConfig,
} from "@/lib/aiConfig";
import { flushApiKey } from "@/lib/aiKeys";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

export function AiSettingsFields() {
  const { config, setConfig } = useAiConfig();
  const provider = AI_PROVIDERS[config.provider];
  const settings = activeProvider(config);
  const isAuto = config.maxTokens === "auto";
  const autoTokens = resolveMaxTokens({ ...config, maxTokens: "auto" });
  const [showKey, setShowKey] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);

  // A key revealed for one provider should not stay visible after switching.
  useEffect(() => {
    setShowKey(false);
  }, [config.provider]);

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
      setStatus(errorMessage(cause));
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
              onBlur={() => flushApiKey(config.provider)}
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

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="ai-max-tokens"
              className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase"
            >
              Max tokens
            </label>
            <button
              type="button"
              aria-pressed={isAuto}
              onClick={() => setConfig({ ...config, maxTokens: isAuto ? autoTokens : "auto" })}
              className={cn(
                "inline-flex h-6 items-center border px-2 font-mono text-[9px] tracking-wide uppercase transition-colors duration-[120ms] ease-soft focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                isAuto
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-surface-muted hover:text-foreground",
              )}
            >
              Auto
            </button>
          </div>
          <input
            id="ai-max-tokens"
            type="number"
            min={MIN_MAX_TOKENS}
            max={MAX_MAX_TOKENS}
            step={64}
            value={isAuto ? autoTokens : config.maxTokens}
            disabled={isAuto}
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
            onBlur={() => {
              if (typeof config.maxTokens !== "number") {
                return;
              }
              const clamped = Math.min(
                MAX_MAX_TOKENS,
                Math.max(MIN_MAX_TOKENS, Math.round(config.maxTokens)),
              );
              if (clamped !== config.maxTokens) {
                setConfig({ ...config, maxTokens: clamped });
              }
            }}
            className="w-full border border-border bg-surface-muted px-3 py-2 font-mono text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">
          {isAuto
            ? `Auto uses up to ${autoTokens.toLocaleString()} tokens for this model.`
            : `Includes reasoning tokens. Minimum ${MIN_MAX_TOKENS}.`}
        </p>

        <div className="flex items-start justify-between gap-3 border-t border-border-subtle pt-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Auto mode
            </span>
            <span className="text-[10px] leading-4 text-muted-foreground">
              {config.autoApprove
                ? "Validated service, process, and generated commands run without the approval card. Blocked commands are still refused."
                : "Actions and generated commands ask for approval before they run."}
            </span>
            {config.autoApprove ? (
              <span className="text-[10px] leading-4 text-warning">
                Generated commands can delete files or change the system without a card.
                Blocked commands are refused. Every decision is logged locally.
              </span>
            ) : null}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.autoApprove}
            aria-label="Auto mode"
            onClick={() => setConfig({ ...config, autoApprove: !config.autoApprove })}
            className={cn(
              "inline-flex h-6 shrink-0 items-center border px-2 font-mono text-[9px] tracking-wide uppercase transition-colors duration-[120ms] ease-soft focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              config.autoApprove
                ? "border-warning/60 bg-warning/10 text-warning"
                : "border-border text-muted-foreground hover:bg-surface-muted hover:text-foreground",
            )}
          >
            {config.autoApprove ? "On" : "Off"}
          </button>
        </div>

        <div className="flex items-start justify-between gap-3 border-t border-border-subtle pt-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Registry changes
            </span>
            <span className="text-[10px] leading-4 text-muted-foreground">
              {config.allowRegistry
                ? "Generated commands can add, change, or delete registry keys and values."
                : "Generated commands cannot change the registry. Reads are still allowed."}
            </span>
            {config.allowRegistry ? (
              <span className="text-[10px] leading-4 text-critical">
                Registry edits can break Windows or apps. Use only for a direct request. Every
                command is reviewed and logged locally.
              </span>
            ) : null}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.allowRegistry}
            aria-label="Allow registry changes"
            onClick={() => setConfig({ ...config, allowRegistry: !config.allowRegistry })}
            className={cn(
              "inline-flex h-6 shrink-0 items-center border px-2 font-mono text-[9px] tracking-wide uppercase transition-colors duration-[120ms] ease-soft focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              config.allowRegistry
                ? "border-critical/60 bg-critical/10 text-critical"
                : "border-border text-muted-foreground hover:bg-surface-muted hover:text-foreground",
            )}
          >
            {config.allowRegistry ? "On" : "Off"}
          </button>
        </div>
      </div>

      <p
        className={`text-[11px] leading-4 ${statusError ? "text-critical" : "text-muted-foreground"}`}
      >
        {status ??
          (provider.transport === "native"
            ? "Saved locally. Leave the key blank to use the OpenCode key already signed in on this PC."
            : "Saved locally in this app. The key is sent only to the selected provider.")}
      </p>
    </div>
  );
}
