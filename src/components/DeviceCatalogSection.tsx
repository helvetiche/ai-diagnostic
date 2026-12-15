import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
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

function pingSnapshot(state: DevicePingState | undefined): DevicePing | null {
  if (!state || state.state === "error") {
    return null;
  }

  return state.state === "done" ? state.result : state.last;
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

function averagePingTone(
  averagePing: number | null,
): "default" | "success" | "warning" | "critical" {
  if (averagePing === null) {
    return "default";
  }

  if (averagePing > 175) {
    return "critical";
  }

  if (averagePing > 100) {
    return "warning";
  }

  return "success";
}

function DevicesStatTile({
  total,
  online,
  offline,
  pending,
}: {
  total: number;
  online: number;
  offline: number;
  pending: number;
}) {
  const checkedPercent = total > 0 ? ((online + offline) / total) * 100 : 0;

  return (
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
  );
}

function OnlineStatTile({
  total,
  online,
  degraded,
}: {
  total: number;
  online: number;
  degraded: number;
}) {
  const onlinePercent = total > 0 ? (online / total) * 100 : 0;

  return (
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
  );
}

function OfflineStatTile({
  total,
  offline,
  pending,
}: {
  total: number;
  offline: number;
  pending: number;
}) {
  const offlinePercent = total > 0 ? (offline / total) * 100 : 0;

  return (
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
  );
}

function AveragePingStatTile({
  averagePing,
  responded,
}: {
  averagePing: number | null;
  responded: number;
}) {
  const quality = averagePing === null ? null : pingQuality(averagePing);

  return (
    <div>
      <Reading
        label="Avg ping"
        value={averagePing === null ? "—" : String(Math.round(averagePing))}
        unit={averagePing === null ? undefined : "ms"}
        tone={averagePingTone(averagePing)}
        icon={<PulseIcon size={12} />}
        size="compact"
        status={averagePing === null ? undefined : <StatChip>{responded} responding</StatChip>}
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
  return (
    <div className="grid grid-cols-4 divide-x divide-border-subtle border border-border [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:p-3 sm:[&>div]:p-4">
      <DevicesStatTile total={total} online={online} offline={offline} pending={pending} />
      <OnlineStatTile total={total} online={online} degraded={degraded} />
      <OfflineStatTile total={total} offline={offline} pending={pending} />
      <AveragePingStatTile averagePing={averagePing} responded={responded} />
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
    <dialog
      open
      id="connection-filters"
      aria-label="Filter devices"
      className="pop-enter glass absolute top-full right-0 bottom-auto left-auto z-30 m-0 mt-2 max-h-[min(70vh,34rem)] w-[20rem] max-w-[calc(100vw-2rem)] overflow-y-auto border-0 p-4"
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
    </dialog>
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

function HistoryAside({ history, online }: { history: number[]; online: boolean }) {
  return (
    <div className="border border-border-subtle px-1 py-0.5">
      <Sparkline
        values={history}
        width={112}
        height={20}
        color={online ? "var(--success)" : "var(--muted-foreground)"}
      />
    </div>
  );
}

function AdapterSubline({ ip, name }: { ip: string; name: string | null }) {
  return (
    <p className="truncate text-[10px] leading-3 text-muted-foreground">
      Adapter <span className="font-mono">{ip}</span>
      {name ? ` (${name})` : ""}
    </p>
  );
}

function AdapterModeChip({ network }: { network: { adapterDhcp: boolean | null } }) {
  const mode = adapterModeLabel(network);

  if (!mode) {
    return null;
  }

  return <Chip title={`This PC's adapter is ${mode.toLowerCase()}`}>{mode}</Chip>;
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
  const result = pingSnapshot(pingState);
  const online = result?.reachable ?? false;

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
          {network ? <AdapterModeChip network={network} /> : null}
          <EntryChips entry={entry} />
        </>
      }
      subline={
        network?.adapterIp ? (
          <AdapterSubline ip={network.adapterIp} name={network.adapterName} />
        ) : null
      }
      aside={<HistoryAside history={history} online={online} />}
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

function SharedPrinterHeader({
  printer,
  pingState,
}: {
  printer: SharedPrinter;
  pingState: DevicePingState | undefined;
}) {
  return (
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
  );
}

function SharedPrinterChips({ printer }: { printer: SharedPrinter }) {
  const reported = printer.status && printer.status !== "Normal" ? printer.status : null;

  return (
    <>
      <Chip>Printer</Chip>
      {printer.driver ? <Chip mono>{printer.driver}</Chip> : null}
      <AdapterModeChip network={printer} />
      {reported ? (
        <Chip tone="warning" title="Reported by Windows">
          {reported}
        </Chip>
      ) : null}
      {printer.server ? <Chip mono>{`\\\\${printer.server}`}</Chip> : null}
    </>
  );
}

function SharedPrinterBody({
  printer,
  result,
}: {
  printer: SharedPrinter;
  result: DevicePing | null;
}) {
  if (result) {
    return <PingLatency result={result} />;
  }

  if (printer.ip) {
    return null;
  }

  return (
    <p className="border-t border-border-subtle pt-1.5 text-[10px] leading-3 text-muted-foreground">
      Windows reports no address for this connection, so it cannot be pinged.
    </p>
  );
}

const SharedPrinterCard = memo(function SharedPrinterCard({
  printer,
  pingState,
  history,
}: {
  printer: SharedPrinter;
  pingState: DevicePingState | undefined;
  history: number[];
}) {
  const result = pingSnapshot(pingState);
  const online = result?.reachable ?? false;

  return (
    <CardFrame
      header={<SharedPrinterHeader printer={printer} pingState={pingState} />}
      title={printer.name}
      chips={<SharedPrinterChips printer={printer} />}
      subline={
        printer.adapterIp ? (
          <AdapterSubline ip={printer.adapterIp} name={printer.adapterName} />
        ) : null
      }
      aside={printer.ip ? <HistoryAside history={history} online={online} /> : null}
      body={<SharedPrinterBody printer={printer} result={result} />}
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

function ErrorNotices({
  syncError,
  storeError,
}: {
  syncError: string | null;
  storeError: string | null;
}) {
  return (
    <>
      {syncError ? (
        <p className="text-[10px] leading-4 text-critical">Printer sync: {syncError}</p>
      ) : null}
      {storeError ? (
        <p className="text-[10px] leading-4 text-critical">Catalog store: {storeError}</p>
      ) : null}
    </>
  );
}

function CatalogToolbar({
  query,
  onQueryChange,
  filterOpen,
  onToggleFilters,
  activeFilterCount,
  filterRootRef,
  filterButtonRef,
  catalogTotal,
  visibleTotal,
  statusFilter,
  onStatus,
  statusCounts,
  categoryFilter,
  onCategory,
  categoryCounts,
  sortKey,
  onSort,
  filtersActive,
  onResetFilters,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  filterOpen: boolean;
  onToggleFilters: () => void;
  activeFilterCount: number;
  filterRootRef: RefObject<HTMLDivElement | null>;
  filterButtonRef: RefObject<HTMLButtonElement | null>;
  catalogTotal: number;
  visibleTotal: number;
  statusFilter: StatusFilter;
  onStatus: (value: StatusFilter) => void;
  statusCounts: Record<PingStatus, number>;
  categoryFilter: DeviceCategory | "all";
  onCategory: (value: DeviceCategory | "all") => void;
  categoryCounts: Record<DeviceCategory, number>;
  sortKey: SortKey;
  onSort: (value: SortKey) => void;
  filtersActive: boolean;
  onResetFilters: () => void;
}) {
  return (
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
            onChange={(event) => onQueryChange(event.target.value)}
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
            onClick={onToggleFilters}
          >
            <SlidersHorizontalIcon size={13} aria-hidden="true" />
            Filter
            <FilterCount count={activeFilterCount} />
          </Button>

          {filterOpen ? (
            <ConnectionFilterPanel
              total={catalogTotal}
              visible={visibleTotal}
              statusFilter={statusFilter}
              onStatus={onStatus}
              statusCounts={statusCounts}
              categoryFilter={categoryFilter}
              onCategory={onCategory}
              categoryCounts={categoryCounts}
              sortKey={sortKey}
              onSort={onSort}
              active={filtersActive}
              onReset={onResetFilters}
            />
          ) : null}
        </div>
      </div>
    </Panel>
  );
}

function FilterEmptyNotice({ show }: { show: boolean }) {
  if (!show) {
    return null;
  }

  return (
    <p className="text-[11px] text-muted-foreground">
      No devices match the current search or filters.
    </p>
  );
}

function DeviceGrid({
  entries,
  system,
  pings,
  history,
  onEdit,
  onDelete,
  onShare,
  onAdd,
}: {
  entries: DeviceCatalogEntry[];
  system: Record<string, SystemPrinter>;
  pings: Record<string, DevicePingState>;
  history: Record<string, number[]>;
  onEdit: (entry: DeviceCatalogEntry) => void;
  onDelete: (entry: DeviceCatalogEntry) => void;
  onShare: (entry: DeviceCatalogEntry) => void;
  onAdd: () => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {entries.map((entry) => (
        <DeviceCard
          key={entry.ip}
          entry={entry}
          network={system[entry.ip]}
          pingState={pings[entry.ip]}
          history={history[entry.ip] ?? EMPTY_HISTORY}
          onEdit={onEdit}
          onDelete={onDelete}
          onShare={onShare}
        />
      ))}
      <AddDeviceCard onClick={onAdd} />
    </div>
  );
}

function SharedPrinterList({
  printers,
  pings,
  history,
}: {
  printers: SharedPrinter[];
  pings: Record<string, DevicePingState>;
  history: Record<string, number[]>;
}) {
  if (printers.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] font-medium text-muted-foreground">Shared printers</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {printers.map((printer) => (
          <SharedPrinterCard
            key={`${printer.server}\\${printer.name}`}
            printer={printer}
            pingState={printer.ip ? pings[printer.ip] : undefined}
            history={printer.ip ? (history[printer.ip] ?? EMPTY_HISTORY) : EMPTY_HISTORY}
          />
        ))}
      </div>
    </div>
  );
}

function CatalogDrawers({
  catalog,
  drawerOpen,
  drawerClosing,
  editing,
  onCloseDrawer,
  onSubmitEntries,
  shareDevice,
  shareClosing,
  onCloseShare,
}: {
  catalog: DeviceCatalogEntry[];
  drawerOpen: boolean;
  drawerClosing: boolean;
  editing: DeviceCatalogEntry | null;
  onCloseDrawer: () => void;
  onSubmitEntries: (entries: DeviceCatalogEntry[]) => void;
  shareDevice: DeviceCatalogEntry | null;
  shareClosing: boolean;
  onCloseShare: () => void;
}) {
  return (
    <>
      {drawerOpen ? (
        <AddDeviceDrawer
          closing={drawerClosing}
          onClose={onCloseDrawer}
          existing={catalog}
          entry={editing}
          onSubmit={onSubmitEntries}
        />
      ) : null}

      {shareDevice ? (
        <FileTransferDrawer
          key={shareDevice.ip}
          device={shareDevice}
          closing={shareClosing}
          onClose={onCloseShare}
        />
      ) : null}
    </>
  );
}

function initialCatalog(): DeviceCatalogEntry[] {
  const stored = preloadCache.deviceCatalog;
  const scan = preloadCache.printerScan;

  if (!stored) {
    return [];
  }

  return scan ? addMissingDeviceEntries(stored, scan.tcpIp.map(printerEntry)) : stored;
}

function systemByIp(scan: PrinterScan | null): Record<string, SystemPrinter> {
  const byIp: Record<string, SystemPrinter> = {};

  for (const printer of scan?.tcpIp ?? []) {
    byIp[printer.ip] = printer;
  }

  return byIp;
}

function collectTargets(catalog: DeviceCatalogEntry[], shared: SharedPrinter[]): string[] {
  const all = [
    ...catalog.map((entry) => entry.ip),
    ...shared.flatMap((printer) => (printer.ip ? [printer.ip] : [])),
  ];

  return [...new Set(all)];
}

type CatalogStats = {
  total: number;
  online: number;
  offline: number;
  pending: number;
  degraded: number;
  responded: number;
  averagePing: number | null;
};

function catalogStats(targets: string[], pings: Record<string, DevicePingState>): CatalogStats {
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
}

type CatalogView = {
  query: string;
  statusFilter: StatusFilter;
  categoryFilter: DeviceCategory | "all";
  sortKey: SortKey;
  pings: Record<string, DevicePingState>;
};

function filterCatalog(catalog: DeviceCatalogEntry[], view: CatalogView): DeviceCatalogEntry[] {
  const term = view.query.trim().toLowerCase();

  const filtered = catalog.filter((entry) => {
    if (view.categoryFilter !== "all" && entry.category !== view.categoryFilter) {
      return false;
    }

    if (view.statusFilter !== "all" && pingStatus(view.pings[entry.ip]) !== view.statusFilter) {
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
    if (view.sortKey === "name") {
      return left.label.localeCompare(right.label);
    }

    if (view.sortKey === "status") {
      const rank =
        STATUS_RANK[pingStatus(view.pings[left.ip])] -
        STATUS_RANK[pingStatus(view.pings[right.ip])];
      return rank !== 0 ? rank : compareIp(left.ip, right.ip);
    }

    if (view.sortKey === "ping") {
      const leftRtt = pingRtt(view.pings[left.ip]) ?? Number.POSITIVE_INFINITY;
      const rightRtt = pingRtt(view.pings[right.ip]) ?? Number.POSITIVE_INFINITY;
      return leftRtt !== rightRtt ? leftRtt - rightRtt : compareIp(left.ip, right.ip);
    }

    return compareIp(left.ip, right.ip);
  });
}

function countStatuses(
  catalog: DeviceCatalogEntry[],
  pings: Record<string, DevicePingState>,
): Record<PingStatus, number> {
  const counts: Record<PingStatus, number> = { online: 0, offline: 0, checking: 0 };

  for (const entry of catalog) {
    counts[pingStatus(pings[entry.ip])] += 1;
  }

  return counts;
}

function countCategories(catalog: DeviceCatalogEntry[]): Record<DeviceCategory, number> {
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
}

function filterCount(statusFilter: StatusFilter, categoryFilter: DeviceCategory | "all"): number {
  return (statusFilter !== "all" ? 1 : 0) + (categoryFilter !== "all" ? 1 : 0);
}

function filtersAreActive(count: number, sortKey: SortKey, query: string): boolean {
  return count > 0 || sortKey !== "ip" || query.trim().length > 0;
}

function shouldShowFilterEmpty(catalogCount: number, visibleCount: number): boolean {
  return catalogCount > 0 && visibleCount === 0;
}

function useCatalogBootstrap(
  loaded: RefObject<boolean>,
  syncPrinters: () => Promise<void>,
  onCatalog: (entries: DeviceCatalogEntry[]) => void,
  onStoreError: (message: string) => void,
) {
  const syncStarted = useRef(false);

  useEffect(() => {
    if (syncStarted.current) {
      return;
    }

    // The boot sequence already loaded the catalog and the printer scan.
    if (preloadCache.deviceCatalog !== null && preloadCache.printerScan !== null) {
      return;
    }

    syncStarted.current = true;
    let cancelled = false;

    void (async () => {
      try {
        if (preloadCache.deviceCatalog !== null) {
          if (!cancelled) {
            onCatalog(preloadCache.deviceCatalog);
          }
        } else {
          const stored = await invoke<DeviceCatalogEntry[]>("list_devices");
          if (cancelled) {
            return;
          }
          preloadCache.setDeviceCatalog(stored);
          onCatalog(stored);
        }
      } catch (error) {
        // Do not enable autosave or merge printers over a catalog that could
        // not be read; that would replace the stored entries with a partial one.
        if (!cancelled) {
          onStoreError(errorMessage(error));
        }
        return;
      }

      if (cancelled) {
        return;
      }

      loaded.current = true;
      await syncPrinters();
    })();

    return () => {
      cancelled = true;
    };
  }, [loaded, onCatalog, onStoreError, syncPrinters]);
}

function useCatalogPersistence(
  loaded: RefObject<boolean>,
  catalog: DeviceCatalogEntry[],
  onStoreError: (message: string | null) => void,
) {
  useEffect(() => {
    if (!loaded.current) {
      return;
    }

    preloadCache.setDeviceCatalog(catalog);

    void invoke("save_device_catalog", { devices: catalog })
      .then(() => onStoreError(null))
      .catch((error: unknown) => {
        onStoreError(errorMessage(error));
      });
  }, [loaded, catalog, onStoreError]);
}

function useFilterDismissal(
  open: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  buttonRef: RefObject<HTMLButtonElement | null>,
  setOpen: (open: boolean) => void,
) {
  useEffect(() => {
    if (!open) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, rootRef, buttonRef, setOpen]);
}

function usePingLoop(targets: string[], ping: (ips: string[]) => void) {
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
}

export function DeviceCatalogSection() {
  const [catalog, setCatalog] = useState<DeviceCatalogEntry[]>(initialCatalog);
  const [system, setSystem] = useState<Record<string, SystemPrinter>>(() =>
    systemByIp(preloadCache.printerScan),
  );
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

      setSystem(systemByIp(scan));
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

  useCatalogBootstrap(loaded, syncPrinters, setCatalog, setStoreError);
  useCatalogPersistence(loaded, catalog, setStoreError);

  const targets = useMemo(() => collectTargets(catalog, shared), [catalog, shared]);
  const stats = useMemo(() => catalogStats(targets, pings), [targets, pings]);
  const visibleCatalog = useMemo(
    () => filterCatalog(catalog, { query, statusFilter, categoryFilter, sortKey, pings }),
    [catalog, query, statusFilter, categoryFilter, sortKey, pings],
  );
  const statusCounts = useMemo(() => countStatuses(catalog, pings), [catalog, pings]);
  const categoryCounts = useMemo(() => countCategories(catalog), [catalog]);

  const activeFilterCount = filterCount(statusFilter, categoryFilter);
  const filtersActive = filtersAreActive(activeFilterCount, sortKey, query);

  useFilterDismissal(filterOpen, filterRootRef, filterButtonRef, setFilterOpen);
  usePingLoop(targets, ping);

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

      <ErrorNotices syncError={syncError} storeError={storeError} />

      <CatalogToolbar
        query={query}
        onQueryChange={setQuery}
        filterOpen={filterOpen}
        onToggleFilters={() => setFilterOpen((current) => !current)}
        activeFilterCount={activeFilterCount}
        filterRootRef={filterRootRef}
        filterButtonRef={filterButtonRef}
        catalogTotal={catalog.length}
        visibleTotal={visibleCatalog.length}
        statusFilter={statusFilter}
        onStatus={setStatusFilter}
        statusCounts={statusCounts}
        categoryFilter={categoryFilter}
        onCategory={setCategoryFilter}
        categoryCounts={categoryCounts}
        sortKey={sortKey}
        onSort={setSortKey}
        filtersActive={filtersActive}
        onResetFilters={resetFilters}
      />

      <FilterEmptyNotice show={shouldShowFilterEmpty(catalog.length, visibleCatalog.length)} />

      <DeviceGrid
        entries={visibleCatalog}
        system={system}
        pings={pings}
        history={history}
        onEdit={openDrawer}
        onDelete={removeEntry}
        onShare={openShare}
        onAdd={handleAdd}
      />

      <SharedPrinterList printers={shared} pings={pings} history={history} />

      <CatalogDrawers
        catalog={catalog}
        drawerOpen={drawerOpen}
        drawerClosing={drawerClosing}
        editing={editing}
        onCloseDrawer={closeDrawer}
        onSubmitEntries={saveEntries}
        shareDevice={shareDevice}
        shareClosing={shareClosing}
        onCloseShare={closeShare}
      />
    </section>
  );
}
