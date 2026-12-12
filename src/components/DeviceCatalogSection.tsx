import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { invoke } from "@tauri-apps/api/core";
import {
  BroadcastIcon,
  CameraIcon,
  ClockIcon,
  DesktopTowerIcon,
  DeviceMobileIcon,
  ListNumbersIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  PrinterIcon,
  PulseIcon,
  QuestionIcon,
  ShareNetworkIcon,
  SlidersHorizontalIcon,
  SquaresFourIcon,
  TextAaIcon,
  TrashIcon,
  WifiHighIcon,
  WifiSlashIcon,
} from "@phosphor-icons/react";

import { AddDeviceDrawer } from "@/components/AddDeviceDrawer";
import { FileTransferDrawer } from "@/components/FileTransferDrawer";
import { FilterCount } from "@/components/FilterCount";
import { Sparkline } from "@/components/Sparkline";
import { Button } from "@/components/primitives/Button";
import { Meter, type MeterTone } from "@/components/primitives/Meter";
import { Panel } from "@/components/primitives/Panel";
import { Reading } from "@/components/primitives/Reading";
import { StatusMark } from "@/components/primitives/StatusMark";
import { useDevicePings, type DevicePingState } from "@/hooks/useDevicePings";
import {
  addMissingDeviceEntries,
  compareIp,
  DEVICE_CATEGORIES,
  deviceCategoryLabel,
  mergeDeviceCatalog,
} from "@/lib/deviceCatalog";
import { errorMessage } from "@/lib/errors";
import { preloadCache } from "@/lib/preloadCache";
import { cn } from "@/lib/utils";
import type {
  DeviceCatalogEntry,
  DeviceCategory,
  DevicePing,
  PrinterScan,
  SharedPrinter,
  SystemPrinter,
} from "@/types/device";

const ACTION_CLASS =
  "inline-flex items-center gap-1 text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground disabled:pointer-events-none disabled:opacity-45";

const CONTROL_CLASS =
  "h-10 w-full bg-surface-muted px-3 text-[12px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";

// Shared fallback so a card without history keeps the same prop identity.
const EMPTY_HISTORY: number[] = [];

type PingStatus = "online" | "offline" | "checking";
type StatusFilter = "all" | PingStatus;
type SortKey = "ip" | "name" | "status" | "ping";

const STATUS_RANK: Record<PingStatus, number> = {
  online: 0,
  checking: 1,
  offline: 2,
};

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All statuses" },
  { id: "online", label: "Online" },
  { id: "offline", label: "Offline" },
  { id: "checking", label: "Checking" },
];

const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: "ip", label: "IP address" },
  { id: "name", label: "Name" },
  { id: "status", label: "Status" },
  { id: "ping", label: "Ping" },
];

type OptionTone = "muted" | "primary" | "info" | "success" | "warning" | "critical";

const OPTION_TONE: Record<OptionTone, string> = {
  muted: "text-muted-foreground",
  primary: "text-primary",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  critical: "text-critical",
};

const STATUS_ICONS: Record<StatusFilter, ReactNode> = {
  all: <SquaresFourIcon size={13} />,
  online: <WifiHighIcon size={13} />,
  offline: <WifiSlashIcon size={13} />,
  checking: <ClockIcon size={13} />,
};

const STATUS_TONES: Record<StatusFilter, OptionTone> = {
  all: "muted",
  online: "success",
  offline: "critical",
  checking: "warning",
};

const CATEGORY_ICONS: Record<DeviceCategory, ReactNode> = {
  printer: <PrinterIcon size={13} />,
  phone: <DeviceMobileIcon size={13} />,
  camera: <CameraIcon size={13} />,
  "access-point": <BroadcastIcon size={13} />,
  other: <QuestionIcon size={13} />,
};

const CATEGORY_TONES: Record<DeviceCategory, OptionTone> = {
  printer: "info",
  phone: "success",
  camera: "warning",
  "access-point": "primary",
  other: "muted",
};

const SORT_ICONS: Record<SortKey, ReactNode> = {
  ip: <ListNumbersIcon size={13} />,
  name: <TextAaIcon size={13} />,
  status: <SquaresFourIcon size={13} />,
  ping: <PulseIcon size={13} />,
};

function pingStatus(state: DevicePingState | undefined): PingStatus {
  if (!state) {
    return "checking";
  }

  if (state.state === "error") {
    return "offline";
  }

  const result = state.state === "done" ? state.result : state.last;

  if (!result) {
    return "checking";
  }

  return result.reachable ? "online" : "offline";
}

