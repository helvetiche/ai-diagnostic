import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowsClockwiseIcon,
  CaretDoubleLeftIcon,
  CaretDoubleRightIcon,
  CaretDownIcon,
  CaretUpIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  GearSixIcon,
  HandIcon,
  HashIcon,
  LightningIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  PowerIcon,
  ProhibitIcon,
  PulseIcon,
  QuestionIcon,
  SlidersHorizontalIcon,
  SquaresFourIcon,
  StopCircleIcon,
  UserIcon,
  XIcon,
} from "@phosphor-icons/react";

import { PageHeader, Screen } from "@/components/layout/Screen";
import { FilterCount } from "@/components/FilterCount";
import { Button } from "@/components/primitives/Button";
import { Meter, type MeterTone } from "@/components/primitives/Meter";
import { Panel } from "@/components/primitives/Panel";
import { Reading } from "@/components/primitives/Reading";
import { Skeleton } from "@/components/primitives/Skeleton";
import { StateView } from "@/components/primitives/StateView";
import { StatusMark } from "@/components/primitives/StatusMark";
import type { MarkTone } from "@/components/primitives/StatusMark";
import { useServices, type ServiceListStatus } from "@/hooks/useServices";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/errors";
import { formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ServiceAction, ServiceInfo } from "@/types/services";

type SortKey = "name" | "state" | "startup" | "account";
type SortDirection = "asc" | "desc";

const PAGE_SIZE = 10;

const SERVICE_ACTION_COMMAND: Record<ServiceAction, string> = {
  start: "start_service",
  stop: "stop_service",
  restart: "restart_service",
};

const FIELD_CLASS =
  "h-10 w-full rounded-control bg-surface-muted px-3 text-[12px] text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const STATE_ORDER = [
  "Running",
  "Start Pending",
  "Paused",
  "Pause Pending",
  "Continue Pending",
  "Stop Pending",
  "Stopped",
  "Unknown",
];

const START_MODE_ORDER = ["Auto", "Manual", "Disabled", "Boot", "System", "Unknown"];

const START_MODE_LABELS: Record<string, string> = {
  Auto: "Automatic",
  Manual: "Manual",
  Disabled: "Disabled",
  Boot: "Boot",
  System: "System",
  Unknown: "Unknown",
};

const OPTION_TONE: Record<MarkTone, string> = {
  muted: "text-muted-foreground",
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning",
  critical: "text-critical",
  info: "text-info",
};

function stateRank(state: string): number {
  const index = STATE_ORDER.indexOf(state);
  return index === -1 ? STATE_ORDER.length : index;
}

function startModeRank(mode: string): number {
  const index = START_MODE_ORDER.indexOf(mode);
  return index === -1 ? START_MODE_ORDER.length : index;
}

function stateTone(state: string): MarkTone {
  if (state === "Running") {
    return "success";
  }
  if (state === "Paused") {
    return "warning";
  }
  if (state.includes("Pending")) {
    return "info";
  }
  return "muted";
}

function startupLabel(service: ServiceInfo): string {
  const label = START_MODE_LABELS[service.startMode] ?? service.startMode;
  if (service.startMode === "Auto" && service.delayedAutoStart) {
    return "Automatic (delayed)";
  }
  return label || "Unknown";
}

function stateIcon(state: string): ReactNode {
  if (state === "Running") {
    return <PlayCircleIcon size={13} />;
  }
  if (state === "Stopped") {
    return <StopCircleIcon size={13} />;
  }
  if (state === "Paused") {
    return <PauseCircleIcon size={13} />;
  }
  if (state.includes("Pending")) {
    return <ClockIcon size={13} />;
  }
  return <QuestionIcon size={13} />;
}

function startupIcon(mode: string): ReactNode {
  if (mode === "Auto") {
    return <LightningIcon size={13} />;
  }
  if (mode === "Manual") {
    return <HandIcon size={13} />;
  }
  if (mode === "Disabled") {
    return <ProhibitIcon size={13} />;
  }
  if (mode === "Boot") {
    return <PowerIcon size={13} />;
  }
  if (mode === "System") {
    return <GearSixIcon size={13} />;
  }
  return <QuestionIcon size={13} />;
}

function startupTone(mode: string): MarkTone {
  if (mode === "Auto") {
    return "primary";
  }
  if (mode === "Boot" || mode === "System") {
    return "info";
  }
  return "muted";
}

