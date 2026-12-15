import { useState } from "react";
import { CaretDownIcon, PulseIcon } from "@phosphor-icons/react";

import { Meter } from "@/components/primitives/Meter";
import { useShellStats } from "@/hooks/useShellStats";
import { formatBytes, formatPercent } from "@/lib/format";
import { loadTone, loadToneClass } from "@/lib/loadLevel";
import { setPendingLogSection } from "@/lib/logSection";
import { NAV_ITEMS, type NavChild, type ScreenId } from "@/lib/navigation";
import { cn } from "@/lib/utils";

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

function ShellStats() {
  const { resource } = useShellStats();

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

export function Sidebar({
  active,
  onSelect,
  onAskAi,
  askAiOpen,
}: {
  active: ScreenId;
  onSelect: (screen: ScreenId) => void;
  onAskAi: () => void;
  askAiOpen: boolean;
}) {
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
      <div className="flex h-[68px] shrink-0 items-center gap-2.5 border-b border-border px-4">
        <span className="flex size-8 shrink-0 items-center justify-center border border-border bg-surface-muted text-foreground">
          <PulseIcon size={18} weight="bold" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="font-mono text-[11px] font-semibold tracking-[0.12em] uppercase">
            WIT-RCS
          </p>
          <p className="truncate font-mono text-[9px] leading-4 tracking-[0.08em] uppercase text-muted-foreground">
            Internal troubleshooter
          </p>
        </div>
      </div>

      <div className="shrink-0 px-3 pt-3 pb-2">
        <button
          type="button"
          title="Ask AI"
          aria-label="Ask AI"
          aria-expanded={askAiOpen}
          aria-controls="ask-ai-panel"
          onClick={onAskAi}
          className={cn(
            "ai-control flex h-10 w-full items-center justify-center gap-2 border border-border font-mono text-[10px] font-semibold tracking-[0.08em] uppercase whitespace-nowrap transition-colors duration-[120ms] ease-soft",
            askAiOpen ? "bg-primary/15" : "bg-primary/10 hover:bg-primary/15",
          )}
        >
          <span className="ai-sparkle" aria-hidden="true" />
          <span className="ai-label">Ask AI</span>
        </button>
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

      <footer className="shrink-0 border-t border-border p-3">
        <div className="px-1">
          <ShellStats />
        </div>
      </footer>
    </aside>
  );
}
