import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import {
  AppWindowIcon,
  CaretDownIcon,
  ClockIcon,
  LaptopIcon,
  WindowsLogoIcon,
} from "@phosphor-icons/react";
import useSWR from "swr";

import { Meter } from "@/components/primitives/Meter";
import { useShellStats } from "@/hooks/useShellStats";
import { formatBytes, formatPercent, formatUptime } from "@/lib/format";
import { loadTone, loadToneClass } from "@/lib/loadLevel";
import { setPendingLogSection } from "@/lib/logSection";
import { NAV_ITEMS, type NavChild, type ScreenId } from "@/lib/navigation";
import { preloadCache } from "@/lib/preloadCache";
import { SNAPSHOT_SWR_OPTIONS } from "@/lib/swr";
import { cn } from "@/lib/utils";
import type { LogsSnapshot } from "@/types/logs";
import type { ResourceSample } from "@/types/resources";

const toKb = (value: number) => `${(Math.max(value, 0) / 1024).toFixed(2)}kb`;

function QuickMetric({
  label,
  value,
  title,
}: {
  label: string;
  value: number | null;
  title?: string;
}) {
  const live = value !== null && Number.isFinite(value) ? value : null;

  return (
    <div className="min-w-0" title={title}>
      <div className="flex items-baseline justify-between gap-1 font-mono text-[9px] font-semibold leading-4 uppercase tabular-nums">
        <span className="text-muted-foreground">{label}</span>
        <span className={live === null ? "text-muted-foreground" : loadToneClass(live)}>
          {live === null ? "—" : formatPercent(live)}
        </span>
      </div>
      <Meter
        className="mt-1 gap-0.5"
        label={`${label} load`}
        value={live}
        tone={live === null ? "neutral" : loadTone(live)}
      />
    </div>
  );
}

function NetMetric({ download, upload }: { download: number; upload: number }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-1 font-mono text-[9px] font-semibold leading-4 uppercase tabular-nums">
        <span className="text-muted-foreground">net</span>
        <span className="text-success">↓{toKb(download)}</span>
      </div>
      <p className="mt-1 text-right font-mono text-[9px] font-semibold leading-3 uppercase tabular-nums text-[#3b5a78] dark:text-[#9dbcd8]">
        ↑{toKb(upload)}
      </p>
    </div>
  );
}

function ShellStats({ resource }: { resource: ResourceSample | null }) {
  if (!resource) {
    return (
      <div
        className="grid grid-cols-2 border border-border [&>div]:border-border-subtle [&>div]:p-2 [&>div:nth-child(-n+2)]:border-b [&>div:nth-child(odd)]:border-r"
        aria-hidden="true"
      >
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex flex-col gap-1.5 p-2">
            <span className="h-2 w-10 animate-pulse bg-surface-muted" />
            <span className="h-1.5 w-full animate-pulse bg-surface-muted" />
          </div>
        ))}
      </div>
    );
  }

  const gpu = resource.gpus[0] ?? null;
  const memoryPercent =
    resource.memoryTotal > 0 ? (resource.memoryUsed / resource.memoryTotal) * 100 : null;

  return (
    <div className="grid grid-cols-2 border border-border [&>div]:min-w-0 [&>div]:border-border-subtle [&>div]:p-2 [&>div:nth-child(-n+2)]:border-b [&>div:nth-child(odd)]:border-r">
      <QuickMetric label="cpu" value={resource.cpu} />
      <QuickMetric
        label="gpu"
        value={gpu?.usage ?? null}
        title={gpu?.name ?? "No GPU detected"}
      />
      <QuickMetric
        label="mem"
        value={memoryPercent}
        title={`${formatBytes(resource.memoryUsed)} of ${formatBytes(resource.memoryTotal)}`}
      />
      <NetMetric download={resource.download} upload={resource.upload} />
    </div>
  );
}

