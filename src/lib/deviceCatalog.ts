import type {
  DeviceCatalogEntry,
  DeviceCategory,
  DeviceEntryStatus,
  DeviceLineIssue,
  DeviceListParse,
  ParsedDeviceLine,
} from "@/types/device";

const IP_LINE = /^(\d{1,3}(?:\.\d{1,3}){3})\b\s*(.*)$/;
const OLD_NOTE = /\bOLD\s+(\d{1,3})\s*$/i;
const MODEL = /\b[A-Z]{1,2}(?:-[A-Z])?\d{3,5}\b/;
const SERIAL = /^[A-Z0-9]{8,}$/;
const PAREN = /\(([^)]+)\)/g;

export const DEVICE_CATEGORIES: { id: DeviceCategory; label: string }[] = [
  { id: "printer", label: "Printer" },
  { id: "phone", label: "Phone" },
  { id: "camera", label: "Camera" },
  { id: "access-point", label: "Access point" },
  { id: "other", label: "Other" },
];

export function deviceCategoryLabel(category: DeviceCategory): string {
  return DEVICE_CATEGORIES.find((item) => item.id === category)?.label ?? "Other";
}

export function normalizeIp(value: string): string | null {
  const parts = value.trim().split(".");

  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) {
    return null;
  }

  const octets = parts.map(Number);
  const valid = octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255);

  if (!valid) {
    return null;
  }

  return octets.join(".");
}

function deriveEntry(ip: string, label: string, category: DeviceCategory): DeviceCatalogEntry {
  let rest = label;
  let note: string | null = null;
  let previousIp: string | null = null;

  const old = rest.match(OLD_NOTE);

  if (old) {
    const suffix = Number(old[1]);
    note = `OLD ${old[1]}`;

    if (Number.isInteger(suffix) && suffix >= 0 && suffix <= 255) {
      previousIp = `${ip.split(".").slice(0, 3).join(".")}.${suffix}`;
    }

    rest = rest.replace(OLD_NOTE, "").trim();
  }

  let serial: string | null = null;
  const locations: string[] = [];

  for (const match of rest.matchAll(PAREN)) {
    const value = match[1].trim();

    if (serial === null && SERIAL.test(value) && /\d/.test(value) && /[A-Z]/.test(value)) {
      serial = value;
    } else if (value.length > 0) {
      locations.push(value);
    }
  }

  const model = rest.match(MODEL);
  // Parenthesized text that is not the serial is part of how the tech names the
  // device (usually the office or desk), so keep it in the model shown on cards.
  const modelLabel = model
    ? [model[0], ...locations.map((value) => `(${value})`)].join(" ")
    : null;

  return {
    ip,
    label: rest.replace(/\s+/g, " ").trim(),
    category,
    model: modelLabel,
    location: locations.length > 0 ? locations.join(" / ") : null,
    serial,
    note,
    previousIp,
  };
}

export function createDeviceEntry(
  ip: string,
  name: string,
  serial: string,
  category: DeviceCategory = "printer",
): DeviceCatalogEntry {
  const entry = deriveEntry(ip, name.replace(/\s+/g, " ").trim(), category);
  const value = serial.trim();

  return value.length > 0 ? { ...entry, serial: value } : entry;
}

function sameEntry(left: DeviceCatalogEntry, right: DeviceCatalogEntry): boolean {
  return (
    left.label === right.label &&
    left.category === right.category &&
    left.model === right.model &&
    left.location === right.location &&
    left.serial === right.serial &&
    left.note === right.note &&
    left.previousIp === right.previousIp
  );
}

export function parseDeviceList(
  text: string,
  catalog: DeviceCatalogEntry[] = [],
  category: DeviceCategory = "printer",
): DeviceListParse {
  const known = new Map(catalog.map((entry) => [entry.ip, entry]));
  const entries: ParsedDeviceLine[] = [];
  const issues: DeviceLineIssue[] = [];
  const seen = new Map<string, number>();
  let title: string | null = null;
  let sawEntry = false;
  let lines = 0;

  text.split(/\r?\n/).forEach((raw, index) => {
    const lineNumber = index + 1;
    const line = raw
      .trim()
      .replace(/^(?:[>•·*]+\s*|-\s+(?=\d))/, "")
      .trim();

    if (line.length === 0) {
      return;
    }

    lines += 1;

    const match = line.match(IP_LINE);

    if (!match) {
      if (!sawEntry && issues.length === 0) {
        title = title ? `${title} ${line}` : line;
      } else {
        issues.push({ line: lineNumber, text: line, reason: "No IP address found" });
      }

      return;
    }

    const ip = normalizeIp(match[1]);

    if (!ip) {
      issues.push({
        line: lineNumber,
        text: line,
        reason: `${match[1]} is not a valid IPv4 address`,
      });
      return;
    }

    const rawLabel = match[2].replace(/^[-–—:=]\s*/, "").trim();

    if (rawLabel.length === 0) {
      issues.push({ line: lineNumber, text: line, reason: "No device name after the IP" });
      return;
    }

    const entry = deriveEntry(ip, rawLabel.replace(/\s+/g, " "), category);

    if (entry.label.length === 0) {
      issues.push({ line: lineNumber, text: line, reason: "No device name after the IP" });
      return;
    }

    const firstLine = seen.get(ip);

    if (firstLine !== undefined) {
      issues.push({
        line: lineNumber,
        text: line,
        reason: `Duplicate IP, first seen on line ${firstLine}`,
      });
      return;
    }

    seen.set(ip, lineNumber);
    sawEntry = true;

    const existing = known.get(ip);
    let status: DeviceEntryStatus = "new";

    if (existing) {
      status = sameEntry(existing, entry) ? "unchanged" : "changed";
    }

    entries.push({ line: lineNumber, ip, rawLabel, entry, status });
  });

  return { title, entries, issues, lines };
}

export function compareIp(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);

  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }

  return 0;
}

export function mergeDeviceCatalog(
  current: DeviceCatalogEntry[],
  incoming: DeviceCatalogEntry[],
): DeviceCatalogEntry[] {
  const byIp = new Map(current.map((entry) => [entry.ip, entry]));

  for (const entry of incoming) {
    byIp.set(entry.ip, entry);
  }

  return [...byIp.values()].sort((left, right) => compareIp(left.ip, right.ip));
}

export function addMissingDeviceEntries(
  current: DeviceCatalogEntry[],
  incoming: DeviceCatalogEntry[],
): DeviceCatalogEntry[] {
  const known = new Set(current.map((entry) => entry.ip));
  const additions = incoming.filter((entry) => !known.has(entry.ip));

  return additions.length === 0 ? current : mergeDeviceCatalog(current, additions);
}