function pingRtt(state: DevicePingState | undefined): number | null {
  if (!state || state.state === "error") {
    return null;
  }

  const result = state.state === "done" ? state.result : state.last;

  return result?.reachable ? result.rttMs : null;
}

function Chip({
  children,
  mono = false,
  tone = "muted",
  title,
}: {
  children: ReactNode;
  mono?: boolean;
  tone?: "muted" | "warning";
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center bg-surface-muted px-1.5 py-0.5 text-[10px] leading-4 whitespace-nowrap",
        mono && "font-mono",
        tone === "warning" ? "text-warning" : "text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

type StatChipTone = "muted" | "success" | "warning" | "critical";

const STAT_CHIP_TONE: Record<StatChipTone, string> = {
  muted: "text-muted-foreground",
  success: "text-success",
  warning: "text-warning",
  critical: "text-critical",
};

function StatChip({ tone = "muted", children }: { tone?: StatChipTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center border border-border-subtle bg-surface-muted px-1.5 py-0.5 font-mono text-[10px] leading-3 whitespace-nowrap capitalize",
        STAT_CHIP_TONE[tone],
      )}
    >
      {children}
    </span>
  );
}

function StatNote({ children }: { children?: ReactNode }) {
  return (
    <p className="mt-1 min-h-4 truncate font-mono text-[11px] leading-4 tabular-nums text-muted-foreground">
      {children ?? "\u00A0"}
    </p>
  );
}

function ConnectionStats({
  total,
  online,
  offline,
  pending,
  degraded,
  responded,
  averagePing,
}: {
  total: number;
  online: number;
  offline: number;
  pending: number;
  degraded: number;
  responded: number;
  averagePing: number | null;
}) {
  const averageTone: "default" | "success" | "warning" | "critical" =
    averagePing === null
      ? "default"
      : averagePing > 175
        ? "critical"
        : averagePing > 100
          ? "warning"
          : "success";
  const quality = averagePing === null ? null : pingQuality(averagePing);
  const checkedPercent = total > 0 ? ((online + offline) / total) * 100 : 0;
  const onlinePercent = total > 0 ? (online / total) * 100 : 0;
  const offlinePercent = total > 0 ? (offline / total) * 100 : 0;

  return (
    <div className="grid grid-cols-4 divide-x divide-border-subtle border border-border [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:p-3 sm:[&>div]:p-4">
      <div>
        <Reading
          label="Devices"
          value={String(total)}
          icon={<DesktopTowerIcon size={12} />}
          size="compact"
          status={pending > 0 ? <StatChip>{pending} checking</StatChip> : undefined}
        />
        <div className="mt-auto">
          <Meter
            label="Devices checked"
            value={checkedPercent}
            tone={total > 0 && online + offline === total ? "success" : "neutral"}
          />
          <StatNote>{total === 0 ? "Nothing tracked yet" : "Catalog and shared"}</StatNote>
        </div>
      </div>
      <div>
        <Reading
          label="Online"
          value={String(online)}
          tone={online > 0 ? "success" : "default"}
          icon={<WifiHighIcon size={12} />}
          size="compact"
          status={
            degraded > 0 ? (
              <StatChip tone="warning">{degraded} degraded</StatChip>
            ) : online > 0 ? (
              <StatChip tone="success">live</StatChip>
            ) : undefined
          }
        />
        <div className="mt-auto">
          <Meter
            label="Online share"
            value={onlinePercent}
            tone={degraded > 0 ? "warning" : online > 0 ? "success" : "neutral"}
          />
          <StatNote>{online > 0 ? "Reachable" : "None online"}</StatNote>
        </div>
      </div>
      <div>
        <Reading
          label="Offline"
          value={String(offline)}
          tone={offline > 0 ? "critical" : "default"}
          icon={<WifiSlashIcon size={12} />}
          size="compact"
          status={
            offline > 0 ? (
              <StatChip tone="critical">no reply</StatChip>
            ) : pending > 0 ? (
              <StatChip>{pending} checking</StatChip>
            ) : total > 0 ? (
              <StatChip tone="success">all up</StatChip>
            ) : undefined
          }
        />
        <div className="mt-auto">
          <Meter
            label="Offline share"
            value={offlinePercent}
            tone={offline > 0 ? "critical" : "neutral"}
          />
          <StatNote>{offline > 0 ? "Not reachable" : "None offline"}</StatNote>
        </div>
      </div>
      <div>
        <Reading
          label="Avg ping"
          value={averagePing === null ? "—" : String(Math.round(averagePing))}
          unit={averagePing === null ? undefined : "ms"}
          tone={averageTone}
          icon={<PulseIcon size={12} />}
          size="compact"
          status={
            averagePing === null ? undefined : <StatChip>{responded} responding</StatChip>
          }
        />
        <div className="mt-auto">
          <Meter
            label="Ping quality"
            value={quality?.quality ?? 0}
            tone={quality?.tone ?? "neutral"}
          />
          <StatNote>{averagePing === null ? "No replies yet" : "Average RTT"}</StatNote>
        </div>
      </div>
    </div>
  );
}

