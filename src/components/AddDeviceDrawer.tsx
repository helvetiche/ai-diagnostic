import { XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { DeviceCategorySelect } from "@/components/DeviceCategorySelect";
import { Button } from "@/components/primitives/Button";
import { normalizeIp } from "@/lib/deviceCatalog";
import { cn } from "@/lib/utils";
import type { DeviceCatalogEntry, DeviceCategory } from "@/types/device";

const INPUT_CLASS =
  "h-9 w-full bg-surface-muted px-3 text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:ring-2 focus:ring-ring focus:outline-none";

type Draft = {
  ip: string;
  label: string;
  category: DeviceCategory;
  model: string;
  location: string;
  serial: string;
};

const EMPTY_DRAFT: Draft = {
  ip: "",
  label: "",
  category: "printer",
  model: "",
  location: "",
  serial: "",
};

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
  onAdd,
}: {
  closing: boolean;
  onClose: () => void;
  existing: DeviceCatalogEntry[];
  onAdd: (entry: DeviceCatalogEntry) => void;
}) {
  const ipRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ipRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function patchDraft(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const ip = normalizeIp(draft.ip.trim());

    if (!ip) {
      setError("Enter a valid IPv4 address, for example 10.10.179.40.");
      ipRef.current?.focus();
      return;
    }

    if (existing.some((entry) => entry.ip === ip)) {
      setError(`${ip} is already in the catalog.`);
      ipRef.current?.focus();
      return;
    }

    const label = draft.label.trim().replace(/\s+/g, " ");

    if (label.length === 0) {
      setError("Enter a device name.");
      return;
    }

    onAdd({
      ip,
      label,
      category: draft.category,
      model: draft.model.trim() || null,
      location: draft.location.trim() || null,
      serial: draft.serial.trim() || null,
      note: null,
      previousIp: null,
    });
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
        aria-label="Add device"
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-screen w-full max-w-[380px] flex-col border-l border-border bg-surface shadow-card duration-240",
          closing
            ? "animate-out fade-out slide-out-to-right"
            : "animate-in fade-in slide-in-from-right",
        )}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <h2 className="text-[13px] font-medium text-foreground">Add device</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add device"
            className="text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
          >
            <XIcon size={14} weight="fill" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-6">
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

            <Field id="device-name" label="Name">
              <input
                id="device-name"
                value={draft.label}
                onChange={(event) => patchDraft({ label: event.target.value })}
                placeholder="WF-C5790 (INKRITE OB4)"
                autoComplete="off"
                className={INPUT_CLASS}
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

            <Field id="device-location" label="Location">
              <input
                id="device-location"
                value={draft.location}
                onChange={(event) => patchDraft({ location: event.target.value })}
                placeholder="INKRITE OB4"
                autoComplete="off"
                className={INPUT_CLASS}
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

            {error ? (
              <p role="alert" className="text-[11px] leading-4 text-critical">
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              Add device
            </Button>
          </div>
        </form>
      </aside>
    </>
  );
}