function serviceRowId(name: string): string {
  return `service-row-${name.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function summarizeServices(services: ServiceInfo[]) {
  let running = 0;
  let stopped = 0;
  let automatic = 0;

  for (const service of services) {
    if (service.state === "Running") {
      running += 1;
    } else if (service.state === "Stopped") {
      stopped += 1;
    }
    if (service.startMode === "Auto") {
      automatic += 1;
    }
  }

  return { total: services.length, running, stopped, automatic };
}

function actionSuccessMessage(action: ServiceAction): string {
  if (action === "start") {
    return "Service started.";
  }
  if (action === "stop") {
    return "Service stopped.";
  }
  return "Service restarted.";
}

async function executeServiceAction({
  action,
  name,
  isStillOpen,
  setPendingAction,
  setActionError,
  setActionMessage,
  refresh,
}: {
  action: ServiceAction;
  name: string;
  isStillOpen: () => boolean;
  setPendingAction: (action: ServiceAction | null) => void;
  setActionError: (error: string | null) => void;
  setActionMessage: (message: string | null) => void;
  refresh: () => void;
}) {
  setPendingAction(action);
  setActionError(null);
  setActionMessage(null);

  try {
    await invoke(SERVICE_ACTION_COMMAND[action], { name });
    if (isStillOpen()) {
      setActionMessage(actionSuccessMessage(action));
    }
    refresh();
  } catch (cause) {
    if (isStillOpen()) {
      setActionError(errorMessage(cause));
    }
  } finally {
    if (isStillOpen()) {
      setPendingAction(null);
    }
  }
}

function SortHeader({
  label,
  icon,
  active,
  direction,
  onClick,
}: {
  label: string;
  icon?: ReactNode;
  active: boolean;
  direction: SortDirection;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-10 items-center gap-1 text-[10px] font-medium transition-colors duration-[120ms] ease-soft",
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {icon ? (
        <span aria-hidden="true" className="shrink-0 text-muted-foreground">
          {icon}
        </span>
      ) : null}
      {label}
      {active ? (
        direction === "asc" ? (
          <CaretUpIcon size={10} aria-hidden="true" />
        ) : (
          <CaretDownIcon size={10} aria-hidden="true" />
        )
      ) : null}
    </button>
  );
}

function ServiceFilterOption({
  label,
  count,
  active,
  onClick,
  icon,
  tone = "muted",
}: {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
  icon?: ReactNode;
  tone?: MarkTone;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex min-h-8 w-full items-center justify-between gap-2 px-2 text-left text-[11px] transition-colors duration-[120ms] ease-soft",
        active ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {icon ? (
          <span
            aria-hidden="true"
            className={cn("shrink-0", active ? "text-primary-foreground" : OPTION_TONE[tone])}
          >
            {icon}
          </span>
        ) : null}
        <span className="truncate">{label}</span>
      </span>
      {count === undefined ? null : (
        <span
          className={cn(
            "font-mono text-[10px] tabular-nums",
            active ? "text-primary-foreground/80" : OPTION_TONE[tone],
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
}

type FilterOptionEntry = {
  value: string;
  count: number;
};

function ServicesFilterPanel({
  total,
  visible,
  stateFilter,
  onState,
  stateOptions,
  startupFilter,
  onStartup,
  startupOptions,
  filtersActive,
  onReset,
}: {
  total: number;
  visible: number;
  stateFilter: string;
  onState: (value: string) => void;
  stateOptions: FilterOptionEntry[];
  startupFilter: string;
  onStartup: (value: string) => void;
  startupOptions: FilterOptionEntry[];
  filtersActive: boolean;
  onReset: () => void;
}) {
  return (
    <dialog
      open
      id="service-filters"
      aria-label="Filter services"
      className="pop-enter glass absolute top-full right-0 bottom-auto left-auto z-30 m-0 mt-2 max-h-[min(70vh,34rem)] w-[20rem] max-w-[calc(100vw-2rem)] overflow-y-auto border-0 p-4"
    >
      <p className="text-[11px] font-medium text-foreground">Filters</p>

      <section className="mt-3" aria-label="State">
        <p className="text-[10px] font-medium text-muted-foreground">State</p>
        <div className="mt-1 flex flex-col gap-0.5">
          <ServiceFilterOption
            label="All states"
            count={total}
            active={stateFilter === "all"}
            onClick={() => onState("all")}
            icon={<SquaresFourIcon size={13} />}
            tone="muted"
          />
          {stateOptions.map((option) => (
            <ServiceFilterOption
              key={option.value}
              label={option.value}
              count={option.count}
              active={stateFilter === option.value}
              onClick={() => onState(option.value)}
              icon={stateIcon(option.value)}
              tone={stateTone(option.value)}
            />
          ))}
        </div>
      </section>

      <section className="mt-3 border-t border-border-subtle pt-3" aria-label="Startup type">
        <p className="text-[10px] font-medium text-muted-foreground">Startup type</p>
        <div className="mt-1 flex flex-col gap-0.5">
          <ServiceFilterOption
            label="All startup types"
            count={total}
            active={startupFilter === "all"}
            onClick={() => onStartup("all")}
            icon={<SquaresFourIcon size={13} />}
            tone="muted"
          />
          {startupOptions.map((option) => (
            <ServiceFilterOption
              key={option.value}
              label={START_MODE_LABELS[option.value] ?? option.value}
              count={option.count}
              active={startupFilter === option.value}
              onClick={() => onStartup(option.value)}
              icon={startupIcon(option.value)}
              tone={startupTone(option.value)}
            />
          ))}
        </div>
      </section>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
          {visible} of {total} services
        </span>
        <button
          type="button"
          onClick={onReset}
          disabled={!filtersActive}
          className="text-[10px] font-medium text-primary transition-colors duration-[120ms] ease-soft hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          Clear all
        </button>
      </div>
    </dialog>
  );
}

function useFilterMenu() {
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRootRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!filterOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!filterRootRef.current?.contains(event.target as Node)) {
        setFilterOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setFilterOpen(false);
        filterButtonRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [filterOpen]);

  return { filterOpen, setFilterOpen, filterRootRef, filterButtonRef };
}

function DetailItem({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 text-[11px] leading-4 text-foreground",
          mono && "font-mono text-[10px] break-all",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function ServiceDetail({
  service,
  serviceNames,
}: {
  service: ServiceInfo;
  serviceNames: Map<string, string>;
}) {
  const [copied, setCopied] = useState(false);
  const pathRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const field = pathRef.current;
    if (!field) {
      return;
    }

    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [service.pathName]);

  async function handleCopy() {
    try {
      await copyText(service.pathName);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="text-[10px] font-medium text-muted-foreground">Description</p>
        <p className="mt-1 text-[12px] leading-5 text-foreground">
          {service.description || "No description reported."}
        </p>
      </div>

      <dl className="grid grid-cols-3 border border-border [&>div]:min-w-0 [&>div]:border-border-subtle [&>div]:p-3 [&>div:nth-child(n+4)]:border-t [&>div:not(:nth-child(3n+1))]:border-l">
        <DetailItem label="Account" value={service.startName || "—"} mono />
        <DetailItem label="Service type" value={service.serviceType || "—"} />
        <DetailItem label="Process ID" value={service.processId ?? "—"} mono />
        <DetailItem label="Exit code" value={service.exitCode ?? "—"} mono />
        <DetailItem label="Windows status" value={service.status || "—"} />
        <DetailItem label="Can stop" value={service.acceptStop ? "Yes" : "No"} />
      </dl>

      <div className="border-t border-border-subtle pt-4">
        <p className="text-[10px] font-medium text-muted-foreground">Binary path</p>
        <div className="relative mt-1 border border-border-subtle bg-surface-muted focus-within:ring-2 focus-within:ring-ring">
          <textarea
            ref={pathRef}
            readOnly
            rows={1}
            value={service.pathName || "—"}
            aria-label="Service binary path"
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
            className="max-h-32 w-full resize-none overflow-y-auto bg-transparent p-2 pr-11 font-mono text-[10px] leading-4 break-all text-foreground focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!service.pathName}
            aria-label={copied ? "Copied binary path" : "Copy binary path"}
            title={copied ? "Copied" : "Copy binary path"}
            className="absolute top-1.5 right-1.5 border border-border-subtle bg-surface p-1 text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            {copied ? (
              <CheckIcon size={11} className="text-success" aria-hidden="true" />
            ) : (
              <CopyIcon size={11} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <div className="border-t border-border-subtle pt-4">
        <p className="text-[10px] font-medium text-muted-foreground">Dependencies</p>
        {service.dependencies.length > 0 ? (
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {service.dependencies.map((dependency) => (
              <li key={dependency} className="text-[11px] leading-4 text-foreground">
                {serviceNames.get(dependency.toLowerCase()) ?? dependency}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">None</p>
        )}
      </div>
    </div>
  );
}

type ServiceActionDescriptor = {
  id: ServiceAction;
  label: string;
  description: string;
  icon: ReactNode;
  enabled: boolean;
  reason: string;
};

function serviceActionDescriptors(service: ServiceInfo): ServiceActionDescriptor[] {
  const canStart = service.state === "Stopped";
  const canStop =
    service.state !== "Stopped" &&
    !service.state.includes("Stop Pending") &&
    service.acceptStop;
  const canRestart = service.state === "Running" && service.acceptStop;

  return [
    {
      id: "start",
      label: "Start",
      description: "Bring the service up and wait until Windows reports it running.",
      icon: <PlayCircleIcon size={16} />,
      enabled: canStart,
      reason: canStart ? "" : "The service is not stopped.",
    },
    {
      id: "stop",
      label: "Stop",
      description: "Stop the service now. Services that depend on it may also stop.",
      icon: <StopCircleIcon size={16} />,
      enabled: canStop,
      reason: canStop ? "" : "The service cannot be stopped right now.",
    },
    {
      id: "restart",
      label: "Restart",
      description: "Stop the service, then start it again and wait for it to run.",
      icon: <ArrowsClockwiseIcon size={16} />,
      enabled: canRestart,
      reason: canRestart ? "" : "Restart is available while the service is running.",
    },
  ];
}

function pendingActionLabel(action: ServiceAction): string {
  if (action === "start") {
    return "Starting";
  }
  if (action === "stop") {
    return "Stopping";
  }
  return "Restarting";
}

function ServiceActionButton({
  action,
  busy,
  onSelect,
}: {
  action: ServiceActionDescriptor;
  busy: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy || !action.enabled}
      title={action.reason || undefined}
      onClick={onSelect}
      className="flex min-h-[8.5rem] flex-col items-start gap-3 border border-border-subtle bg-surface-muted p-3 text-left transition-colors duration-[120ms] ease-soft hover:border-border hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
    >
      <span className="flex size-8 shrink-0 items-center justify-center border border-border bg-surface text-foreground">
        {action.icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[12px] font-medium text-foreground">{action.label}</span>
        <span className="mt-1 block text-[10px] leading-4 text-muted-foreground">
          {action.description}
        </span>
      </span>
    </button>
  );
}

function ServiceActionConfirm({
  action,
  displayName,
  busy,
  onCancel,
  onConfirm,
}: {
  action: ServiceActionDescriptor;
  displayName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const stopping = action.id === "stop";

  return (
    <div className="mt-2 border border-border-subtle bg-surface-muted p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center border border-border bg-surface text-foreground">
          {action.icon}
        </span>
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-foreground">
            {stopping ? `Stop ${displayName}?` : `Restart ${displayName}?`}
          </p>
          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
            {stopping
              ? "The service will stop now. Services that depend on it may stop or fail."
              : "The service will stop, then start again. Services that depend on it may be affected."}
          </p>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="quiet" className="hover:bg-surface" disabled={busy} onClick={onConfirm}>
          {stopping ? "Stop service" : "Restart service"}
        </Button>
      </div>
    </div>
  );
}

function ServiceActions({
  service,
  pendingAction,
  error,
  message,
  onAction,
}: {
  service: ServiceInfo;
  pendingAction: ServiceAction | null;
  error: string | null;
  message: string | null;
  onAction: (action: ServiceAction) => void;
}) {
  const [confirming, setConfirming] = useState<ServiceAction | null>(null);
  const busy = pendingAction !== null;
  const actions = serviceActionDescriptors(service);
  const confirmingAction = actions.find((action) => action.id === confirming) ?? null;

  return (
    <div className="sticky bottom-0 z-10 mt-auto border-t border-border-subtle bg-surface pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[10px] font-medium text-muted-foreground">Actions</span>
        {busy && pendingAction ? (
          <StatusMark tone="muted">{pendingActionLabel(pendingAction)}</StatusMark>
        ) : null}
      </div>

      {confirmingAction ? (
        <ServiceActionConfirm
          action={confirmingAction}
          displayName={service.displayName}
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const action = confirmingAction.id;
            setConfirming(null);
            onAction(action);
          }}
        />
      ) : (
        <div className="mt-2 grid grid-cols-3 gap-2">
          {actions.map((action) => (
            <ServiceActionButton
              key={action.id}
              action={action}
              busy={busy}
              onSelect={() => {
                if (action.id === "start") {
                  onAction("start");
                  return;
                }
                setConfirming(action.id);
              }}
            />
          ))}
        </div>
      )}

      {error ? <p className="mt-2 text-[11px] leading-4 text-critical">{error}</p> : null}
      {message ? <p className="mt-2 text-[11px] leading-4 text-success">{message}</p> : null}

      <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
        Actions use the Service Control Manager and require administrator access.
      </p>
    </div>
  );
}

function ServiceDrawer({
  service,
  serviceNames,
  closing,
  pendingAction,
  actionError,
  actionMessage,
  onAction,
  onClose,
}: {
  service: ServiceInfo;
  serviceNames: Map<string, string>;
  closing: boolean;
  pendingAction: ServiceAction | null;
  actionError: string | null;
  actionMessage: string | null;
  onAction: (action: ServiceAction) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <dialog
      open
      aria-labelledby="service-drawer-title"
      className="fixed inset-0 z-40 m-0 h-full w-full max-w-none overflow-hidden border-0 bg-transparent p-0"
    >
      <div
        className={cn(
          "fixed inset-0 z-40 bg-background/60 duration-240",
          closing ? "animate-out fade-out" : "animate-in fade-in",
        )}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-screen w-1/2 flex-col overflow-x-hidden overflow-y-auto overscroll-contain border-l border-border bg-surface p-6 shadow-card duration-240",
          closing
            ? "animate-out fade-out slide-out-to-right"
            : "animate-in fade-in slide-in-from-right",
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="service-drawer-title"
              className="truncate text-[13px] font-medium text-foreground"
            >
              {service.displayName}
            </h2>
            <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{service.name}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
            aria-label="Close service details"
          >
            <XIcon size={14} weight="fill" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <StatusMark tone={stateTone(service.state)} labelTone>
            {service.state}
          </StatusMark>
          <span className="text-[11px] text-muted-foreground">{startupLabel(service)}</span>
        </div>

        <div className="mt-5">
          <ServiceDetail service={service} serviceNames={serviceNames} />
        </div>

        <ServiceActions
          service={service}
          pendingAction={pendingAction}
          error={actionError}
          message={actionMessage}
          onAction={onAction}
        />
      </aside>
    </dialog>
  );
}

function ServiceTable({
  rows,
  sortKey,
  sortDirection,
  onSort,
  onSelect,
}: {
  rows: ServiceInfo[];
  sortKey: SortKey;
  sortDirection: SortDirection;
  onSort: (key: SortKey) => void;
  onSelect: (service: ServiceInfo) => void;
}) {
  return (
    <div className="overflow-x-auto border-t border-border-subtle">
      <table className="w-full min-w-[46rem] table-fixed">
        <caption className="sr-only">Windows services</caption>
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="px-4 py-1 text-left">
              <SortHeader
                label="Service"
                icon={<ListBulletsIcon size={12} />}
                active={sortKey === "name"}
                direction={sortDirection}
                onClick={() => onSort("name")}
              />
            </th>
            <th scope="col" className="w-[8rem] px-3 py-1 text-left">
              <SortHeader
                label="State"
                icon={<PulseIcon size={12} />}
                active={sortKey === "state"}
                direction={sortDirection}
                onClick={() => onSort("state")}
              />
            </th>
            <th scope="col" className="w-[10rem] px-3 py-1 text-left">
              <SortHeader
                label="Startup"
                icon={<LightningIcon size={12} />}
                active={sortKey === "startup"}
                direction={sortDirection}
                onClick={() => onSort("startup")}
              />
            </th>
            <th scope="col" className="w-[11rem] px-3 py-1 text-left">
              <SortHeader
                label="Account"
                icon={<UserIcon size={12} />}
                active={sortKey === "account"}
                direction={sortDirection}
                onClick={() => onSort("account")}
              />
            </th>
            <th scope="col" className="w-[5rem] px-4 py-1 text-right">
              <span className="inline-flex items-center gap-1 text-[10px] font-medium">
                <HashIcon size={12} aria-hidden="true" />
                PID
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((service) => (
            <tr
              key={service.name}
              id={serviceRowId(service.name)}
              tabIndex={0}
              onClick={() => onSelect(service)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(service);
                }
              }}
              className="cursor-pointer border-t border-border-subtle transition-colors duration-[120ms] ease-soft hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <td className="px-4 py-2">
                <span className="block truncate text-[12px] text-foreground">
                  {service.displayName}
                </span>
                <span className="block truncate font-mono text-[10px] text-muted-foreground">
                  {service.name}
                </span>
              </td>
              <td className="px-3 py-2">
                <StatusMark tone={stateTone(service.state)} labelTone>
                  {service.state}
                </StatusMark>
              </td>
              <td className="px-3 py-2 text-[11px] text-foreground">{startupLabel(service)}</td>
              <td className="px-3 py-2">
                <span
                  className="block truncate font-mono text-[10px] text-muted-foreground"
                  title={service.startName || undefined}
                >
                  {service.startName || "—"}
                </span>
              </td>
              <td className="px-4 py-2 text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                {service.processId ?? "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ServiceSummary({
  total,
  running,
  stopped,
  automatic,
}: {
  total: number;
  running: number;
  stopped: number;
  automatic: number;
}) {
  const percent = (value: number) => (total > 0 ? (value / total) * 100 : 0);
  const settledPercent = percent(running + stopped);
  const runningPercent = percent(running);
  const stoppedPercent = percent(stopped);
  const automaticPercent = percent(automatic);

  const items: {
    label: string;
    value: number;
    icon: ReactNode;
    tone?: "default" | "success" | "warning" | "critical";
    meterLabel: string;
    meterValue: number;
    meterTone: MeterTone;
    note: string;
  }[] = [
    {
      label: "Services",
      value: total,
      icon: <SquaresFourIcon size={12} />,
      meterLabel: "Services settled",
      meterValue: settledPercent,
      meterTone: settledPercent >= 100 ? "success" : "warning",
      note: `${formatPercent(settledPercent)} settled`,
    },
    {
      label: "Running",
      value: running,
      icon: <PlayCircleIcon size={12} />,
      tone: "success",
      meterLabel: "Running share",
      meterValue: runningPercent,
      meterTone: running > 0 ? "success" : "neutral",
      note: `${formatPercent(runningPercent)} of total`,
    },
    {
      label: "Stopped",
      value: stopped,
      icon: <StopCircleIcon size={12} />,
      meterLabel: "Stopped share",
      meterValue: stoppedPercent,
      meterTone: "neutral",
      note: `${formatPercent(stoppedPercent)} of total`,
    },
    {
      label: "Automatic",
      value: automatic,
      icon: <LightningIcon size={12} />,
      meterLabel: "Automatic share",
      meterValue: automaticPercent,
      meterTone: "primary",
      note: `${formatPercent(automaticPercent)} of total`,
    },
  ];

  return (
    <div className="grid grid-cols-4 divide-x divide-border-subtle border border-border [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:p-3 sm:[&>div]:p-4">
      {items.map((item) => (
        <div key={item.label}>
          <Reading
            label={item.label}
            value={String(item.value)}
            tone={item.tone}
            icon={item.icon}
            size="compact"
          />
          <div className="mt-auto pt-2">
            <Meter label={item.meterLabel} value={item.meterValue} tone={item.meterTone} />
            <p className="mt-1 min-h-4 truncate font-mono text-[11px] leading-4 tabular-nums text-muted-foreground">
              {item.note}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyServices({
  total,
  onReset,
}: {
  total: number;
  onReset: () => void;
}) {
  return (
    <div className="border-t border-border-subtle px-4 py-10 text-center">
      <p className="text-[12px] text-muted-foreground">
        {total === 0 ? "No services reported by Windows." : "No service matches these filters."}
      </p>
      {total > 0 ? (
        <Button variant="ghost" className="mt-2" onClick={onReset}>
          Reset filters
        </Button>
      ) : null}
    </div>
  );
}

function useServiceFilterState(services: ServiceInfo[]) {
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const [startupFilter, setStartupFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [query, stateFilter, startupFilter, sortKey, sortDirection]);

  const stateOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const service of services) {
      counts.set(service.state, (counts.get(service.state) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([a], [b]) => stateRank(a) - stateRank(b) || a.localeCompare(b))
      .map(([value, count]) => ({ value, count }));
  }, [services]);

  const startupOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const service of services) {
      counts.set(service.startMode, (counts.get(service.startMode) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([a], [b]) => startModeRank(a) - startModeRank(b) || a.localeCompare(b))
      .map(([value, count]) => ({ value, count }));
  }, [services]);

  const filtered = useMemo(() => {
    const search = query.trim().toLowerCase();

    return services.filter((service) => {
      if (stateFilter !== "all" && service.state !== stateFilter) {
        return false;
      }
      if (startupFilter !== "all" && service.startMode !== startupFilter) {
        return false;
      }
      if (!search) {
        return true;
      }

      return (
        service.displayName.toLowerCase().includes(search) ||
        service.name.toLowerCase().includes(search) ||
        service.description.toLowerCase().includes(search) ||
        service.startName.toLowerCase().includes(search)
      );
    });
  }, [services, query, stateFilter, startupFilter]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      let result = 0;
      if (sortKey === "name") {
        result = a.displayName.localeCompare(b.displayName) || a.name.localeCompare(b.name);
      } else if (sortKey === "state") {
        result =
          stateRank(a.state) - stateRank(b.state) ||
          a.displayName.localeCompare(b.displayName);
      } else if (sortKey === "startup") {
        result =
          startModeRank(a.startMode) - startModeRank(b.startMode) ||
          a.displayName.localeCompare(b.displayName);
      } else {
        result =
          a.startName.localeCompare(b.startName) ||
          a.displayName.localeCompare(b.displayName);
      }
      return sortDirection === "asc" ? result : -result;
    });
    return list;
  }, [filtered, sortKey, sortDirection]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages - 1);
  const paginated = sorted.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const rangeStart = sorted.length === 0 ? 0 : currentPage * PAGE_SIZE + 1;
  const rangeEnd = Math.min(sorted.length, (currentPage + 1) * PAGE_SIZE);
  const activeFilterCount =
    Number(stateFilter !== "all") + Number(startupFilter !== "all");
  const filtersActive = activeFilterCount > 0 || Boolean(query.trim());

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDirection("asc");
    }
  }

  function resetFilters() {
    setQuery("");
    setStateFilter("all");
    setStartupFilter("all");
  }

  return {
    query,
    setQuery,
    stateFilter,
    setStateFilter,
    startupFilter,
    setStartupFilter,
    stateOptions,
    startupOptions,
    sortKey,
    sortDirection,
    toggleSort,
    currentPage,
    totalPages,
    setPage,
    paginated,
    filteredCount: sorted.length,
    rangeStart,
    rangeEnd,
    activeFilterCount,
    filtersActive,
    resetFilters,
  };
}

function ServicesSummarySkeleton() {
  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-4 divide-x divide-border-subtle border border-border [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:p-3 sm:[&>div]:p-4"
    >
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index}>
          <div className="flex items-center gap-1.5">
            <Skeleton className="size-3" />
            <Skeleton className="h-2.5 w-16" />
          </div>
          <Skeleton className="mt-2 h-5 w-12" />
          <div className="mt-auto pt-2">
            <Skeleton className="h-1.5 w-full" />
            <Skeleton className="mt-1.5 h-2.5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ServicesToolbarSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-wrap items-center gap-2 p-3">
      <Skeleton className="h-10 min-w-[12rem] flex-1" />
      <Skeleton className="h-10 w-[5.5rem]" />
      <Skeleton className="size-10" />
    </div>
  );
}

function ServicesTableSkeleton() {
  return (
    <div aria-hidden="true" className="overflow-x-auto border-t border-border-subtle">
      <div className="min-w-[46rem]">
        <div className="flex items-center gap-3 px-4 py-1 text-[10px] font-medium text-muted-foreground">
          <span className="size-2.5 shrink-0" />
          <span className="min-w-0 flex-1">Service</span>
          <span className="w-[8rem]">State</span>
          <span className="w-[10rem]">Startup</span>
          <span className="w-[11rem]">Account</span>
          <span className="w-[5rem] text-right">PID</span>
        </div>

        {Array.from({ length: 10 }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-3 border-t border-border-subtle px-4 py-2"
          >
            <Skeleton className="size-2.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <Skeleton className="h-3 w-[60%]" />
              <Skeleton className="h-2.5 w-[35%]" />
            </div>
            <div className="w-[8rem]">
              <Skeleton className="h-2.5 w-20" />
            </div>
            <div className="w-[10rem]">
              <Skeleton className="h-2.5 w-24" />
            </div>
            <div className="w-[11rem]">
              <Skeleton className="h-2.5 w-28" />
            </div>
            <div className="flex w-[5rem] justify-end">
              <Skeleton className="h-2.5 w-8" />
            </div>
          </div>
        ))}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-2">
          <Skeleton className="h-2.5 w-24" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-8 w-10" />
            <Skeleton className="h-8 w-14" />
          </div>
        </div>
      </div>
    </div>
  );
}

function ServicesLoadingScreen() {
  return (
    <Screen>
      <h1 className="sr-only">Services</h1>
      <div aria-busy="true" className="flex flex-col gap-5">
        <p className="sr-only">Reading Windows services</p>
        <ServicesSummarySkeleton />
        <Panel className="bg-transparent shadow-none">
          <ServicesToolbarSkeleton />
          <ServicesTableSkeleton />
        </Panel>
      </div>
    </Screen>
  );
}

function ServicesErrorScreen({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return (
    <Screen>
      <PageHeader title="Services">
        <StatusMark tone="critical">Unavailable</StatusMark>
      </PageHeader>
      <StateView
        tone="critical"
        title="Windows services unavailable"
        code={error ?? "Unknown error"}
        action={
          <Button variant="primary" onClick={onRetry}>
            Try again
          </Button>
        }
      />
    </Screen>
  );
}

function ServicesToolbar({
  query,
  onQueryChange,
  searchRef,
  filterOpen,
  onToggleFilter,
  filterRootRef,
  filterButtonRef,
  activeFilterCount,
  total,
  visible,
  stateFilter,
  onState,
  stateOptions,
  startupFilter,
  onStartup,
  startupOptions,
  filtersActive,
  onReset,
  status,
  refreshing,
  onRefresh,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  filterOpen: boolean;
  onToggleFilter: () => void;
  filterRootRef: RefObject<HTMLDivElement | null>;
  filterButtonRef: RefObject<HTMLButtonElement | null>;
  activeFilterCount: number;
  total: number;
  visible: number;
  stateFilter: string;
  onState: (value: string) => void;
  stateOptions: FilterOptionEntry[];
  startupFilter: string;
  onStartup: (value: string) => void;
  startupOptions: FilterOptionEntry[];
  filtersActive: boolean;
  onReset: () => void;
  status: ServiceListStatus;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 p-3">
      <div className="relative min-w-[12rem] flex-1">
        <MagnifyingGlassIcon
          size={13}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
        />
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search services"
          aria-label="Search services"
          aria-keyshortcuts="Control+F"
          className={cn(FIELD_CLASS, "pl-9 pr-16")}
        />
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 border border-border-subtle px-1.5 py-0.5 font-mono text-[10px] leading-4 text-muted-foreground"
        >
          Ctrl F
        </kbd>
      </div>

      <div className="relative" ref={filterRootRef}>
        <Button
          ref={filterButtonRef}
          variant="quiet"
          aria-haspopup="dialog"
          aria-expanded={filterOpen}
          aria-controls="service-filters"
          onClick={onToggleFilter}
        >
          <SlidersHorizontalIcon size={13} aria-hidden="true" />
          Filter
          <FilterCount count={activeFilterCount} />
        </Button>

        {filterOpen ? (
          <ServicesFilterPanel
            total={total}
            visible={visible}
            stateFilter={stateFilter}
            onState={onState}
            stateOptions={stateOptions}
            startupFilter={startupFilter}
            onStartup={onStartup}
            startupOptions={startupOptions}
            filtersActive={filtersActive}
            onReset={onReset}
          />
        ) : null}
      </div>

      {status === "loading" || refreshing ? (
        <StatusMark tone="muted">Refreshing</StatusMark>
      ) : null}
      {status === "error" ? <StatusMark tone="critical">Refresh failed</StatusMark> : null}

      <Button
        variant="quiet"
        size="icon"
        aria-label="Refresh services"
        title="Refresh services"
        onClick={onRefresh}
        disabled={status === "loading" || refreshing}
      >
        <ArrowsClockwiseIcon size={14} aria-hidden="true" />
      </Button>
    </div>
  );
}

function ServicesPagination({
  rangeStart,
  rangeEnd,
  filteredCount,
  currentPage,
  totalPages,
  onPrevious,
  onNext,
}: {
  rangeStart: number;
  rangeEnd: number;
  filteredCount: number;
  currentPage: number;
  totalPages: number;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-1.5">
      <span className="text-[11px] text-muted-foreground">
        {rangeStart}-{rangeEnd} of {filteredCount}{" "}
        {filteredCount === 1 ? "service" : "services"}
      </span>
      <div className="flex items-center gap-1">
        <Button variant="ghost" disabled={currentPage === 0} onClick={onPrevious}>
          <CaretDoubleLeftIcon size={12} aria-hidden="true" />
          Previous
        </Button>
        <span className="px-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          {currentPage + 1} / {totalPages}
        </span>
        <Button variant="ghost" disabled={currentPage >= totalPages - 1} onClick={onNext}>
          Next
          <CaretDoubleRightIcon size={12} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

export function Services() {
  const { services, status, error, refreshing, refresh } = useServices();
  const {
    query,
    setQuery,
    stateFilter,
    setStateFilter,
    startupFilter,
    setStartupFilter,
    stateOptions,
    startupOptions,
    sortKey,
    sortDirection,
    toggleSort,
    currentPage,
    totalPages,
    setPage,
    paginated,
    filteredCount,
    rangeStart,
    rangeEnd,
    activeFilterCount,
    filtersActive,
    resetFilters,
  } = useServiceFilterState(services);
  const { filterOpen, setFilterOpen, filterRootRef, filterButtonRef } = useFilterMenu();
  const [selectedService, setSelectedService] = useState<ServiceInfo | null>(null);
  const selectedServiceRef = useRef<ServiceInfo | null>(null);
  const [drawerClosing, setDrawerClosing] = useState(false);
  const [pendingAction, setPendingAction] = useState<ServiceAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const closeTimer = useRef<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Loupe AI - Services";
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) {
        window.clearTimeout(closeTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    }

    document.addEventListener("keydown", handleShortcut);

    return () => {
      document.removeEventListener("keydown", handleShortcut);
    };
  }, []);

  const counts = useMemo(() => summarizeServices(services), [services]);

  const serviceNames = useMemo(() => {
    return new Map(services.map((service) => [service.name.toLowerCase(), service.displayName]));
  }, [services]);

  useEffect(() => {
    setSelectedService((current) => {
      if (!current) {
        return current;
      }
      return services.find((service) => service.name === current.name) ?? current;
    });
  }, [services]);

  function openService(service: ServiceInfo) {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setSelectedService(service);
    selectedServiceRef.current = service;
    setDrawerClosing(false);
    setPendingAction(null);
    setActionError(null);
    setActionMessage(null);
  }

  async function runServiceAction(action: ServiceAction) {
    if (!selectedService) {
      return;
    }

    const name = selectedService.name;

    await executeServiceAction({
      action,
      name,
      isStillOpen: () => selectedServiceRef.current?.name === name,
      setPendingAction,
      setActionError,
      setActionMessage,
      refresh,
    });
  }

  function closeServiceDrawer() {
    const rowId = selectedService ? serviceRowId(selectedService.name) : null;

    setDrawerClosing(true);
    closeTimer.current = window.setTimeout(() => {
      selectedServiceRef.current = null;
      setSelectedService(null);
      setDrawerClosing(false);
      closeTimer.current = null;
      if (rowId) {
        document.getElementById(rowId)?.focus();
      }
    }, 240);
  }

  if (status === "error" && services.length === 0) {
    return <ServicesErrorScreen error={error} onRetry={refresh} />;
  }

  if (status === "loading" && services.length === 0) {
    return <ServicesLoadingScreen />;
  }

  return (
    <Screen>
      <h1 className="sr-only">Services</h1>

      <ServiceSummary
        total={counts.total}
        running={counts.running}
        stopped={counts.stopped}
        automatic={counts.automatic}
      />

      <Panel className="bg-transparent shadow-none">
        <ServicesToolbar
          query={query}
          onQueryChange={setQuery}
          searchRef={searchRef}
          filterOpen={filterOpen}
          onToggleFilter={() => setFilterOpen((current) => !current)}
          filterRootRef={filterRootRef}
          filterButtonRef={filterButtonRef}
          activeFilterCount={activeFilterCount}
          total={services.length}
          visible={filteredCount}
          stateFilter={stateFilter}
          onState={setStateFilter}
          stateOptions={stateOptions}
          startupFilter={startupFilter}
          onStartup={setStartupFilter}
          startupOptions={startupOptions}
          filtersActive={filtersActive}
          onReset={resetFilters}
          status={status}
          refreshing={refreshing}
          onRefresh={refresh}
        />

        {filteredCount === 0 ? (
          <EmptyServices total={services.length} onReset={resetFilters} />
        ) : (
          <>
            <ServiceTable
              rows={paginated}
              sortKey={sortKey}
              sortDirection={sortDirection}
              onSort={toggleSort}
              onSelect={openService}
            />

            <ServicesPagination
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              filteredCount={filteredCount}
              currentPage={currentPage}
              totalPages={totalPages}
              onPrevious={() => setPage(Math.max(0, currentPage - 1))}
              onNext={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
            />
          </>
        )}
      </Panel>

      {selectedService ? (
        <ServiceDrawer
          key={selectedService.name}
          service={selectedService}
          serviceNames={serviceNames}
          closing={drawerClosing}
          pendingAction={pendingAction}
          actionError={actionError}
          actionMessage={actionMessage}
          onAction={(action) => {
            void runServiceAction(action);
          }}
          onClose={closeServiceDrawer}
        />
      ) : null}
    </Screen>
  );
}