function FilterOption({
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
  tone?: OptionTone;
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

function ConnectionFilterPanel({
  total,
  visible,
  statusFilter,
  onStatus,
  statusCounts,
  categoryFilter,
  onCategory,
  categoryCounts,
  sortKey,
  onSort,
  active,
  onReset,
}: {
  total: number;
  visible: number;
  statusFilter: StatusFilter;
  onStatus: (value: StatusFilter) => void;
  statusCounts: Record<PingStatus, number>;
  categoryFilter: DeviceCategory | "all";
  onCategory: (value: DeviceCategory | "all") => void;
  categoryCounts: Record<DeviceCategory, number>;
  sortKey: SortKey;
  onSort: (value: SortKey) => void;
  active: boolean;
  onReset: () => void;
}) {
  return (
    <div
      id="connection-filters"
      role="dialog"
      aria-label="Filter devices"
      className="pop-enter glass absolute top-full right-0 z-30 mt-2 max-h-[min(70vh,34rem)] w-[20rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-4"
    >
      <p className="text-[11px] font-medium text-foreground">Filters</p>

      <section className="mt-3" aria-label="Status">
        <p className="text-[10px] font-medium text-muted-foreground">Status</p>
        <div className="mt-1 flex flex-col gap-0.5">
          {STATUS_FILTERS.map((option) => (
            <FilterOption
              key={option.id}
              label={option.label}
              count={option.id === "all" ? total : statusCounts[option.id]}
              active={statusFilter === option.id}
              onClick={() => onStatus(option.id)}
              icon={STATUS_ICONS[option.id]}
              tone={STATUS_TONES[option.id]}
            />
          ))}
        </div>
      </section>

      <section className="mt-3 border-t border-border-subtle pt-3" aria-label="Category">
        <p className="text-[10px] font-medium text-muted-foreground">Category</p>
        <div className="mt-1 flex flex-col gap-0.5">
          <FilterOption
            label="All categories"
            count={total}
            active={categoryFilter === "all"}
            onClick={() => onCategory("all")}
            icon={<SquaresFourIcon size={13} />}
            tone="muted"
          />
          {DEVICE_CATEGORIES.map((category) => (
            <FilterOption
              key={category.id}
              label={category.label}
              count={categoryCounts[category.id]}
              active={categoryFilter === category.id}
              onClick={() => onCategory(category.id)}
              icon={CATEGORY_ICONS[category.id]}
              tone={CATEGORY_TONES[category.id]}
            />
          ))}
        </div>
      </section>

      <section className="mt-3 border-t border-border-subtle pt-3" aria-label="Sort">
        <p className="text-[10px] font-medium text-muted-foreground">Sort by</p>
        <div className="mt-1 flex flex-col gap-0.5">
          {SORT_OPTIONS.map((option) => (
            <FilterOption
              key={option.id}
              label={option.label}
              active={sortKey === option.id}
              onClick={() => onSort(option.id)}
              icon={SORT_ICONS[option.id]}
            />
          ))}
        </div>
      </section>

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border-subtle pt-3">
        <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
          {visible} of {total} devices
        </span>
        <button
          type="button"
          onClick={onReset}
          disabled={!active}
          className="text-[10px] font-medium text-primary transition-colors duration-[120ms] ease-soft hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          Clear all
        </button>
      </div>
    </div>
  );
}

function EntryChips({ entry }: { entry: DeviceCatalogEntry }) {
  return (
    <span className="flex flex-wrap gap-1">
      {entry.model ? <Chip mono>{entry.model}</Chip> : null}
      {entry.serial ? <Chip mono>{entry.serial}</Chip> : null}
      {entry.previousIp ? <Chip mono tone="warning">{`was ${entry.previousIp}`}</Chip> : null}
    </span>
  );
}

function PingResult({ result }: { result: DevicePing }) {
  if (!result.reachable) {
    return (
      <span title={result.status}>
        <StatusMark tone="critical" labelTone>
          Offline
        </StatusMark>
      </span>
    );
  }

  if (result.lossPct > 0) {
    return (
      <span title={`${result.status} · TTL ${result.ttl ?? "unknown"}`}>
        <StatusMark tone="warning" labelTone>
          Degraded
        </StatusMark>
      </span>
    );
  }

  return (
    <span title={`${result.status} · TTL ${result.ttl ?? "unknown"}`}>
      <StatusMark tone="success" labelTone>
        Online
      </StatusMark>
    </span>
  );
}

function PingStatus({ value }: { value: DevicePingState | undefined }) {
  if (!value) {
    return <StatusMark tone="muted">Not checked</StatusMark>;
  }

  if (value.state === "checking") {
    return value.last ? (
      <PingResult result={value.last} />
    ) : (
      <StatusMark tone="muted">Checking</StatusMark>
    );
  }

  if (value.state === "error") {
    return (
      <span title={value.message}>
        <StatusMark tone="warning" labelTone>
          Unavailable
        </StatusMark>
      </span>
    );
  }

  return <PingResult result={value.result} />;
}

// 0 ms is a full green bar, 250 ms and up is an empty red one.
const PING_CEILING_MS = 250;

function pingQuality(rtt: number | null): { quality: number; tone: MeterTone } | null {
  if (rtt === null) {
    return null;
  }

  const quality = Math.max(0, Math.min(100, 100 - (rtt / PING_CEILING_MS) * 100));
  const tone: MeterTone = quality >= 60 ? "success" : quality >= 30 ? "warning" : "critical";

  return { quality, tone };
}

function PingLatency({ result }: { result: DevicePing }) {
  const quality = pingQuality(result.rttMs);

  return (
    <div className="flex items-center gap-2 border-t border-border-subtle pt-1.5">
      <span className="w-16 shrink-0 font-mono text-[12px] leading-4 tabular-nums text-foreground">
        {result.reachable && result.rttMs !== null ? `${result.rttMs} ms` : "No reply"}
      </span>
      <Meter
        className="flex-1"
        label={`Ping quality for ${result.ip}`}
        value={quality?.quality ?? 0}
        tone={quality?.tone ?? "critical"}
      />
    </div>
  );
}

function adapterModeLabel(
  network: { adapterDhcp: boolean | null } | undefined,
): string | null {
  if (!network || network.adapterDhcp === null) {
    return null;
  }

  return network.adapterDhcp ? "DHCP" : "Static";
}

function CardFrame({
  header,
  title,
  chips,
  subline,
  aside,
  body,
  footer,
}: {
  header: ReactNode;
  title?: ReactNode;
  chips: ReactNode;
  subline?: ReactNode;
  aside?: ReactNode;
  body?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 border border-border-subtle bg-surface p-2.5 [contain:layout_paint_style]">
      <div className="flex items-center justify-between gap-2">{header}</div>

      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          {title ? <span className="truncate text-[12px] text-foreground">{title}</span> : null}
          <div className="flex flex-wrap items-center gap-1">{chips}</div>
          {subline}
        </div>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </div>

      {body}

      {footer ? (
        <div className="mt-auto flex items-center justify-between gap-2">{footer}</div>
      ) : null}
    </div>
  );
}

const DeviceCard = memo(function DeviceCard({
  entry,
  network,
  pingState,
  history,
  onEdit,
  onDelete,
  onShare,
}: {
  entry: DeviceCatalogEntry;
  network: SystemPrinter | undefined;
  pingState: DevicePingState | undefined;
  history: number[];
  onEdit: (entry: DeviceCatalogEntry) => void;
  onDelete: (entry: DeviceCatalogEntry) => void;
  onShare: (entry: DeviceCatalogEntry) => void;
}) {
  const result: DevicePing | null =
    pingState === undefined
      ? null
      : pingState.state === "done"
        ? pingState.result
        : pingState.state === "checking"
          ? pingState.last
          : null;
  const online = result?.reachable ?? false;
  const adapterMode = adapterModeLabel(network);

  return (
    <CardFrame
      header={
        <>
          <span className="truncate font-mono text-[11px] text-foreground">{entry.ip}</span>
          <PingStatus value={pingState} />
        </>
      }
      chips={
        <>
          <Chip>{deviceCategoryLabel(entry.category)}</Chip>
          {adapterMode ? (
            <Chip title={`This PC's adapter is ${adapterMode.toLowerCase()}`}>{adapterMode}</Chip>
          ) : null}
          <EntryChips entry={entry} />
        </>
      }
      subline={
        network?.adapterIp ? (
          <p className="truncate text-[10px] leading-3 text-muted-foreground">
            Adapter <span className="font-mono">{network.adapterIp}</span>
            {network.adapterName ? ` (${network.adapterName})` : ""}
          </p>
        ) : null
      }
      aside={
        <div className="border border-border-subtle px-1 py-0.5">
          <Sparkline
            values={history}
            width={112}
            height={20}
            color={online ? "var(--success)" : "var(--muted-foreground)"}
          />
        </div>
      }
      body={result ? <PingLatency result={result} /> : null}
      footer={
        <div className="ml-auto flex items-center gap-2">
          {entry.category === "phone" ? (
            <button
              type="button"
              onClick={() => onShare(entry)}
              title={`Share files with ${entry.ip}`}
              className={ACTION_CLASS}
            >
              <ShareNetworkIcon size={10} aria-hidden="true" />
              Share
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onEdit(entry)}
            title={`Edit ${entry.ip}`}
            className={ACTION_CLASS}
          >
            <PencilSimpleIcon size={10} aria-hidden="true" />
            Edit
          </button>
          <button
            type="button"
            onClick={() => onDelete(entry)}
            title={`Remove ${entry.ip} from the catalog`}
            className={cn(ACTION_CLASS, "hover:text-critical")}
          >
            <TrashIcon size={10} aria-hidden="true" />
            Delete
          </button>
        </div>
      }
    />
  );
});

const AddDeviceCard = memo(function AddDeviceCard({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[120px] flex-col items-center justify-center gap-2 border border-dashed border-border bg-transparent p-4 text-[12px] font-medium text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface hover:text-foreground focus:ring-2 focus:ring-ring focus:outline-none"
    >
      <PlusIcon size={16} aria-hidden="true" />
      Add Devices
    </button>
  );
});

const SharedPrinterCard = memo(function SharedPrinterCard({
  printer,
  pingState,
  history,
}: {
  printer: SharedPrinter;
  pingState: DevicePingState | undefined;
  history: number[];
}) {
  const result: DevicePing | null =
    pingState === undefined
      ? null
      : pingState.state === "done"
        ? pingState.result
        : pingState.state === "checking"
          ? pingState.last
          : null;
  const online = result?.reachable ?? false;
  const adapterMode = adapterModeLabel(printer);
  const reported = printer.status && printer.status !== "Normal" ? printer.status : null;

  return (
    <CardFrame
      header={
        <>
          <span className="truncate font-mono text-[11px] text-foreground">
            {printer.ip ?? (printer.server ? `\\\\${printer.server}` : "Shared printer")}
          </span>
          {printer.ip ? (
            <PingStatus value={pingState} />
          ) : (
            <StatusMark tone="muted">Shared</StatusMark>
          )}
        </>
      }
      title={printer.name}
      chips={
        <>
          <Chip>Printer</Chip>
          {printer.driver ? <Chip mono>{printer.driver}</Chip> : null}
          {adapterMode ? (
            <Chip title={`This PC's adapter is ${adapterMode.toLowerCase()}`}>{adapterMode}</Chip>
          ) : null}
          {reported ? (
            <Chip tone="warning" title="Reported by Windows">
              {reported}
            </Chip>
          ) : null}
          {printer.server ? <Chip mono>{`\\\\${printer.server}`}</Chip> : null}
        </>
      }
      subline={
        printer.adapterIp ? (
          <p className="truncate text-[10px] leading-3 text-muted-foreground">
            Adapter <span className="font-mono">{printer.adapterIp}</span>
            {printer.adapterName ? ` (${printer.adapterName})` : ""}
          </p>
        ) : null
      }
      aside={
        printer.ip ? (
          <div className="border border-border-subtle px-1 py-0.5">
            <Sparkline
              values={history}
              width={112}
              height={20}
              color={online ? "var(--success)" : "var(--muted-foreground)"}
            />
          </div>
        ) : null
      }
      body={
        result ? (
          <PingLatency result={result} />
        ) : printer.ip ? null : (
          <p className="border-t border-border-subtle pt-1.5 text-[10px] leading-3 text-muted-foreground">
            Windows reports no address for this connection, so it cannot be pinged.
          </p>
        )
      }
    />
  );
});

function printerEntry(printer: SystemPrinter): DeviceCatalogEntry {
  return {
    ip: printer.ip,
    label: printer.name,
    category: "printer",
    model: null,
    location: null,
    serial: null,
    note: null,
    previousIp: null,
  };
}

export function DeviceCatalogSection() {
  const [catalog, setCatalog] = useState<DeviceCatalogEntry[]>(() => {
    const stored = preloadCache.deviceCatalog;
    const scan = preloadCache.printerScan;

    if (!stored) {
      return [];
    }

    return scan ? addMissingDeviceEntries(stored, scan.tcpIp.map(printerEntry)) : stored;
  });
  const [system, setSystem] = useState<Record<string, SystemPrinter>>(() => {
    const scan = preloadCache.printerScan;
    const byIp: Record<string, SystemPrinter> = {};

    for (const printer of scan?.tcpIp ?? []) {
      byIp[printer.ip] = printer;
    }

    return byIp;
  });
  const [shared, setShared] = useState<SharedPrinter[]>(
    () => preloadCache.printerScan?.shared ?? [],
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerClosing, setDrawerClosing] = useState(false);
  const [editing, setEditing] = useState<DeviceCatalogEntry | null>(null);
  const [shareDevice, setShareDevice] = useState<DeviceCatalogEntry | null>(null);
  const [shareClosing, setShareClosing] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const shareCloseTimer = useRef<number | null>(null);
  const syncStarted = useRef(false);
  const loaded = useRef(preloadCache.deviceCatalog !== null);
  const { pings, history, ping, clear } = useDevicePings();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<DeviceCategory | "all">("all");
  const [sortKey, setSortKey] = useState<SortKey>("ip");
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRootRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);

  const syncPrinters = useCallback(async () => {
    try {
      const scan = await invoke<PrinterScan>("list_printers");
      const byIp: Record<string, SystemPrinter> = {};

      for (const printer of scan.tcpIp) {
        byIp[printer.ip] = printer;
      }

      setSystem(byIp);
      setShared(scan.shared);
      preloadCache.setPrinterScan(scan);
      setCatalog((current) => addMissingDeviceEntries(current, scan.tcpIp.map(printerEntry)));
      ping([
        ...scan.tcpIp.map((printer) => printer.ip),
        ...scan.shared.flatMap((printer) => (printer.ip ? [printer.ip] : [])),
      ]);
      setSyncError(null);
    } catch (error) {
      setSyncError(errorMessage(error));
    }
  }, [ping]);

  useEffect(() => {
    if (syncStarted.current) {
      return;
    }

    // The boot sequence already loaded the catalog and the printer scan.
    if (preloadCache.deviceCatalog !== null && preloadCache.printerScan !== null) {
      return;
    }

    syncStarted.current = true;

    void (async () => {
      try {
        if (preloadCache.deviceCatalog !== null) {
          setCatalog(preloadCache.deviceCatalog);
        } else {
          const stored = await invoke<DeviceCatalogEntry[]>("list_devices");
          preloadCache.setDeviceCatalog(stored);
          setCatalog(stored);
        }
      } catch (error) {
        // Do not enable autosave or merge printers over a catalog that could
        // not be read; that would replace the stored entries with a partial one.
        setStoreError(errorMessage(error));
        return;
      }

      loaded.current = true;
      await syncPrinters();
    })();
  }, [syncPrinters]);

  useEffect(() => {
    if (!loaded.current) {
      return;
    }

    preloadCache.setDeviceCatalog(catalog);

    void invoke("save_device_catalog", { devices: catalog })
      .then(() => setStoreError(null))
      .catch((error: unknown) => {
        setStoreError(errorMessage(error));
      });
  }, [catalog]);

  const targets = useMemo(() => {
    const all = [
      ...catalog.map((entry) => entry.ip),
      ...shared.flatMap((printer) => (printer.ip ? [printer.ip] : [])),
    ];

    return [...new Set(all)];
  }, [catalog, shared]);

  const stats = useMemo(() => {
    let online = 0;
    let offline = 0;
    let pending = 0;
    let degraded = 0;
    let responded = 0;
    let rttTotal = 0;

    for (const ip of targets) {
      const state = pings[ip];

      if (!state) {
        pending += 1;
        continue;
      }

      if (state.state === "error") {
        offline += 1;
        continue;
      }

      const result = state.state === "done" ? state.result : state.last;

      if (!result) {
        pending += 1;
        continue;
      }

      if (result.reachable) {
        online += 1;

        if (result.lossPct > 0) {
          degraded += 1;
        }

        if (result.rttMs !== null) {
          responded += 1;
          rttTotal += result.rttMs;
        }
      } else {
        offline += 1;
      }
    }

    return {
      total: targets.length,
      online,
      offline,
      pending,
      degraded,
      responded,
      averagePing: responded > 0 ? rttTotal / responded : null,
    };
  }, [targets, pings]);

  const visibleCatalog = useMemo(() => {
    const term = query.trim().toLowerCase();

    const filtered = catalog.filter((entry) => {
      if (categoryFilter !== "all" && entry.category !== categoryFilter) {
        return false;
      }

      if (statusFilter !== "all" && pingStatus(pings[entry.ip]) !== statusFilter) {
        return false;
      }

      if (term.length === 0) {
        return true;
      }

      const haystack = [
        entry.ip,
        entry.label,
        entry.model ?? "",
        entry.serial ?? "",
        entry.location ?? "",
        entry.note ?? "",
        entry.previousIp ?? "",
        deviceCategoryLabel(entry.category),
      ]
        .join(" ")
        .toLowerCase();

      return haystack.includes(term);
    });

    return [...filtered].sort((left, right) => {
      if (sortKey === "name") {
        return left.label.localeCompare(right.label);
      }

      if (sortKey === "status") {
        const rank =
          STATUS_RANK[pingStatus(pings[left.ip])] - STATUS_RANK[pingStatus(pings[right.ip])];
        return rank !== 0 ? rank : compareIp(left.ip, right.ip);
      }

      if (sortKey === "ping") {
        const leftRtt = pingRtt(pings[left.ip]) ?? Number.POSITIVE_INFINITY;
        const rightRtt = pingRtt(pings[right.ip]) ?? Number.POSITIVE_INFINITY;
        return leftRtt !== rightRtt ? leftRtt - rightRtt : compareIp(left.ip, right.ip);
      }

      return compareIp(left.ip, right.ip);
    });
  }, [catalog, query, statusFilter, categoryFilter, sortKey, pings]);

  const statusCounts = useMemo(() => {
    const counts: Record<PingStatus, number> = { online: 0, offline: 0, checking: 0 };

    for (const entry of catalog) {
      counts[pingStatus(pings[entry.ip])] += 1;
    }

    return counts;
  }, [catalog, pings]);

  const categoryCounts = useMemo(() => {
    const counts: Record<DeviceCategory, number> = {
      printer: 0,
      phone: 0,
      camera: 0,
      "access-point": 0,
      other: 0,
    };

    for (const entry of catalog) {
      counts[entry.category] += 1;
    }

    return counts;
  }, [catalog]);

  const activeFilterCount =
    (statusFilter !== "all" ? 1 : 0) + (categoryFilter !== "all" ? 1 : 0);
  const filtersActive =
    activeFilterCount > 0 || sortKey !== "ip" || query.trim().length > 0;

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

  useEffect(() => {
    if (targets.length === 0) {
      return;
    }

    ping(targets);

    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }

      ping(targets);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [targets, ping]);

  const openDrawer = useCallback((entry: DeviceCatalogEntry | null) => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }

    setEditing(entry);
    setDrawerClosing(false);
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawerClosing(true);
    closeTimer.current = window.setTimeout(() => {
      setDrawerOpen(false);
      setDrawerClosing(false);
      setEditing(null);
      closeTimer.current = null;
    }, 240);
  }, []);

  const openShare = useCallback((entry: DeviceCatalogEntry) => {
    if (shareCloseTimer.current !== null) {
      window.clearTimeout(shareCloseTimer.current);
      shareCloseTimer.current = null;
    }

    setShareDevice(entry);
    setShareClosing(false);
  }, []);

  const closeShare = useCallback(() => {
    setShareClosing(true);
    shareCloseTimer.current = window.setTimeout(() => {
      setShareDevice(null);
      setShareClosing(false);
      shareCloseTimer.current = null;
    }, 240);
  }, []);

  const saveEntries = useCallback(
    (entries: DeviceCatalogEntry[]) => {
      if (entries.length === 0) {
        return;
      }

      const previousIp = editing?.ip ?? null;

      setCatalog((current) =>
        mergeDeviceCatalog(
          previousIp === null ? current : current.filter((item) => item.ip !== previousIp),
          entries,
        ),
      );

      if (previousIp !== null && !entries.some((item) => item.ip === previousIp)) {
        clear([previousIp]);
      }

      ping(entries.map((entry) => entry.ip));
    },
    [editing, clear, ping],
  );

  const removeEntry = useCallback(
    (entry: DeviceCatalogEntry) => {
      setCatalog((current) => current.filter((item) => item.ip !== entry.ip));
      clear([entry.ip]);
    },
    [clear],
  );

  const resetFilters = useCallback(() => {
    setQuery("");
    setStatusFilter("all");
    setCategoryFilter("all");
    setSortKey("ip");
  }, []);

  const handleAdd = useCallback(() => openDrawer(null), [openDrawer]);

  return (
    <section className="flex flex-col gap-3">
      <ConnectionStats
        total={stats.total}
        online={stats.online}
        offline={stats.offline}
        pending={stats.pending}
        degraded={stats.degraded}
        responded={stats.responded}
        averagePing={stats.averagePing}
      />

      {syncError ? (
        <p className="text-[10px] leading-4 text-critical">Printer sync: {syncError}</p>
      ) : null}

      {storeError ? (
        <p className="text-[10px] leading-4 text-critical">Catalog store: {storeError}</p>
      ) : null}

      <Panel className="bg-transparent shadow-none">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <div className="relative min-w-[12rem] flex-1">
            <MagnifyingGlassIcon
              size={13}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search IP, name, model, or serial"
              aria-label="Search devices"
              className={cn(CONTROL_CLASS, "pl-9")}
            />
          </div>

          <div className="relative" ref={filterRootRef}>
            <Button
              ref={filterButtonRef}
              variant="quiet"
              aria-expanded={filterOpen}
              aria-controls="connection-filters"
              onClick={() => setFilterOpen((current) => !current)}
            >
              <SlidersHorizontalIcon size={13} aria-hidden="true" />
              Filter
              <FilterCount count={activeFilterCount} />
            </Button>

            {filterOpen ? (
              <ConnectionFilterPanel
                total={catalog.length}
                visible={visibleCatalog.length}
                statusFilter={statusFilter}
                onStatus={setStatusFilter}
                statusCounts={statusCounts}
                categoryFilter={categoryFilter}
                onCategory={setCategoryFilter}
                categoryCounts={categoryCounts}
                sortKey={sortKey}
                onSort={setSortKey}
                active={filtersActive}
                onReset={resetFilters}
              />
            ) : null}
          </div>
        </div>
      </Panel>

      {catalog.length > 0 && visibleCatalog.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">
          No devices match the current search or filters.
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {visibleCatalog.map((entry) => (
          <DeviceCard
            key={entry.ip}
            entry={entry}
            network={system[entry.ip]}
            pingState={pings[entry.ip]}
            history={history[entry.ip] ?? EMPTY_HISTORY}
            onEdit={openDrawer}
            onDelete={removeEntry}
            onShare={openShare}
          />
        ))}
        <AddDeviceCard onClick={handleAdd} />
      </div>

      {shared.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-medium text-muted-foreground">Shared printers</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {shared.map((printer) => (
              <SharedPrinterCard
                key={`${printer.server}\\${printer.name}`}
                printer={printer}
                pingState={printer.ip ? pings[printer.ip] : undefined}
                history={printer.ip ? (history[printer.ip] ?? EMPTY_HISTORY) : EMPTY_HISTORY}
              />
            ))}
          </div>
        </div>
      ) : null}

      {drawerOpen ? (
        <AddDeviceDrawer
          closing={drawerClosing}
          onClose={closeDrawer}
          existing={catalog}
          entry={editing}
          onSubmit={saveEntries}
        />
      ) : null}

      {shareDevice ? (
        <FileTransferDrawer
          key={shareDevice.ip}
          device={shareDevice}
          closing={shareClosing}
          onClose={closeShare}
        />
      ) : null}
    </section>
  );
}
