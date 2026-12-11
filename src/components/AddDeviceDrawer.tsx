import { CaretDownIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { invoke } from "@tauri-apps/api/core";

import { DeviceCategorySelect } from "@/components/DeviceCategorySelect";
import { Button } from "@/components/primitives/Button";
import { createDeviceEntry, normalizeIp, parseDeviceList } from "@/lib/deviceCatalog";
import { cn } from "@/lib/utils";
import type { DeviceCatalogEntry, DeviceCategory, PrinterInstall } from "@/types/device";

const INPUT_CLASS =
  "h-9 w-full bg-surface-muted px-3 text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring focus:outline-none";

const ROW_INPUT_CLASS =
  "h-8 w-full min-w-0 px-2 text-[11px] text-foreground placeholder:text-muted-foreground/60 focus:ring-2 focus:ring-ring focus:outline-none";

const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)_1.75rem] items-center gap-2";

type Draft = {
  ip: string;
  category: DeviceCategory;
  model: string;
  serial: string;
};

const EMPTY_DRAFT: Draft = {
  ip: "",
  category: "printer",
  model: "",
  serial: "",
};

type BulkRow = {
  id: number;
  ip: string;
  name: string;
  serial: string;
};

// The pasted label includes the serial in parentheses; keep it in its own column.
// Raw label is used so trailing notes like "OLD 44" survive the round trip.
function nameWithoutSerial(label: string, serial: string | null): string {
  if (!serial) {
    return label;
  }

  return label.replace(`(${serial})`, "").replace(/\s+/g, " ").trim() || label;
}

function draftFromEntry(entry: DeviceCatalogEntry | null): Draft {
  if (!entry) {
    return EMPTY_DRAFT;
  }

  return {
    ip: entry.ip,
    category: entry.category,
    model: entry.model ?? "",
    serial: entry.serial ?? "",
  };
}

const DRIVER_SELECT_CLASS =
  "h-9 w-full appearance-none bg-surface-muted pr-8 pl-3 text-[11px] text-foreground focus:ring-2 focus:ring-ring focus:outline-none";

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/// Picks the installed driver whose name best matches the model.
function matchDriver(drivers: string[], model: string): string | null {
  const target = normalize(model);

  if (target.length === 0) {
    return null;
  }

  const direct = drivers.find((driver) => normalize(driver).includes(target));

  if (direct) {
    return direct;
  }

  const tokens = model
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
  let best: { driver: string; score: number } | null = null;

  for (const driver of drivers) {
    const normalized = normalize(driver);
    const score = tokens.filter((token) => normalized.includes(token)).length;

    if (score > 0 && (best === null || score > best.score)) {
      best = { driver, score };
    }
  }

  return best?.driver ?? null;
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[11px] font-medium text-muted-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="text-[10px] leading-4 text-muted-foreground/80">{hint}</p> : null}
    </div>
  );
}