function PcIdentity({ resource }: { resource: ResourceSample | null }) {
  const [appVersion, setAppVersion] = useState("0.1.0");
  const { data: logsSnapshot } = useSWR<LogsSnapshot>(
    "logs_snapshot",
    () => invoke<LogsSnapshot>("logs_snapshot"),
    {
      ...SNAPSHOT_SWR_OPTIONS,
      fallbackData: preloadCache.logsSnapshot ?? undefined,
    },
  );
  const machine = logsSnapshot?.machine ?? preloadCache.logsSnapshot?.machine ?? null;
  const osCaption = logsSnapshot?.os?.caption ?? preloadCache.logsSnapshot?.os?.caption ?? null;

  useEffect(() => {
    let cancelled = false;
    void getVersion()
      .then((version) => {
        if (!cancelled && version) {
          setAppVersion(version);
        }
      })
      .catch(() => {
        // Browser preview has no Tauri app API; keep the fallback version.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const manufacturer = machine?.manufacturer?.trim() ?? "";
  const rawModel = machine?.model?.trim() ?? "";
  const model = rawModel && rawModel.toLowerCase() !== "system product name" ? rawModel : "";
  const modelLabel = model
    ? manufacturer && !model.toLowerCase().startsWith(manufacturer.toLowerCase())
      ? `${manufacturer} ${model}`
      : model
    : (manufacturer || "Unknown model");
  const osLabel = osCaption ? osCaption.replace(/^Microsoft\s+/i, "") : "Windows";
  const uptimeSeconds = resource?.uptime ?? null;
  const uptimeLabel = uptimeSeconds !== null ? formatUptime(uptimeSeconds) : "—";
  const uptimeLimit = 7 * 86_400;
  const uptimeOverLimit = uptimeSeconds !== null && uptimeSeconds >= uptimeLimit;

  return (
    <footer className="shrink-0 border-t border-border px-3 py-3">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2" title={modelLabel}>
          <LaptopIcon size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate font-mono text-[10px] font-medium text-foreground">
            {modelLabel}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 font-mono text-[9px] text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5" title={osLabel}>
            <WindowsLogoIcon size={11} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{osLabel}</span>
          </span>
          <span
            className="flex shrink-0 items-center gap-1.5"
            title={uptimeOverLimit ? "Uptime exceeded 7 days. Restart recommended." : "Uptime under 7 days"}
          >
            <ClockIcon size={11} className="shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{uptimeLabel}</span>
          </span>
        </div>
        <div title={uptimeOverLimit ? "Uptime exceeded 7 days. Restart recommended." : "Uptime under 7 days"}>
          <Meter
            label="Uptime (7 day limit)"
            value={uptimeSeconds}
            max={uptimeLimit}
            segments={7}
            tone={uptimeOverLimit ? "warning" : "success"}
          />
        </div>
        <div className="flex items-center justify-between gap-3 font-mono text-[9px] text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5" title="Loupe AI">
            <AppWindowIcon size={11} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Loupe AI</span>
          </span>
          <span className="shrink-0 tabular-nums" title={`Version ${appVersion}`}>
            v{appVersion}
          </span>
        </div>
      </div>
    </footer>
  );
}

export function Sidebar({
  active,
  onSelect,
}: {
  active: ScreenId;
  onSelect: (screen: ScreenId) => void;
}) {
  const { resource } = useShellStats();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      NAV_ITEMS.filter((item) => item.children?.length).map((item) => [item.id, true] as const),
    ),
  );
  const activeGroupId =
    NAV_ITEMS.find((item) => item.children?.some((child) => child.id === active))?.id ?? null;
  const [previousActiveGroupId, setPreviousActiveGroupId] = useState(activeGroupId);

  // Expand the group that contains the active screen when navigation changes
  // from outside this sidebar (initial screen, Ask AI link, pending log view).
  if (activeGroupId !== previousActiveGroupId) {
    setPreviousActiveGroupId(activeGroupId);
    if (activeGroupId && !openGroups[activeGroupId]) {
      setOpenGroups((current) => ({ ...current, [activeGroupId]: true }));
    }
  }

  function selectChild(child: NavChild) {
    if (child.section) {
      setPendingLogSection(child.section);
    }
    onSelect(child.id);
  }

  return (
    <aside className="glass-rail flex h-full w-[var(--sidebar-width)] shrink-0 flex-col">
      <div className="shrink-0 px-3 pt-3 pb-2">
        <ShellStats resource={resource} />
      </div>

      <nav aria-label="Primary" className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <ul className="flex flex-col gap-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const current = active === item.id;
            const hasChildren = Boolean(item.children?.length);
            const groupActive = Boolean(
              item.children?.some((child) => child.id === active),
            );
            const isOpen = openGroups[item.id] ?? false;

            if (hasChildren) {
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`nav-${item.id}`}
                    onClick={() =>
                      setOpenGroups((current) => ({ ...current, [item.id]: !isOpen }))
                    }
                    className={cn(
                      "relative flex min-h-10 w-full items-center gap-2.5 px-3 text-left font-mono text-[10px] font-semibold tracking-[0.08em] uppercase transition-colors duration-[120ms] ease-soft",
                      groupActive
                        ? "text-foreground hover:bg-surface-muted"
                        : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
                    )}
                  >
                    {groupActive ? (
                      <Icon size={16} weight="duotone" aria-hidden className="text-primary" />
                    ) : (
                      <Icon size={16} weight="fill" aria-hidden />
                    )}
                    <span className="flex-1 truncate">{item.label}</span>
                    <CaretDownIcon
                      size={11}
                      aria-hidden
                      className={cn(
                        "transition-transform duration-[160ms] ease-soft",
                        isOpen ? "rotate-0" : "-rotate-90",
                      )}
                    />
                  </button>

                  <div
                    id={`nav-${item.id}`}
                    className="disclosure"
                    data-open={isOpen}
                    inert={!isOpen}
                  >
                    <div className="min-h-0">
                      <ul className="flex flex-col gap-0.5 py-1 pl-3">
                        {item.children?.map((child) => {
                          const ChildIcon = child.icon;
                          const childActive = active === child.id;
                          return (
                            <li key={child.id}>
                              <button
                                type="button"
                                aria-current={childActive ? "page" : undefined}
                                onClick={() => selectChild(child)}
                                className={cn(
                                  "relative flex min-h-9 w-full items-center gap-2 py-1.5 pr-2 pl-3 text-left font-mono text-[10px] font-medium tracking-[0.06em] uppercase transition-colors duration-[120ms] ease-soft",
                                  childActive
                                    ? "bg-accent text-foreground"
                                    : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
                                )}
                              >
                                {childActive ? (
                                  <span
                                    className="absolute inset-y-2 left-0 w-[2px] bg-primary"
                                    aria-hidden
                                  />
                                ) : null}
                                {ChildIcon ? <ChildIcon size={14} weight="fill" aria-hidden /> : null}
                                <span className="truncate">{child.label}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </div>
                </li>
              );
            }

            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={current ? "page" : undefined}
                  onClick={() => onSelect(item.id)}
                  className={cn(
                    "relative flex min-h-10 w-full items-center gap-2.5 px-3 text-left font-mono text-[10px] font-semibold tracking-[0.08em] uppercase transition-colors duration-[120ms] ease-soft",
                    current
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
                  )}
                >
                  {current ? (
                    <span className="absolute inset-y-2 left-0 w-[2px] bg-primary" aria-hidden />
                  ) : null}
                  <Icon size={16} weight="fill" aria-hidden />
                  <span className="truncate">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <PcIdentity resource={resource} />
    </aside>
  );
}
