import { useMemo, useRef, useState, type ReactNode } from "react";

import { DevicesIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";

import { AddDeviceDrawer } from "@/components/AddDeviceDrawer";
import { DeviceCategorySelect } from "@/components/DeviceCategorySelect";
import { Button } from "@/components/primitives/Button";
import { StatusMark, type MarkTone } from "@/components/primitives/StatusMark";
import { useDevicePings, type DevicePingState } from "@/hooks/useDevicePings";
import { deviceCategoryLabel, mergeDeviceCatalog, parseDeviceList } from "@/lib/deviceCatalog";
import { cn } from "@/lib/utils";
import type { DeviceCatalogEntry, DeviceCategory, ParsedDeviceLine } from "@/types/device";

const STATUS_TONE: Record<ParsedDeviceLine["status"], MarkTone> = {
  new: "info",
  changed: "warning",
  unchanged: "muted",
};

const STATUS_LABEL: Record<ParsedDeviceLine["status"], string> = {
  new: "New",
  changed: "Changed",
  unchanged: "Present",
};

function Chip({
  children,
  mono = false,
  tone = "muted",
}: {
  children: ReactNode;
  mono?: boolean;
  tone?: "muted" | "warning";
}) {
  return (
    <span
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

function EntryChips({ entry }: { entry: DeviceCatalogEntry }) {
  return (
    <span className="flex flex-wrap gap-1">
      {entry.model ? <Chip mono>{entry.model}</Chip> : null}
      {entry.location ? <Chip>{entry.location}</Chip> : null}
      {entry.serial ? <Chip mono>{entry.serial}</Chip> : null}
      {entry.previousIp ? <Chip mono tone="warning">{`was ${entry.previousIp}`}</Chip> : null}
    </span>
  );
}

function PingStatus({ value }: { value: DevicePingState | undefined }) {
  if (!value) {
    return null;
  }

  if (value.state === "checking") {
    return <StatusMark tone="muted">Checking</StatusMark>;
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

  const { result } = value;

  if (!result.reachable) {
    return (
      <span title={result.status}>
        <StatusMark tone="critical" labelTone>
          Offline
        </StatusMark>
      </span>
    );
  }

  const detail = result.rttMs === null ? "Online" : `Online ${result.rttMs} ms`;

  return (
    <span title={`${result.status} · TTL ${result.ttl ?? "unknown"}`}>
      <StatusMark tone="success" labelTone>
        {detail}
      </StatusMark>
    </span>
  );
}

export function DeviceCatalogSection() {
  const [text, setText] = useState("");
  const [catalog, setCatalog] = useState<DeviceCatalogEntry[]>([]);
  const [pasteCategory, setPasteCategory] = useState<DeviceCategory>("printer");
  const [addOpen, setAddOpen] = useState(false);
  const [addClosing, setAddClosing] = useState(false);
  const addCloseTimer = useRef<number | null>(null);
  const parsed = useMemo(
    () => parseDeviceList(text, catalog, pasteCategory),
    [text, catalog, pasteCategory],
  );
  const { pings, ping } = useDevicePings();

  const fresh = parsed.entries.filter((item) => item.status === "new").length;
  const changed = parsed.entries.filter((item) => item.status === "changed").length;
  const present = parsed.entries.filter((item) => item.status === "unchanged").length;
  const applicable = parsed.entries.filter((item) => item.status !== "unchanged");

  function openAdd() {
    if (addCloseTimer.current !== null) {
      window.clearTimeout(addCloseTimer.current);
      addCloseTimer.current = null;
    }

    setAddClosing(false);
    setAddOpen(true);
  }

  function closeAdd() {
    setAddClosing(true);
    addCloseTimer.current = window.setTimeout(() => {
      setAddOpen(false);
      setAddClosing(false);
      addCloseTimer.current = null;
    }, 240);
  }

  function apply() {
    const ips = applicable.map((item) => item.entry.ip);
    setCatalog((current) => mergeDeviceCatalog(current, applicable.map((item) => item.entry)));
    setText("");
    ping(ips);
  }

  let summary = "Paste a list, one device per line: IP - name.";

  if (text.trim().length > 0) {
    const parts = [`${parsed.entries.length} read`];

    if (fresh > 0) {
      parts.push(`${fresh} new`);
    }

    if (changed > 0) {
      parts.push(`${changed} changed`);
    }

    if (present > 0) {
      parts.push(`${present} present`);
    }

    if (parsed.issues.length > 0) {
      parts.push(`${parsed.issues.length} skipped`);
    }

    summary = `${parts.join(", ")}.`;
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <DevicesIcon size={14} aria-hidden="true" />
          <h2 className="text-[13px] font-medium text-foreground">Device catalog</h2>
        </div>
        <Button variant="quiet" onClick={openAdd}>
          <PlusIcon size={12} aria-hidden="true" />
          Add
        </Button>
      </div>

      <div className="flex flex-col gap-3 border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="device-list" className="text-[11px] font-medium text-muted-foreground">
            Paste device list
          </label>
          <div className="flex items-center gap-2">
            <label htmlFor="paste-category" className="text-[10px] text-muted-foreground">
              Category
            </label>
            <DeviceCategorySelect
              id="paste-category"
              value={pasteCategory}
              onChange={setPasteCategory}
            />
          </div>
        </div>

        <textarea
          id="device-list"
          value={text}
          rows={6}
          spellCheck={false}
          onChange={(event) => setText(event.target.value)}
          aria-describedby="device-list-summary"
          placeholder={
            "10.10.179.40 - WF-C5790 (INKRITE OB4)\n10.10.179.41 - WF-C5790 (RODZCOM OB4)"
          }
          className="w-full resize-y bg-surface-muted px-3 py-2 font-mono text-[11px] leading-5 text-foreground placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring focus:outline-none"
        />

        {parsed.title ? (
          <p className="text-[11px] text-muted-foreground">
            List: <span className="text-foreground">{parsed.title}</span>
          </p>
        ) : null}

        {parsed.entries.length > 0 ? (
          <div className="border border-border-subtle">
            <table className="w-full text-left">
              <caption className="sr-only">Devices read from the pasted list</caption>
              <thead>
                <tr className="border-b border-border-subtle">
                  <th
                    scope="col"
                    className="w-32 px-3 py-2 text-[10px] font-medium text-muted-foreground"
                  >
                    IP
                  </th>
                  <th scope="col" className="px-3 py-2 text-[10px] font-medium text-muted-foreground">
                    Name
                  </th>
                  <th
                    scope="col"
                    className="hidden px-3 py-2 text-[10px] font-medium text-muted-foreground sm:table-cell"
                  >
                    Reads as
                  </th>
                  <th
                    scope="col"
                    className="w-24 px-3 py-2 text-[10px] font-medium text-muted-foreground"
                  >
                    State
                  </th>
                </tr>
              </thead>
              <tbody>
                {parsed.entries.map((item) => (
                  <tr
                    key={item.ip}
                    className="border-b border-border-subtle align-top last:border-b-0"
                  >
                    <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap text-foreground">
                      {item.ip}
                    </td>
                    <td className="px-3 py-2 text-[12px] text-foreground">{item.entry.label}</td>
                    <td className="hidden px-3 py-2 sm:table-cell">
                      <EntryChips entry={item.entry} />
                    </td>
                    <td className="px-3 py-2">
                      <StatusMark tone={STATUS_TONE[item.status]} labelTone>
                        {STATUS_LABEL[item.status]}
                      </StatusMark>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {parsed.issues.length > 0 ? (
          <div className="border border-border-subtle bg-warning-soft px-3 py-2">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-warning">
              <WarningCircleIcon size={12} aria-hidden="true" />
              {parsed.issues.length} line{parsed.issues.length === 1 ? "" : "s"} skipped
            </p>
            <ul className="mt-1.5 flex max-h-32 flex-col gap-1 overflow-y-auto">
              {parsed.issues.map((issue) => (
                <li
                  key={`${issue.line}-${issue.text}`}
                  className="text-[11px] leading-4 text-muted-foreground"
                >
                  <span className="font-mono text-warning">Line {issue.line}</span> {issue.reason}
                  <span className="ml-2 font-mono text-[10px] break-all text-muted-foreground/80">
                    {issue.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p id="device-list-summary" className="text-[11px] text-muted-foreground">
            {summary}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setText("")} disabled={text.length === 0}>
              Clear
            </Button>
            <Button variant="primary" onClick={apply} disabled={applicable.length === 0}>
              Apply {applicable.length} device{applicable.length === 1 ? "" : "s"}
            </Button>
          </div>
        </div>

        {catalog.length > 0 ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[11px] font-medium text-foreground">Catalog</p>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => ping(catalog.map((entry) => entry.ip))}
                  className="text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
                >
                  Ping all
                </button>
                <p className="text-[10px] text-muted-foreground">
                  {catalog.length} devices. Session only until the catalog store is wired.
                </p>
              </div>
            </div>
            <div className="border border-border-subtle">
              {catalog.map((entry) => (
                <div
                  key={entry.ip}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle px-3 py-2 last:border-b-0"
                >
                  <span className="font-mono text-[11px] text-foreground">{entry.ip}</span>
                  <Chip>{deviceCategoryLabel(entry.category)}</Chip>
                  <span className="min-w-0 text-[12px] text-foreground">{entry.label}</span>
                  <PingStatus value={pings[entry.ip]} />
                  <span className="ml-auto">
                    <EntryChips entry={entry} />
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {addOpen ? (
        <AddDeviceDrawer
          closing={addClosing}
          onClose={closeAdd}
          existing={catalog}
          onAdd={(entry) => {
            setCatalog((current) => mergeDeviceCatalog(current, [entry]));
            ping([entry.ip]);
          }}
        />
      ) : null}
    </section>
  );
}