export function AddDeviceDrawer({
  closing,
  onClose,
  existing,
  entry = null,
  onSubmit,
}: {
  closing: boolean;
  onClose: () => void;
  existing: DeviceCatalogEntry[];
  entry?: DeviceCatalogEntry | null;
  onSubmit: (entries: DeviceCatalogEntry[]) => void;
}) {
  const ipRef = useRef<HTMLInputElement>(null);
  const bulkRef = useRef<HTMLTextAreaElement>(null);
  const driverTouched = useRef(false);
  const rowSeq = useRef(0);
  const [draft, setDraft] = useState<Draft>(() => draftFromEntry(entry));
  const [error, setError] = useState<string | null>(null);
  const [multiple, setMultiple] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [rows, setRows] = useState<BulkRow[]>([]);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const [drivers, setDrivers] = useState<string[]>([]);
  const [driversLoading, setDriversLoading] = useState(false);
  const [driver, setDriver] = useState("");
  const [installOnPc, setInstallOnPc] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const input = ipRef.current;
    input?.focus();

    if (entry) {
      input?.select();
    }
  }, [entry]);

  useEffect(() => {
    if (multiple) {
      bulkRef.current?.focus();
    }
  }, [multiple]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (entry) {
      return;
    }

    let cancelled = false;
    setDriversLoading(true);

    invoke<string[]>("list_printer_drivers")
      .then((names) => {
        if (!cancelled) {
          setDrivers(names);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDrivers([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDriversLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [entry]);

  const matchedDriver = matchDriver(drivers, draft.model);

  useEffect(() => {
    if (driverTouched.current || drivers.length === 0) {
      return;
    }

    setDriver(matchedDriver ?? "");
  }, [drivers, matchedDriver]);

  function patchDraft(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  }

  function nextRowId(): number {
    rowSeq.current += 1;
    return rowSeq.current;
  }

  function fillRows(text: string) {
    setBulkText(text);
    setError(null);
    setBulkNotice(null);

    if (text.trim().length === 0) {
      setRows([]);
      return;
    }

    const parsed = parseDeviceList(text, existing, "printer");

    setRows(
      parsed.entries.map((item) => ({
        id: nextRowId(),
        ip: item.entry.ip,
        name: nameWithoutSerial(item.rawLabel, item.entry.serial),
        serial: item.entry.serial ?? "",
      })),
    );

    if (parsed.issues.length > 0) {
      const first = parsed.issues[0];
      setBulkNotice(
        `Skipped ${parsed.issues.length} unreadable line${
          parsed.issues.length === 1 ? "" : "s"
        } (line ${first.line}: ${first.reason.toLowerCase()}).`,
      );
    }
  }

  function addRow() {
    setRows((current) => [...current, { id: nextRowId(), ip: "", name: "", serial: "" }]);
    setError(null);
  }

  function patchRow(id: number, patch: Partial<Omit<BulkRow, "id">>) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    setError(null);
  }

  function removeRow(id: number) {
    setRows((current) => current.filter((row) => row.id !== id));
  }

  function isUpdating(ip: string): boolean {
    const normalized = normalizeIp(ip.trim());
    return normalized !== null && existing.some((item) => item.ip === normalized);
  }

  const updateCount = rows.reduce((count, row) => count + (isUpdating(row.ip) ? 1 : 0), 0);
  const submitLabel = entry
    ? "Save changes"
    : multiple
      ? rows.length === 0
        ? "Add devices"
        : updateCount === 0
          ? `Add ${rows.length} device${rows.length === 1 ? "" : "s"}`
          : updateCount === rows.length
            ? `Update ${rows.length} device${rows.length === 1 ? "" : "s"}`
            : `Save ${rows.length} device${rows.length === 1 ? "" : "s"}`
      : "Add device";

  function toggleMultiple(next: boolean) {
    setMultiple(next);
    setError(null);
    setBulkNotice(null);
  }

  function submitMultiple() {
    if (rows.length === 0) {
      setError("Paste a device list or add a row first.");
      return;
    }

    const seen = new Set<string>();
    const prepared: DeviceCatalogEntry[] = [];
    const problems: string[] = [];

    rows.forEach((row, index) => {
      const ip = normalizeIp(row.ip.trim());

      if (!ip) {
        problems.push(`Row ${index + 1}: enter a valid IPv4 address.`);
        return;
      }

      if (seen.has(ip)) {
        problems.push(`Row ${index + 1}: ${ip} is listed twice.`);
        return;
      }

      seen.add(ip);

      const name = row.name.trim();

      if (name.length === 0) {
        problems.push(`Row ${index + 1}: enter a device name.`);
        return;
      }

      prepared.push(createDeviceEntry(ip, name, row.serial));
    });

    if (problems.length > 0) {
      setError(problems.slice(0, 4).join(" "));
      return;
    }

    onSubmit(prepared);
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (entry === null && multiple) {
      submitMultiple();
      return;
    }

    const ip = normalizeIp(draft.ip.trim());

    if (!ip) {
      setError("Enter a valid IPv4 address, for example 10.10.179.40.");
      ipRef.current?.focus();
      return;
    }

    if (existing.some((item) => item.ip === ip && item.ip !== entry?.ip)) {
      setError(`${ip} is already in the catalog.`);
      ipRef.current?.focus();
      return;
    }

    const model = draft.model.trim() || null;
    // The name is no longer edited. Keep the existing one, otherwise fall back
    // to the model or the address so the record stays identifiable.
    const label = entry?.label ?? model ?? ip;
    const install = entry === null && draft.category === "printer" && installOnPc;

    if (install) {
      if (driver.length === 0) {
        setError("Select an installed printer driver.");
        return;
      }

      setSaving(true);

      try {
        await invoke<PrinterInstall>("install_printer", { ip, name: label, driver });
      } catch (installError) {
        setSaving(false);
        setError(installError instanceof Error ? installError.message : String(installError));
        return;
      }

      setSaving(false);
    }

    onSubmit([
      {
        ip,
        label,
        category: draft.category,
        model,
        location: entry?.location ?? null,
        serial: draft.serial.trim() || null,
        note: entry?.note ?? null,
        previousIp: entry ? (entry.ip === ip ? entry.previousIp : entry.ip) : null,
      },
    ]);
    onClose();
  }

  return (
    <>
      <div
        className={cn(
          "fixed inset-0 z-40 bg-background/60 duration-240",
          closing ? "animate-out fade-out" : "animate-in fade-in",
        )}
        onClick={onClose}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={entry ? "Edit device" : "Add device"}
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-screen w-full flex-col border-l border-border bg-surface shadow-card transition-[width] duration-240 ease-soft",
          multiple ? "lg:w-3/4" : "lg:w-1/4",
          closing
            ? "animate-out fade-out slide-out-to-right"
            : "animate-in fade-in slide-in-from-right",
        )}
      >
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[13px] font-medium text-foreground">
              {entry ? "Edit device" : "Add device"}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close device drawer"
              className="text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
            >
              <XIcon size={14} weight="fill" aria-hidden="true" />
            </button>
          </div>

          {entry === null ? (
            <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-foreground">
              <input
                type="checkbox"
                checked={multiple}
                onChange={(event) => toggleMultiple(event.target.checked)}
                className="size-3.5 accent-[var(--primary)]"
              />
              <span className="font-medium">Add Multiple</span>
              <span className="text-[10px] text-muted-foreground">
                Paste a list to add many devices at once.
              </span>
            </label>
          ) : null}
        </div>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-6">
            {entry === null && multiple ? (
              <div className="flex flex-col gap-3">
                <Field
                  id="device-bulk"
                  label="Paste device list"
                  hint="One device per line, for example 10.10.179.40 - WF-C5790 (INKRITE OB4). Pasting fills the rows below."
                >
                  <textarea
                    ref={bulkRef}
                    id="device-bulk"
                    value={bulkText}
                    onChange={(event) => fillRows(event.target.value)}
                    placeholder={"10.10.179.40 - WF-C5790 (INKRITE OB4)\n10.10.179.41 - WF-C5790 (RODZCOM OB4)"}
                    rows={3}
                    autoComplete="off"
                    spellCheck={false}
                    className={cn(INPUT_CLASS, "h-auto resize-y py-2 font-mono leading-5")}
                  />
                </Field>

                <div className="border border-border-subtle">
                  <div
                    className={cn(
                      ROW_GRID,
                      "bg-surface-muted px-2 py-1.5 text-[10px] font-medium text-muted-foreground",
                    )}
                  >
                    <span>IP</span>
                    <span>Name</span>
                    <span>Serial</span>
                    <span />
                  </div>

                  {rows.length === 0 ? (
                    <p className="px-2 py-3 text-[11px] text-muted-foreground">
                      Paste a device list above or add a row below.
                    </p>
                  ) : (
                    rows.map((row, index) => {
                      const updating = isUpdating(row.ip);
                      const surface = updating ? "bg-transparent" : "bg-surface-muted";

                      return (
                        <div
                          key={row.id}
                          title={
                            updating ? "Pasting updates this existing catalog entry." : undefined
                          }
                          className={cn(
                            ROW_GRID,
                            "border-t border-border-subtle px-2 py-1.5",
                            updating && "bg-warning-soft",
                          )}
                        >
                          <input
                            value={row.ip}
                            onChange={(event) => patchRow(row.id, { ip: event.target.value })}
                            placeholder="10.10.179.40"
                            inputMode="decimal"
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={`Row ${index + 1} IP address`}
                            className={cn(ROW_INPUT_CLASS, surface, "font-mono")}
                          />
                          <input
                            value={row.name}
                            onChange={(event) => patchRow(row.id, { name: event.target.value })}
                            placeholder="WF-C5790 (INKRITE OB4)"
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={`Row ${index + 1} name`}
                            className={cn(ROW_INPUT_CLASS, surface)}
                          />
                          <input
                            value={row.serial}
                            onChange={(event) => patchRow(row.id, { serial: event.target.value })}
                            placeholder="X8H5078910"
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={`Row ${index + 1} serial`}
                            className={cn(ROW_INPUT_CLASS, surface, "font-mono")}
                          />
                          <button
                            type="button"
                            onClick={() => removeRow(row.id)}
                            aria-label={`Remove row ${index + 1}`}
                            className="inline-flex size-6 items-center justify-center text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-critical"
                          >
                            <TrashIcon size={11} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={addRow}
                    className="inline-flex items-center gap-1 text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
                  >
                    + Add row
                  </button>
                  <span className="text-[10px] tabular-nums text-muted-foreground">
                    {updateCount > 0
                      ? `${updateCount} update${updateCount === 1 ? "" : "s"} · `
                      : ""}
                    {rows.length} device{rows.length === 1 ? "" : "s"}
                  </span>
                </div>

                {updateCount > 0 ? (
                  <p className="text-[10px] leading-4 text-warning">
                    Highlighted rows already exist and will be updated.
                  </p>
                ) : null}

                {bulkNotice ? (
                  <p className="text-[10px] leading-4 text-warning">{bulkNotice}</p>
                ) : null}

                <p className="text-[10px] leading-4 text-muted-foreground">
                  Bulk add saves these devices to the catalog and updates any matching IP. It does
                  not install drivers or queues; use a single add for that.
                </p>
              </div>
            ) : (
              <>
                <Field id="device-ip" label="IP address" hint="The device's fixed address.">
                  <input
                    ref={ipRef}
                    id="device-ip"
                    value={draft.ip}
                    onChange={(event) => patchDraft({ ip: event.target.value })}
                    placeholder="10.10.179.40"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    className={cn(INPUT_CLASS, "font-mono")}
                  />
                </Field>

                <Field id="device-category" label="Category">
                  <DeviceCategorySelect
                    id="device-category"
                    value={draft.category}
                    onChange={(category) => patchDraft({ category })}
                  />
                </Field>

                <Field id="device-model" label="Model">
                  <input
                    id="device-model"
                    value={draft.model}
                    onChange={(event) => patchDraft({ model: event.target.value })}
                    placeholder="WF-C5790"
                    autoComplete="off"
                    spellCheck={false}
                    className={cn(INPUT_CLASS, "font-mono")}
                  />
                </Field>

                <Field id="device-serial" label="Serial">
                  <input
                    id="device-serial"
                    value={draft.serial}
                    onChange={(event) => patchDraft({ serial: event.target.value })}
                    placeholder="X8H5078910"
                    autoComplete="off"
                    spellCheck={false}
                    className={cn(INPUT_CLASS, "font-mono")}
                  />
                </Field>
              </>
            )}

            {entry === null && !multiple && draft.category === "printer" ? (
              <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
                <label className="flex items-start gap-2 text-[11px] text-foreground">
                  <input
                    type="checkbox"
                    checked={installOnPc}
                    onChange={(event) => setInstallOnPc(event.target.checked)}
                    className="mt-0.5 size-3.5 accent-[var(--primary)]"
                  />
                  <span className="flex flex-col gap-0.5">
                    Install on this PC
                    <span className="text-[10px] leading-3 text-muted-foreground">
                      Creates a static TCP/IP port and a print queue.
                    </span>
                  </span>
                </label>

                {installOnPc ? (
                  <Field id="device-driver" label="Driver">
                    {driversLoading ? (
                      <p className="text-[11px] text-muted-foreground">Reading installed drivers</p>
                    ) : drivers.length === 0 ? (
                      <p className="text-[11px] text-warning">
                        No printer drivers are installed on this PC.
                      </p>
                    ) : (
                      <div className="relative flex items-center">
                        <select
                          id="device-driver"
                          value={driver}
                          onChange={(event) => {
                            driverTouched.current = true;
                            setDriver(event.target.value);
                          }}
                          className={DRIVER_SELECT_CLASS}
                        >
                          <option value="">Select a driver</option>
                          {drivers.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                        <CaretDownIcon
                          size={10}
                          className="pointer-events-none absolute right-2 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </div>
                    )}
                    {!driversLoading && drivers.length > 0 ? (
                      <p
                        className={cn(
                          "text-[10px] leading-3",
                          matchedDriver ? "text-success" : "text-warning",
                        )}
                      >
                        {matchedDriver
                          ? "Matching driver detected."
                          : draft.model.trim().length === 0
                            ? "Enter a model to detect its driver."
                            : "No installed driver matches this model. Choose one manually."}
                      </p>
                    ) : null}
                  </Field>
                ) : null}
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-[11px] leading-4 text-critical">
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            <Button variant="ghost" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving}>
              {saving ? "Installing" : submitLabel}
            </Button>
          </div>
        </form>
      </aside>
    </>
  );
}
