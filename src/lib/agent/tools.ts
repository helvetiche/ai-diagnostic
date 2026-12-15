import { invoke } from "@tauri-apps/api/core";

import { serviceAction } from "@/lib/agent/actions";
import { stopProcess } from "@/lib/agent/processActions";
import { runShellCommand } from "@/lib/agent/shellCommands";
import type { Cached } from "@/lib/agent/cache";
import { errorMessage } from "@/lib/errors";
import { formatUptime } from "@/lib/format";
import {
  asRecord,
  clamp,
  clip,
  eventLevelRank,
  formatWhen,
  makeToolResult as result,
  readNumber,
  readString,
  redactAccount,
  redactPath,
  redactText,
} from "@/lib/agent/shape";
import type { AgentTool } from "@/lib/agent/types";
import type { BatteryReport } from "@/types/battery";
import type { DeviceCatalogEntry, PrinterScan } from "@/types/device";
import type { LogsEvent } from "@/types/logs";
import type { PowerRecord } from "@/types/power";
import type {
  PrinterCover,
  PrinterInputTray,
  PrinterOutputTray,
  PrinterStatusReport,
  PrinterSupplyReading,
  PrinterUsageBySize,
  PrinterUsageEntry,
  PrinterWebDetail,
  PrinterWebPaperTray,
  PrinterWebUsage,
} from "@/types/printer";
import type { SignatureResult } from "@/types/signatures";

const MAX_SIGNATURE_PATHS = 80;
/** Inventory changes slowly; events do not. */
const STATIC_LOGS_TTL_MS = 5 * 60_000;

const START_MODES = new Set(["auto", "manual", "disabled", "all"]);
const PROCESS_METRICS = new Set(["memory", "cpu", "gpu"]);
const POWER_KINDS = new Set(["all", "shutdown", "restart", "unexpected", "bugcheck"]);

const CHEMISTRY: Record<number, string> = {
  1: "Other",
  2: "Unknown",
  3: "Lead acid",
  4: "Nickel cadmium",
  5: "Nickel metal hydride",
  6: "Lithium-ion",
  7: "Lithium polymer",
  8: "Zinc air",
  9: "Lithium iron phosphate",
};

const BATTERY_STATUS: Record<number, string> = {
  1: "Other",
  2: "Unknown",
  3: "Full",
  4: "Low",
  5: "Critical",
  6: "Charging",
  7: "Charging, high",
  8: "Charging, low",
  9: "Charging, critical",
  10: "Undefined",
  11: "Partially charged",
};

const MEDIA_TYPE: Record<number, string> = {
  0: "Unspecified",
  3: "HDD",
  4: "SSD",
  5: "SCM",
};

const HEALTH_STATUS: Record<number, string> = {
  0: "Healthy",
  1: "Warning",
  2: "Unhealthy",
  5: "Unknown",
};

const BUS_TYPE: Record<number, string> = {
  0: "Unknown",
  1: "SCSI",
  2: "ATAPI",
  3: "ATA",
  4: "IEEE 1394",
  5: "SSA",
  6: "Fibre Channel",
  7: "USB",
  8: "RAID",
  9: "iSCSI",
  10: "SAS",
  11: "SATA",
  12: "SD",
  13: "MMC",
  14: "Virtual",
  15: "File-backed virtual",
  16: "Storage Spaces",
  17: "NVMe",
  18: "SCM",
  19: "UFS",
};

function lookup(map: Record<number, string>, code: number | null, prefix: string): string | null {
  if (code === null) {
    return null;
  }
  return map[code] ?? `${prefix} ${code}`;
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mb(bytes: number): number {
  return Math.round(bytes / 1024 ** 2);
}

function gb(bytes: number): number {
  return round(bytes / 1024 ** 3, 0);
}

function serviceStartMode(service: { startMode: string }): string {
  const mode = service.startMode.toLowerCase();
  return mode === "automatic" ? "auto" : mode;
}

const USER_WRITABLE = [
  /\\appdata\\/i,
  /\\temp\\/i,
  /\\downloads\\/i,
  /\\public\\/i,
  /\\programdata\\/i,
];

/**
 * Service PathName often carries arguments and quotes. Signature checks need
 * the executable only, so strip the wrapper before verifying.
 */
function binaryPath(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 1 ? trimmed.slice(1, end) : null;
  }

  const match = trimmed.match(/^(.+?\.(?:exe|sys|dll|com|bat|cmd))(?:\s|$)/i);
  if (match) {
    return match[1];
  }

  return trimmed.includes(" ") ? null : trimmed;
}

function isUserWritable(path: string): boolean {
  return USER_WRITABLE.some((pattern) => pattern.test(path));
}

/**
 * Signature checks must stay on local files. A model-supplied UNC path would
 * make Windows authenticate to a remote SMB host just by opening it.
 */
function isLocalAbsolutePath(path: string): boolean {
  return /^(?:[A-Za-z]:\\|\\\\\?\\[A-Za-z]:\\)/.test(path);
}

function prioritize(paths: string[]): string[] {
  const seen = new Set<string>();
  const unique = paths.filter((path) => {
    const key = path.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });

  return unique.sort(
    (left, right) => Number(isUserWritable(right)) - Number(isUserWritable(left)),
  );
}

type SignatureCounts = {
  checked: number;
  valid: number;
  notSigned: number;
  notTrusted: number;
  hashMismatch: number;
  unreadable: number;
  other: number;
};

function signatureCounts(results: SignatureResult[]): SignatureCounts {
  const counts: SignatureCounts = {
    checked: results.length,
    valid: 0,
    notSigned: 0,
    notTrusted: 0,
    hashMismatch: 0,
    unreadable: 0,
    other: 0,
  };

  for (const item of results) {
    switch (item.status) {
      case "Valid":
        counts.valid += 1;
        break;
      case "NotSigned":
        counts.notSigned += 1;
        break;
      case "NotTrusted":
        counts.notTrusted += 1;
        break;
      case "HashMismatch":
        counts.hashMismatch += 1;
        break;
      case "Unreadable":
        counts.unreadable += 1;
        break;
      default:
        counts.other += 1;
    }
  }

  return counts;
}

function signerName(subject: string | null): string | null {
  if (!subject) {
    return null;
  }

  const match = subject.match(/CN=([^,]+)/i);
  return match ? match[1].trim() : subject;
}

function signatureExceptions(
  results: SignatureResult[],
  redact: boolean,
  namesByPath?: Map<string, string[]>,
) {
  return results
    .filter((item) => item.status !== "Valid" || !item.signer)
    .slice(0, 5)
    .map((item) => ({
      name: namesByPath?.get(item.path.toLowerCase())?.[0] ?? null,
      path: clip(redactPath(item.path, redact), 120),
      status: item.status,
      signer: clip(signerName(item.signer), 60),
    }));
}

const MAX_PRINTERS_PER_CALL = 16;
const DEFAULT_SNMP_COMMUNITY = "public";

type KnownPrinter = {
  ip: string;
  label: string | null;
  model: string | null;
  location: string | null;
  installed: string[];
};

type PrinterOutcome = {
  target: KnownPrinter;
  report: PrinterStatusReport | null;
  error: string | null;
};

function parsePrinterIp(value: string): string | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) {
    return null;
  }

  const octets = parts.map(Number);
  if (!octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)) {
    return null;
  }

  return octets.join(".");
}

function printerIpOrder(ip: string): number {
  return ip
    .split(".")
    .map(Number)
    .reduce((total, octet) => total * 256 + octet, 0);
}

async function loadKnownPrinters(): Promise<{
  printers: KnownPrinter[];
  discoveryError: string | null;
}> {
  const [devicesResult, scanResult] = await Promise.allSettled([
    invoke<DeviceCatalogEntry[]>("list_devices"),
    invoke<PrinterScan>("list_printers"),
  ]);
  const errors: string[] = [];

  if (devicesResult.status === "rejected") {
    errors.push(`saved catalog: ${errorMessage(devicesResult.reason)}`);
  }
  if (scanResult.status === "rejected") {
    errors.push(`installed printers: ${errorMessage(scanResult.reason)}`);
  }

  const byIp = new Map<string, KnownPrinter>();
  const ensure = (ip: string): KnownPrinter => {
    let entry = byIp.get(ip);
    if (!entry) {
      entry = { ip, label: null, model: null, location: null, installed: [] };
      byIp.set(ip, entry);
    }
    return entry;
  };

  if (devicesResult.status === "fulfilled") {
    for (const device of devicesResult.value) {
      if (device.category !== "printer") {
        continue;
      }
      const ip = parsePrinterIp(device.ip);
      if (!ip) {
        continue;
      }
      const entry = ensure(ip);
      entry.label = entry.label ?? (device.label || null);
      entry.model = entry.model ?? device.model ?? null;
      entry.location = entry.location ?? device.location ?? null;
    }
  }

  if (scanResult.status === "fulfilled") {
    for (const printer of scanResult.value.tcpIp) {
      const ip = parsePrinterIp(printer.ip);
      if (!ip) {
        continue;
      }
      const entry = ensure(ip);
      entry.label = entry.label ?? (printer.name || null);
      if (printer.name && !entry.installed.includes(printer.name)) {
        entry.installed.push(printer.name);
      }
    }

    for (const printer of scanResult.value.shared) {
      if (!printer.ip) {
        continue;
      }
      const ip = parsePrinterIp(printer.ip);
      if (!ip) {
        continue;
      }
      const entry = ensure(ip);
      entry.label = entry.label ?? (printer.name || null);
      if (printer.name && !entry.installed.includes(printer.name)) {
        entry.installed.push(printer.name);
      }
    }
  }

  return {
    printers: [...byIp.values()].sort(
      (left, right) => printerIpOrder(left.ip) - printerIpOrder(right.ip),
    ),
    discoveryError: errors.length > 0 ? errors.join("; ") : null,
  };
}

function supplyDisplayName(supply: PrinterSupplyReading): string {
  const raw = supply.color ?? supply.label ?? supply.name ?? "supply";
  const normalized = raw.toLowerCase();
  const known = [
    "black",
    "cyan",
    "magenta",
    "yellow",
    "light cyan",
    "light magenta",
    "gray",
    "maintenance",
  ];
  if (known.includes(normalized)) {
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
  return raw;
}

function supplyNote(supply: PrinterSupplyReading): string | null {
  if (supply.percent !== null) {
    return null;
  }
  if (supply.level === -3) {
    return "some remaining";
  }
  if (supply.level !== null && supply.level < 0) {
    return "level unknown";
  }
  if (supply.source === "web" && supply.label) {
    return "level not shown";
  }
  return null;
}

function shapeSupply(
  supply: PrinterSupplyReading,
  detailed: boolean,
  includePart = detailed,
) {
  const note = supplyNote(supply);
  if (!detailed) {
    return {
      color: supply.color ?? supply.label ?? null,
      percent: supply.percent,
      source: supply.source,
      partNumber: includePart ? clip(supply.partNumber, 40) : null,
      note,
    };
  }

  return {
    color: supply.color,
    label: supply.label,
    name: clip(supply.name, 80),
    partNumber: clip(supply.partNumber, 40),
    percent: supply.percent,
    level: supply.level,
    maxCapacity: supply.maxCapacity,
    unit: supply.unit,
    source: supply.source,
    note,
  };
}

function formatCapacityLevel(value: number | null): number | string | null {
  if (value === null) {
    return null;
  }
  if (value === -3) {
    return "some remaining";
  }
  if (value < 0) {
    return "unknown";
  }
  return value;
}

function formatMediaSize(width: number | null, length: number | null): string | null {
  if (width === null || length === null) {
    return null;
  }
  return `${width} x ${length} mm`;
}

function formatNetworkAddress(address: { ip: string; mask: string | null }): string {
  return address.mask ? `${address.ip} (${address.mask})` : address.ip;
}

function shapeInputTray(tray: PrinterInputTray, detailed: boolean) {
  const mediaSize = formatMediaSize(tray.mediaWidthMm, tray.mediaLengthMm);
  if (!detailed) {
    return {
      name: clip(tray.name, 60),
      mediaSize,
      maxCapacity: tray.maxCapacity,
      capacityUnit: tray.capacityUnit,
      currentLevel: formatCapacityLevel(tray.currentLevel),
      mediaType: clip(tray.mediaType, 40),
    };
  }

  return {
    name: clip(tray.name, 80),
    kind: tray.kind,
    mediaSize,
    mediaWidthMm: tray.mediaWidthMm,
    mediaLengthMm: tray.mediaLengthMm,
    maxCapacity: tray.maxCapacity,
    capacityUnit: tray.capacityUnit,
    currentLevel: formatCapacityLevel(tray.currentLevel),
    mediaType: clip(tray.mediaType, 60),
    mediaColor: clip(tray.mediaColor, 40),
  };
}

function shapeOutputTray(tray: PrinterOutputTray, detailed: boolean) {
  return {
    name: clip(tray.name, detailed ? 80 : 60),
    maxCapacity: tray.maxCapacity,
    capacityUnit: tray.capacityUnit,
    remaining: formatCapacityLevel(tray.remainingCapacity),
  };
}

function shapeCover(cover: PrinterCover) {
  return {
    name: clip(cover.name, 60),
    status: cover.status,
  };
}

function shapeWebPaperTray(tray: PrinterWebPaperTray) {
  return {
    name: clip(tray.name, 60),
    size: clip(tray.size, 60),
    mediaType: clip(tray.mediaType, 40),
    remaining: clip(tray.remaining, 40),
  };
}

function shapeWebDetail(detail: PrinterWebDetail) {
  return {
    label: clip(detail.label, 50),
    value: clip(detail.value, 80),
  };
}

function shapeUsageEntry(entry: PrinterUsageEntry) {
  return {
    label: clip(entry.label, 50),
    count: entry.count,
  };
}

function shapeUsageBySize(entry: PrinterUsageBySize) {
  return {
    size: clip(entry.size, 40),
    simplexBw: entry.simplexBw,
    simplexColor: entry.simplexColor,
    duplexBw: entry.duplexBw,
    duplexColor: entry.duplexColor,
  };
}

function shapeUsageSummary(usage: PrinterWebUsage) {
  return {
    firstPrintingDate: clip(usage.firstPrintingDate, 40),
    totalPages: usage.totalPages,
    bwPages: usage.bwPages,
    colorPages: usage.colorPages,
    simplexPages: usage.simplexPages,
    duplexPages: usage.duplexPages,
  };
}

function shapeUsageDetailed(usage: PrinterWebUsage) {
  return {
    ...shapeUsageSummary(usage),
    bySize: usage.bySize.map(shapeUsageBySize),
    byFunction: usage.byFunction.slice(0, 20).map(shapeUsageEntry),
    byLanguage: usage.byLanguage.slice(0, 12).map(shapeUsageEntry),
    details: usage.details.slice(0, 12).map(shapeWebDetail),
  };
}

function printerNotes(outcome: PrinterOutcome): string[] {
  const notes: string[] = [];
  if (outcome.error) {
    notes.push(`Probe failed: ${clip(outcome.error, 110) ?? "unknown error"}`);
    return notes;
  }

  const report = outcome.report;
  if (!report) {
    return notes;
  }

  if (!report.snmp.reachable) {
    notes.push(`SNMP: ${clip(report.snmp.error ?? "no reply", 60) ?? "no reply"}`);
  } else if (report.snmp.tablesError) {
    notes.push(`SNMP tables: ${clip(report.snmp.tablesError, 60) ?? "incomplete"}`);
  }

  if (!report.web.reachable) {
    notes.push(`Web: ${clip(report.web.error ?? "no response", 60) ?? "no response"}`);
  } else {
    if (report.web.requiresPassword) {
      notes.push("Web status page requires a password");
    }
    if (report.web.usageError) {
      notes.push(`Web usage: ${clip(report.web.usageError, 60) ?? "unavailable"}`);
    }
  }

  if (report.supplies.length === 0) {
    if (!report.online) {
      notes.push("No response from SNMP or the web status page");
    } else if (report.web.requiresPassword && !report.snmp.reachable) {
      notes.push(
        "Ink levels unavailable: SNMP did not respond and the web page requires a password",
      );
    } else {
      notes.push("Printer did not report ink levels");
    }
  }

  return notes;
}

function trayLines(report: PrinterStatusReport): string[] {
  if (report.web.paperTrays.length > 0) {
    return report.web.paperTrays.slice(0, 4).map((tray) => {
      const name = clip(tray.name, 30) ?? "Tray";
      const details = [tray.size, tray.mediaType, tray.remaining]
        .map((value) => clip(value, 28))
        .filter(Boolean)
        .join(", ");
      return details ? `${name}: ${details}` : name;
    });
  }

  return report.inputTrays.slice(0, 4).map((tray) => {
    const name = clip(tray.name, 30) ?? "Tray";
    const max =
      tray.maxCapacity !== null
        ? `max ${tray.maxCapacity} ${tray.capacityUnit ?? ""}`.trim()
        : null;
    const level =
      tray.currentLevel !== null ? `level ${formatCapacityLevel(tray.currentLevel)}` : null;
    const size = formatMediaSize(tray.mediaWidthMm, tray.mediaLengthMm);
    const details = [max, level, size].filter(Boolean).join(", ");
    return details ? `${name}: ${details}` : name;
  });
}

function shapeSingleDigest(
  outcome: PrinterOutcome,
  discoveryError: string | null,
): Record<string, unknown> {
  const target = outcome.target;
  const report = outcome.report;
  if (!report) {
    return {
      ip: target.ip,
      label: clip(target.label, 80),
      model: clip(target.model, 60),
      location: clip(target.location, 60),
      online: false,
      error: clip(outcome.error, 120),
      discoveryError: clip(discoveryError, 120),
    };
  }

  const notes = printerNotes(outcome);
  if (discoveryError) {
    notes.push(`Discovery: ${clip(discoveryError, 60) ?? "failed"}`);
  }

  return {
    ip: report.ip,
    label: clip(target.label, 60),
    location: clip(target.location, 60),
    model: clip(report.model ?? target.model, 60),
    name: clip(report.name, 60),
    serial: clip(report.serial, 60),
    firmware: clip(report.firmware, 60),
    hardwareVersion: clip(report.hardwareVersion, 40),
    online: report.online,
    status: clip(report.status, 60),
    deviceStatus: clip(report.deviceStatus, 40),
    display: clip(report.display, 80),
    errorState: report.errorState.slice(0, 6),
    uptimeSeconds: report.uptimeSeconds,
    network: {
      hostname: clip(report.network.hostname, 60),
      interface: clip(report.network.interface, 80),
      macAddress: clip(report.network.macAddress, 40),
      linkUp: report.network.linkUp,
      addresses: report.network.addresses.map(formatNetworkAddress),
    },
    counters: {
      lifeCount: report.counters.lifeCount,
      lifeCountUnit: report.counters.lifeCountUnit,
    },
    supplies: report.supplies.map((supply) => shapeSupply(supply, false, true)),
    inputTrays: report.inputTrays.slice(0, 6).map((tray) => shapeInputTray(tray, false)),
    outputTrays: report.outputTrays.slice(0, 4).map((tray) => shapeOutputTray(tray, false)),
    covers: report.covers
      .filter((cover) => cover.status !== "closed")
      .slice(0, 6)
      .map(shapeCover),
    mediaPaths: report.mediaPaths.slice(0, 4),
    languages: report.languages.slice(0, 8),
    web: {
      reachable: report.web.reachable,
      requiresPassword: report.web.requiresPassword,
      scannerStatus: clip(report.web.scannerStatus, 60),
      paperTrays: report.web.paperTrays.slice(0, 4).map(shapeWebPaperTray),
      details: report.web.details.slice(0, 6).map(shapeWebDetail),
      usage: report.web.usage ? shapeUsageSummary(report.web.usage) : null,
      usageError: clip(report.web.usageError, 80),
    },
    snmp: {
      reachable: report.snmp.reachable,
      error: clip(report.snmp.error, 80),
      tablesError: clip(report.snmp.tablesError, 80),
    },
    note: notes.join("; ") || null,
  };
}

function shapeOutcomeDetailed(
  outcome: PrinterOutcome,
  discoveryError: string | null,
): Record<string, unknown> {
  const target = outcome.target;
  const report = outcome.report;
  if (!report) {
    return {
      ip: target.ip,
      label: clip(target.label, 80),
      model: clip(target.model, 60),
      location: clip(target.location, 60),
      online: false,
      error: clip(outcome.error, 120),
      discoveryError: clip(discoveryError, 120),
    };
  }

  return {
    ip: report.ip,
    label: clip(target.label, 80),
    location: clip(target.location, 60),
    model: clip(report.model ?? target.model, 60),
    name: clip(report.name, 80),
    serial: clip(report.serial, 60),
    firmware: clip(report.firmware, 60),
    hardwareVersion: clip(report.hardwareVersion, 40),
    status: clip(report.status, 80),
    deviceStatus: clip(report.deviceStatus, 40),
    display: clip(report.display, 120),
    online: report.online,
    errorState: report.errorState.slice(0, 10),
    uptimeSeconds: report.uptimeSeconds,
    network: {
      hostname: clip(report.network.hostname, 80),
      description: clip(report.network.description, 120),
      interface: clip(report.network.interface, 120),
      macAddress: clip(report.network.macAddress, 40),
      linkUp: report.network.linkUp,
      addresses: report.network.addresses.map((address) => ({
        ip: address.ip,
        mask: address.mask,
      })),
    },
    counters: {
      lifeCount: report.counters.lifeCount,
      lifeCountUnit: report.counters.lifeCountUnit,
    },
    supplies: report.supplies.map((supply) => shapeSupply(supply, true)),
    inputTrays: report.inputTrays.map((tray) => shapeInputTray(tray, true)),
    outputTrays: report.outputTrays.map((tray) => shapeOutputTray(tray, true)),
    covers: report.covers.map(shapeCover),
    mediaPaths: report.mediaPaths,
    languages: report.languages,
    web: {
      reachable: report.web.reachable,
      requiresPassword: report.web.requiresPassword,
      error: clip(report.web.error, 100),
      scannerStatus: clip(report.web.scannerStatus, 80),
      paperTrays: report.web.paperTrays.map(shapeWebPaperTray),
      details: report.web.details.map(shapeWebDetail),
      usage: report.web.usage ? shapeUsageDetailed(report.web.usage) : null,
      usageError: clip(report.web.usageError, 100),
    },
    snmp: {
      reachable: report.snmp.reachable,
      error: clip(report.snmp.error, 100),
      tablesError: clip(report.snmp.tablesError, 100),
    },
    installed: target.installed.slice(0, 4),
    discoveryError: clip(discoveryError, 120),
    note: printerNotes(outcome).join("; ") || null,
  };
}

function shapeOutcomeList(outcome: PrinterOutcome): Record<string, unknown> {
  const target = outcome.target;
  const report = outcome.report;
  if (!report) {
    return {
      ip: target.ip,
      label: clip(target.label, 60),
      model: clip(target.model, 50),
      online: false,
      error: clip(outcome.error, 100),
    };
  }

  return {
    ip: report.ip,
    label: clip(target.label, 50),
    model: clip(report.model ?? target.model, 50),
    online: report.online,
    status: clip(report.status, 40),
    errorState: report.errorState.slice(0, 4),
    firmware: clip(report.firmware, 40),
    lifeCount: report.counters.lifeCount,
    lifeCountUnit: report.counters.lifeCountUnit,
    addresses: report.network.addresses.slice(0, 3).map(formatNetworkAddress),
    supplies: report.supplies.map((supply) => shapeSupply(supply, false, false)),
    trays: trayLines(report).slice(0, 3),
    note: clip(printerNotes(outcome).join("; "), 80),
  };
}

function printerSummary(outcomes: PrinterOutcome[], totalKnown: number): string {
  if (outcomes.length === 1) {
    const outcome = outcomes[0];
    const name =
      outcome.report?.model ?? outcome.target.model ?? outcome.target.label ?? outcome.target.ip;
    const supplies = outcome.report?.supplies ?? [];
    const measured = supplies.filter((supply) => supply.percent !== null);
    if (measured.length > 0) {
      const lowest = measured.reduce((low, supply) =>
        (supply.percent ?? 0) < (low.percent ?? 0) ? supply : low,
      );
      return `${clip(name, 40) ?? outcome.target.ip} · ${measured.length} supplies · lowest ${supplyDisplayName(lowest)} ${lowest.percent}%`;
    }
    if (supplies.length > 0) {
      return `${clip(name, 40) ?? outcome.target.ip} · ${supplies.length} supplies · level not reported`;
    }
    return `${clip(name, 40) ?? outcome.target.ip} · ink unavailable`;
  }

  const withInk = outcomes.filter((item) => (item.report?.supplies.length ?? 0) > 0).length;
  const unreachable = outcomes.filter((item) => !(item.report?.online ?? false)).length;
  const parts = [`${outcomes.length} printers`, `${withInk} with ink data`];
  if (unreachable > 0) {
    parts.push(`${unreachable} no response`);
  }
  if (totalKnown > outcomes.length) {
    parts.push(`${totalKnown - outcomes.length} not probed`);
  }
  return parts.join(" · ");
}

const machineSpecs: AgentTool = {
  name: "get_machine_specs",
  label: "Reading computer specifications",
  description:
    "Reads the OS build, PC model, CPU, memory, GPUs, and disks of this machine.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  async run(_args, ctx) {
    const [logs, resources] = await Promise.all([
      ctx.logs(STATIC_LOGS_TTL_MS),
      ctx.resourceHistory(),
    ]);
    const last = resources.value.at(-1) ?? null;
    const machine = logs.value.machine;
    const os = logs.value.os;
    const memoryTotal = last?.memoryTotal ?? machine?.totalPhysicalMemory ?? null;
    const memoryGb = memoryTotal ? round(memoryTotal / 1024 ** 3, 0) : null;

    const disks = last
      ? last.disks.map((disk) => ({
          name: disk.name,
          kind: disk.kind,
          totalGb: gb(disk.total),
          freeGb: gb(disk.available),
          removable: disk.removable,
        }))
      : logs.value.storage.map((disk) => ({
          name: disk.friendlyName,
          kind: lookup(MEDIA_TYPE, disk.mediaType, "Media"),
          totalGb: disk.sizeBytes ? gb(disk.sizeBytes) : null,
          health: lookup(HEALTH_STATUS, disk.healthStatus, "Health"),
        }));

    const digest = {
      capturedAt: formatWhen(logs.value.capturedAt),
      sampledAt: formatWhen(last?.sampledAt ?? null),
      error: clip(redactText(logs.value.logError, ctx.redact), 160),
      os: {
        caption: os?.caption ?? null,
        version: os?.version ?? null,
        build: os?.build ?? null,
        architecture: os?.architecture ?? null,
      },
      machine: {
        manufacturer: machine?.manufacturer ?? null,
        model: machine?.model ?? null,
      },
      cpu: {
        brand: last?.cpuBrand ?? null,
        logicalProcessors: machine?.numberOfLogicalProcessors ?? last?.cores.length ?? null,
        sockets: machine?.numberOfProcessors ?? null,
        mhz: last?.cpuFrequency ? last.cpuFrequency : null,
      },
      memoryGb,
      gpus: (last?.gpus ?? []).map((gpu) => ({
        name: gpu.name,
        memoryGb: gpu.memoryTotal ? gb(gpu.memoryTotal) : null,
      })),
      diskCount: disks.length,
      disksDropped: Math.max(0, disks.length - 8),
      disks: disks.slice(0, 8),
    };

    const model = clip(
      [machine?.manufacturer, machine?.model].filter(Boolean).join(" "),
      60,
    );
    const summary = [
      model || "This PC",
      clip(digest.cpu.brand, 60),
      memoryGb ? `${memoryGb} GB` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const safeOs = logs.value.os ? { ...logs.value.os, serialNumber: null } : null;
    const safeMachine = logs.value.machine
      ? { ...logs.value.machine, serialNumber: null }
      : null;

    return result(
      summary,
      digest,
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        sampledAt: formatWhen(last?.sampledAt ?? null),
        error: clip(redactText(logs.value.logError, ctx.redact), 160),
        os: safeOs,
        machine: safeMachine,
        cpu: digest.cpu,
        gpus: digest.gpus,
        disks,
        storage: logs.value.storage,
      },
      logs.cached && resources.cached,
    );
  },
};

const batteryHealth: AgentTool = {
  name: "get_battery_health",
  label: "Reading battery health and cycle count",
  description:
    "Reads the Windows battery report for design and full-charge capacity, health, cycle count, and runtime estimates, with Win32_Battery as a fallback.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  async run(_args, ctx) {
    const [logs, resources] = await Promise.all([
      ctx.logs(STATIC_LOGS_TTL_MS),
      ctx.resourceHistory(),
    ]);
    const battery = logs.value.battery;
    const live = resources.value.at(-1) ?? null;

    if (!battery && !live?.hasBattery) {
      return result(
        "No battery detected",
        {
          present: false,
          capturedAt: formatWhen(logs.value.capturedAt),
          sampledAt: formatWhen(live?.sampledAt ?? null),
          error: clip(redactText(logs.value.logError, ctx.redact), 160),
          note: logs.value.logError
            ? "Windows did not report battery data."
            : "Win32_Battery returned no battery. This is likely a desktop.",
        },
        { battery: null, live: live ? { hasBattery: live.hasBattery } : null },
        logs.cached && resources.cached,
      );
    }

    let report: Cached<BatteryReport> | null = null;
    let reportError: string | null = null;
    try {
      report = await ctx.batteryReport();
    } catch (error) {
      reportError = errorMessage(error);
    }

    const primary = report?.value.batteries[0] ?? null;
    const design = primary?.designCapacity ?? battery?.designCapacity ?? null;
    const full = primary?.fullChargeCapacity ?? battery?.fullChargeCapacity ?? null;
    const healthPercent =
      primary?.healthPercent ??
      (design !== null && full !== null && design > 0
        ? Math.round((full / design) * 100)
        : null);
    const cycleCount = primary?.cycleCount ?? null;
    const chargePercent = live?.batteryPercent ?? battery?.chargePercent ?? null;
    const charging = live?.batteryCharging ?? null;
    const estimated = battery?.estimatedRunTime ?? null;
    const estimatedMinutes =
      estimated !== null && estimated > 0 && estimated < 100_000 ? estimated : null;
    const chemistry =
      lookup(CHEMISTRY, battery?.chemistry ?? null, "Chemistry") ?? primary?.chemistry ?? null;

    const digest = {
      present: true,
      capturedAt: formatWhen(logs.value.capturedAt),
      reportScanTime: report?.value.scanTime ?? null,
      sampledAt: formatWhen(live?.sampledAt ?? null),
      error: clip(redactText(logs.value.logError, ctx.redact), 160),
      reportError: reportError ? clip(reportError, 160) : null,
      name: battery?.name ?? primary?.id ?? null,
      manufacturer: primary?.manufacturer ?? null,
      chemistry,
      designMwh: design,
      fullChargeMwh: full,
      healthPercent,
      cycleCount,
      chargePercent,
      charging,
      status: lookup(BATTERY_STATUS, battery?.status ?? null, "Status"),
      estimatedMinutes,
      designRuntimeMinutes: report?.value.designRuntimeMinutes ?? null,
      fullRuntimeMinutes: report?.value.fullRuntimeMinutes ?? null,
      usageWindowDays: report?.value.usageWindowDays ?? null,
      usageEntryCount: report?.value.usageEntryCount ?? null,
      onBatteryMinutes: report?.value.onBatteryMinutes ?? null,
    };

    const healthLabel =
      healthPercent !== null ? `${healthPercent}% health` : "capacity not reported";
    const cycleLabel = cycleCount !== null ? ` · ${cycleCount} cycles` : "";
    const reportNote = reportError ? " · report unavailable" : "";
    const summary = `Battery ${healthLabel}${cycleLabel} · ${chargePercent ?? "?"}% charge${reportNote}`;

    return result(
      summary,
      digest,
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        error: clip(redactText(logs.value.logError, ctx.redact), 160),
        battery,
        report: report?.value ?? null,
        reportError,
        live: live
          ? {
              sampledAt: formatWhen(live.sampledAt),
              hasBattery: live.hasBattery,
              batteryPercent: live.batteryPercent,
              batteryCharging: live.batteryCharging,
              uptimeSeconds: live.uptime,
            }
          : null,
      },
      logs.cached && resources.cached && (report?.cached ?? false),
    );
  },
};

const storageHealth: AgentTool = {
  name: "get_storage_health",
  label: "Reading disk health and SMART data",
  description:
    "Reads physical disk health, wear, temperature, power-on hours, and SMART failure flags.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  async run(_args, ctx) {
    const logs = await ctx.logs(STATIC_LOGS_TTL_MS);
    const disks = logs.value.storage.map((disk) => ({
      name: disk.friendlyName,
      media: lookup(MEDIA_TYPE, disk.mediaType, "Media"),
      bus: lookup(BUS_TYPE, disk.busType, "Bus"),
      health: lookup(HEALTH_STATUS, disk.healthStatus, "Health"),
      operationalStatus: disk.operationalStatus,
      sizeGb: disk.sizeBytes ? gb(disk.sizeBytes) : null,
      temperatureC: disk.temperature,
      powerOnHours: disk.powerOnHours,
      wearPercent: disk.wear,
      smartPredictFailure: disk.smartPredictFailure,
      readErrorsUncorrected: disk.readErrorsUncorrected,
      writeErrorsUncorrected: disk.writeErrorsUncorrected,
    }));

    const warnings = disks.filter(
      (disk) =>
        disk.health === "Warning" ||
        disk.health === "Unhealthy" ||
        disk.smartPredictFailure === true ||
        (disk.wearPercent !== null && disk.wearPercent >= 80),
    ).length;
    const smartFailures = logs.value.smartFailures.length;

    return result(
      `${disks.length} disks · ${warnings + smartFailures} need attention`,
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        error: clip(redactText(logs.value.logError, ctx.redact), 160),
        count: disks.length,
        dropped: Math.max(0, disks.length - 8),
        warnings: warnings + smartFailures,
        disks: disks.slice(0, 8),
        note:
          disks.length === 0 ? "Windows did not return physical disk data." : null,
      },
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        error: clip(redactText(logs.value.logError, ctx.redact), 160),
        disks,
        smartFailures: logs.value.smartFailures.map((item) => ({ reason: item.reason })),
        deviceProblems: logs.value.deviceProblems.slice(0, 20).map((item) => ({
          name: item.name,
          manufacturer: item.manufacturer,
          errorCode: item.errorCode,
        })),
      },
      logs.cached,
    );
  },
};

const printerStatus: AgentTool = {
  name: "get_printer_status",
  label: "Reading printer status, supplies, and network details",
  description:
    "Reads a network printer's model, serial, firmware, status, errors, uptime, network addresses, ink or toner, paper trays, covers, page and usage counts, languages, and Epson web page details over SNMP and HTTP. Without an IP, probes saved and installed printers.",
  parameters: {
    type: "object",
    properties: {
      ip: {
        type: "string",
        description: "Printer IPv4 address. Omit to probe saved and installed printers.",
      },
      community: {
        type: "string",
        description: "SNMP community string. Defaults to public.",
      },
    },
    additionalProperties: false,
  },
  async run(args) {
    const record = asRecord(args);
    const rawIp = readString(record.ip);
    const community = readString(record.community) ?? DEFAULT_SNMP_COMMUNITY;

    if (community.length > 64) {
      throw new TypeError("The SNMP community string is too long.");
    }
    if (/[^\x20-\x7e]/.test(community)) {
      throw new TypeError("The SNMP community string must be printable ASCII.");
    }

    const known = await loadKnownPrinters();
    let targets: KnownPrinter[];
    let requestedIp: string | null = null;

    if (rawIp) {
      const ip = parsePrinterIp(rawIp);
      if (!ip) {
        throw new TypeError(`${rawIp} is not a valid IPv4 address.`);
      }
      requestedIp = ip;
      const match = known.printers.find((item) => item.ip === ip);
      targets = [
        match ?? { ip, label: null, model: null, location: null, installed: [] },
      ];
    } else if (known.printers.length === 0) {
      if (known.discoveryError) {
        throw new Error(`Could not read saved printers: ${known.discoveryError}`);
      }
      const probedAt = formatWhen(Date.now());
      const note =
        "No printer devices are saved in Connection and no installed print queue has an IP address.";
      return result(
        "No saved printers",
        { probedAt, total: 0, probed: 0, returned: 0, dropped: 0, notProbed: 0, printers: [], note },
        { probedAt, total: 0, discoveryError: null, note },
      );
    } else {
      targets = known.printers;
    }

    const totalKnown = targets.length;
    const selected = targets.slice(0, MAX_PRINTERS_PER_CALL);
    const outcomes = await Promise.all(
      selected.map(async (target): Promise<PrinterOutcome> => {
        try {
          const report = await invoke<PrinterStatusReport>("printer_status", {
            ip: target.ip,
            community,
          });
          return { target, report, error: null };
        } catch (error) {
          return { target, report: null, error: errorMessage(error) };
        }
      }),
    );
    const probedAt = formatWhen(Date.now());
    const summary = printerSummary(outcomes, totalKnown);

    if (requestedIp) {
      const digest = shapeSingleDigest(outcomes[0], known.discoveryError);
      const evidence = shapeOutcomeDetailed(outcomes[0], known.discoveryError);
      return result(summary, digest, evidence);
    }

    const allShaped = outcomes.map(shapeOutcomeList);
    const top = allShaped.slice(0, 4);
    const notProbed = Math.max(0, totalKnown - outcomes.length);

    return result(
      summary,
      {
        probedAt,
        totalKnown,
        probed: outcomes.length,
        returned: top.length,
        dropped: Math.max(0, outcomes.length - top.length),
        notProbed,
        discoveryError: clip(known.discoveryError, 120),
        printers: top,
      },
      {
        probedAt,
        totalKnown,
        probed: outcomes.length,
        notProbed,
        discoveryError: known.discoveryError,
        printers: allShaped,
      },
    );
  },
};

const listServices: AgentTool = {
  name: "list_services",
  label: "Listing Windows services",
  description:
    "Lists Windows services with state, start mode, account, and binary path. Defaults to automatic services.",
  parameters: {
    type: "object",
    properties: {
      startMode: {
        type: "string",
        enum: ["auto", "manual", "disabled", "all"],
        description: "Start mode filter. Defaults to auto.",
      },
      state: {
        type: "string",
        enum: ["running", "stopped", "all"],
        description: "State filter. Defaults to all.",
      },
      search: {
        type: "string",
        description: "Case-insensitive match on name, display name, or path.",
      },
      limit: {
        type: "number",
        description: "Rows to return, 1 to 4. Defaults to 4.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const startModeRaw = (readString(record.startMode) ?? "auto").toLowerCase();
    const startMode =
      startModeRaw === "automatic"
        ? "auto"
        : START_MODES.has(startModeRaw)
          ? startModeRaw
          : "auto";
    const stateFilter = (readString(record.state) ?? "all").toLowerCase();
    const search = readString(record.search)?.toLowerCase() ?? null;
    const limit = clamp(readNumber(record.limit) ?? 4, 1, 4);

    const snapshot = await ctx.services();
    const services = snapshot.value.services;
    const counts = {
      total: services.length,
      running: services.filter((service) => service.state === "Running").length,
      stopped: services.filter((service) => service.state === "Stopped").length,
      auto: services.filter((service) => serviceStartMode(service) === "auto").length,
      manual: services.filter((service) => serviceStartMode(service) === "manual").length,
      disabled: services.filter((service) => serviceStartMode(service) === "disabled").length,
    };

    const matched = services.filter((service) => {
      if (startMode !== "all" && serviceStartMode(service) !== startMode) {
        return false;
      }
      if (stateFilter !== "all" && service.state.toLowerCase() !== stateFilter) {
        return false;
      }
      if (search) {
        const haystack = `${service.name} ${service.displayName} ${service.pathName}`.toLowerCase();
        if (!haystack.includes(search)) {
          return false;
        }
      }
      return true;
    });

    const sorted = [...matched].sort(
      (left, right) =>
        Number(right.state === "Running") - Number(left.state === "Running") ||
        left.displayName.localeCompare(right.displayName),
    );
    const rows = sorted.slice(0, limit).map((service) => ({
      name: clip(service.name, 60),
      state: service.state,
      start: service.startMode,
      account: clip(redactAccount(service.startName, ctx.redact), 60),
      binary: clip(redactPath(binaryPath(service.pathName), ctx.redact), 120),
      delayed: service.delayedAutoStart || null,
    }));

    const scope =
      startMode === "all"
        ? "services"
        : `${startMode === "auto" ? "automatic" : startMode} services`;

    return result(
      `${matched.length} ${scope} · ${counts.running} running · ${counts.stopped} stopped`,
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        total: services.length,
        matched: matched.length,
        returned: rows.length,
        dropped: Math.max(0, matched.length - rows.length),
        counts,
        services: rows,
      },
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        services: sorted.slice(0, 80).map((service) => ({
          name: service.name,
          display: service.displayName,
          state: service.state,
          start: service.startMode,
          account: redactAccount(service.startName, ctx.redact),
          pid: service.processId,
          path: redactText(service.pathName, ctx.redact),
          binary: redactPath(binaryPath(service.pathName), ctx.redact),
          delayedAuto: service.delayedAutoStart || null,
          serviceType: service.serviceType,
          exitCode: service.exitCode,
          dependencies: service.dependencies,
        })),
      },
      snapshot.cached,
    );
  },
};

const listProcesses: AgentTool = {
  name: "list_processes",
  label: "Listing running processes",
  description:
    "Lists running processes with CPU, memory, GPU, and executable path. Defaults to the top 6 by memory.",
  parameters: {
    type: "object",
    properties: {
      metric: {
        type: "string",
        enum: ["memory", "cpu", "gpu"],
        description: "Sort metric. Defaults to memory.",
      },
      search: {
        type: "string",
        description: "Case-insensitive match on process name or path.",
      },
      limit: {
        type: "number",
        description: "Rows to return, 1 to 6. Defaults to 6.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const metricRaw = (readString(record.metric) ?? "memory").toLowerCase();
    const metric = PROCESS_METRICS.has(metricRaw) ? metricRaw : "memory";
    const search = readString(record.search)?.toLowerCase() ?? null;
    const limit = clamp(readNumber(record.limit) ?? 6, 1, 6);

    const snapshot = await ctx.processes();
    const all = snapshot.value.processes;
    const matched = search
      ? all.filter((process) =>
          `${process.name} ${process.exe ?? ""}`.toLowerCase().includes(search),
        )
      : all;

    const valueOf = (process: (typeof all)[number]) =>
      metric === "cpu" ? process.cpu : metric === "gpu" ? (process.gpu ?? 0) : process.memory;
    const sorted = [...matched].sort((left, right) => valueOf(right) - valueOf(left));
    const rows = sorted.slice(0, limit).map((process) => ({
      pid: process.pid,
      name: clip(process.name, 60),
      memoryMb: mb(process.memory),
      cpu: round(process.cpu),
      gpu: metric === "gpu" && process.gpu !== null ? round(process.gpu) : null,
      path: clip(redactPath(process.exe, ctx.redact), 120),
    }));

    return result(
      `Top ${rows.length} by ${metric} · ${all.length} processes`,
      {
        total: all.length,
        matched: matched.length,
        returned: rows.length,
        dropped: Math.max(0, matched.length - rows.length),
        sampledAt: formatWhen(snapshot.value.sampledAt),
        metric,
        processes: rows,
      },
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        processes: sorted.slice(0, 80).map((process) => ({
          pid: process.pid,
          name: process.name,
          exe: redactPath(process.exe, ctx.redact),
          cpu: round(process.cpu),
          memoryMb: mb(process.memory),
          gpu: process.gpu === null ? null : round(process.gpu),
        })),
      },
      snapshot.cached,
    );
  },
};

const checkSignatures: AgentTool = {
  name: "check_binary_signatures",
  label: "Verifying binary signatures",
  description:
    "Verifies Authenticode signatures for up to 80 executable paths and returns the exceptions.",
  parameters: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Absolute executable or driver paths. Maximum 80 per call.",
      },
    },
    required: ["paths"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const raw = Array.isArray(record.paths)
      ? record.paths.filter((item): item is string => typeof item === "string")
      : [];
    const paths = prioritize(
      raw
        .map(binaryPath)
        .filter(
          (item): item is string =>
            item !== null && item.length <= 1024 && isLocalAbsolutePath(item),
        ),
    ).slice(0, MAX_SIGNATURE_PATHS);

    if (paths.length === 0) {
      throw new TypeError("Provide at least one executable path to verify.");
    }

    const results = await invoke<SignatureResult[]>("check_signatures", { paths });
    const counts = signatureCounts(results);
    const exceptions = results.filter((item) => item.status !== "Valid" || !item.signer);

    return result(
      `${counts.valid} of ${counts.checked} valid · ${exceptions.length} exceptions`,
      {
        checkedAt: new Date().toISOString(),
        checked: counts.checked,
        valid: counts.valid,
        exceptions: signatureExceptions(results, ctx.redact),
        exceptionsTotal: exceptions.length,
        exceptionsDropped: Math.max(0, exceptions.length - 5),
        counts: {
          notSigned: counts.notSigned,
          notTrusted: counts.notTrusted,
          hashMismatch: counts.hashMismatch,
          unreadable: counts.unreadable,
          other: counts.other,
        },
        note: "A signature status is not a malware verdict.",
      },
      {
        checkedAt: new Date().toISOString(),
        results: results.map((item) => ({
          path: redactPath(item.path, ctx.redact),
          status: item.status,
          signer: item.signer,
        })),
      },
    );
  },
};

const auditServiceBinaries: AgentTool = {
  name: "audit_service_binaries",
  label: "Verifying service binaries",
  description:
    "Checks Authenticode signatures for automatic and running service executables. Returns only exceptions and counts.",
  parameters: {
    type: "object",
    properties: {
      startMode: {
        type: "string",
        enum: ["auto", "all"],
        description: "Which services to check. Defaults to auto.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const startMode = (readString(record.startMode) ?? "auto").toLowerCase();
    const snapshot = await ctx.services();
    const services = snapshot.value.services.filter(
      (service) =>
        startMode === "all" ||
        serviceStartMode(service) === "auto" ||
        service.state === "Running",
    );

    const withPath = services.filter((service) => binaryPath(service.pathName) !== null).length;
    const namesByPath = new Map<string, string[]>();
    for (const service of services) {
      const binary = binaryPath(service.pathName);
      if (!binary) {
        continue;
      }
      const key = binary.toLowerCase();
      const names = namesByPath.get(key) ?? [];
      if (names.length < 3) {
        names.push(service.name);
      }
      namesByPath.set(key, names);
    }

    const candidates = prioritize(
      services
        .map((service) => binaryPath(service.pathName))
        .filter((item): item is string => item !== null && item.length <= 1024),
    );
    const paths = candidates.slice(0, MAX_SIGNATURE_PATHS);

    if (paths.length === 0) {
      return result(
        `${services.length} services · no binary paths reported`,
        {
          sampledAt: formatWhen(snapshot.value.sampledAt),
          services: services.length,
          withPath: 0,
          missingPath: services.length,
          checked: 0,
          notChecked: 0,
          exceptions: [],
          note: "Windows did not report a binary path for these services.",
        },
        { services: services.slice(0, 40).map((service) => service.name) },
      );
    }

    const results = await invoke<SignatureResult[]>("check_signatures", { paths });
    const counts = signatureCounts(results);
    const exceptions = results.filter((item) => item.status !== "Valid" || !item.signer);

    return result(
      `${services.length} services · ${counts.checked} binaries checked · ${exceptions.length} exceptions`,
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        checkedAt: new Date().toISOString(),
        services: services.length,
        withPath,
        missingPath: services.length - withPath,
        checked: counts.checked,
        valid: counts.valid,
        notChecked: Math.max(0, candidates.length - paths.length),
        exceptions: signatureExceptions(results, ctx.redact, namesByPath),
        exceptionsTotal: exceptions.length,
        exceptionsDropped: Math.max(0, exceptions.length - 5),
        counts: {
          notSigned: counts.notSigned,
          notTrusted: counts.notTrusted,
          hashMismatch: counts.hashMismatch,
          unreadable: counts.unreadable,
          other: counts.other,
        },
        note: "A signature status is not a malware verdict.",
      },
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        services: services.slice(0, 80).map((service) => ({
          name: service.name,
          display: service.displayName,
          state: service.state,
          start: service.startMode,
          account: redactAccount(service.startName, ctx.redact),
          binary: redactPath(binaryPath(service.pathName), ctx.redact),
        })),
        results: results.map((item) => ({
          path: redactPath(item.path, ctx.redact),
          status: item.status,
          signer: item.signer,
        })),
      },
    );
  },
};

const auditProcessBinaries: AgentTool = {
  name: "audit_process_binaries",
  label: "Verifying process binaries",
  description:
    "Checks Authenticode signatures for running process executables, starting with user-writable paths. Returns only exceptions and counts.",
  parameters: {
    type: "object",
    properties: {
      limit: {
        type: "number",
        description: "Maximum binaries to check, 1 to 80. Defaults to 60.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const limit = clamp(readNumber(record.limit) ?? 60, 1, MAX_SIGNATURE_PATHS);
    const snapshot = await ctx.processes();
    const processes = snapshot.value.processes;
    const withPath = processes.filter((process) => process.exe !== null).length;
    const namesByPath = new Map<string, string[]>();
    for (const process of processes) {
      if (!process.exe) {
        continue;
      }
      const key = process.exe.toLowerCase();
      const names = namesByPath.get(key) ?? [];
      if (names.length < 3) {
        names.push(process.name);
      }
      namesByPath.set(key, names);
    }

    const candidates = prioritize(
      [...processes]
        .sort((left, right) => right.memory - left.memory)
        .map((process) => process.exe)
        .filter((item): item is string => item !== null && item.length <= 1024),
    );
    const paths = candidates.slice(0, limit);

    if (paths.length === 0) {
      return result(
        `${processes.length} processes · no executable paths reported`,
        {
          sampledAt: formatWhen(snapshot.value.sampledAt),
          processes: processes.length,
          withPath: 0,
          missingPath: processes.length,
          checked: 0,
          notChecked: 0,
          exceptions: [],
          note: "Windows did not report an executable path for these processes.",
        },
        { processes: processes.slice(0, 40).map((process) => process.name) },
      );
    }

    const results = await invoke<SignatureResult[]>("check_signatures", { paths });
    const counts = signatureCounts(results);
    const exceptions = results.filter((item) => item.status !== "Valid" || !item.signer);

    return result(
      `${processes.length} processes · ${counts.checked} binaries checked · ${exceptions.length} exceptions`,
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        checkedAt: new Date().toISOString(),
        processes: processes.length,
        withPath,
        missingPath: processes.length - withPath,
        checked: counts.checked,
        valid: counts.valid,
        notChecked: Math.max(0, candidates.length - paths.length),
        exceptions: signatureExceptions(results, ctx.redact, namesByPath),
        exceptionsTotal: exceptions.length,
        exceptionsDropped: Math.max(0, exceptions.length - 5),
        counts: {
          notSigned: counts.notSigned,
          notTrusted: counts.notTrusted,
          hashMismatch: counts.hashMismatch,
          unreadable: counts.unreadable,
          other: counts.other,
        },
        note: "A signature status is not a malware verdict.",
      },
      {
        sampledAt: formatWhen(snapshot.value.sampledAt),
        processes: processes.slice(0, 80).map((process) => ({
          pid: process.pid,
          name: process.name,
          path: redactPath(process.exe, ctx.redact),
          memoryMb: mb(process.memory),
          cpu: round(process.cpu),
        })),
        results: results.map((item) => ({
          path: redactPath(item.path, ctx.redact),
          status: item.status,
          signer: item.signer,
        })),
      },
    );
  },
};

const powerHistory: AgentTool = {
  name: "get_power_history",
  label: "Reading shutdown and restart records",
  description:
    "Reads uptime, sleep time, Fast Startup, shutdowns, restarts, unexpected stops, and stop errors.",
  parameters: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["all", "shutdown", "restart", "unexpected", "bugcheck"],
        description: "Record kind filter. Defaults to all.",
      },
      sinceHours: {
        type: "number",
        description: "Only records newer than this many hours, 0 to 720. Omit for all.",
      },
      limit: {
        type: "number",
        description: "Records to return, 1 to 4. Defaults to 4.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const kindRaw = (readString(record.kind) ?? "all").toLowerCase();
    const normalizedKind = kindRaw === "unexpected-stop" ? "unexpected" : kindRaw;
    const kind = POWER_KINDS.has(normalizedKind) ? normalizedKind : "all";
    const sinceHours = clamp(readNumber(record.sinceHours) ?? 0, 0, 720);
    const limit = clamp(readNumber(record.limit) ?? 4, 1, 4);
    const snapshot = await ctx.power();

    const all = [
      ...snapshot.value.shutdowns,
      ...snapshot.value.restarts,
      ...snapshot.value.powerOffs,
      ...snapshot.value.unclassifiedStops,
    ];
    const byId = new Map<string, PowerRecord>();
    for (const item of all) {
      byId.set(item.id, item);
    }

    const cutoff = sinceHours > 0 ? Date.now() - sinceHours * 3_600_000 : null;
    const matchesKind = (item: PowerRecord) => {
      if (kind === "all") {
        return true;
      }
      if (kind === "unexpected") {
        return item.kind === "unexpected-stop";
      }
      if (kind === "shutdown") {
        return item.kind === "shutdown" || item.kind === "clean-stop";
      }
      return item.kind === kind;
    };

    const matched = [...byId.values()].filter((item) => {
      if (!matchesKind(item)) {
        return false;
      }
      if (cutoff !== null && (item.time === null || item.time < cutoff)) {
        return false;
      }
      return true;
    });

    matched.sort((left, right) => (right.time ?? 0) - (left.time ?? 0));

    // "all" reports the last records of each kind. A flat slice would let four
    // recent shutdowns hide an older unexpected stop or bugcheck.
    const selected =
      kind === "all"
        ? [...new Set(matched.map((item) => item.kind))]
            .flatMap((itemKind) =>
              matched.filter((item) => item.kind === itemKind).slice(0, limit),
            )
            .sort((left, right) => (right.time ?? 0) - (left.time ?? 0))
        : matched.slice(0, limit);

    const rows = selected.map((item) => ({
      kind: item.kind,
      time: formatWhen(item.time),
      timeNote: clip(item.timeNote, 80),
      headline: clip(item.headline, 80),
      severity: item.severity,
      facts: item.facts.slice(0, 1).map((fact) => ({
        label: fact.label,
        value: clip(redactText(fact.value, ctx.redact), 120),
      })),
      eventIds: item.events.map((event) => event.eventId).slice(0, 2),
    }));

    const unexpectedStops = [...byId.values()].filter(
      (item) => item.kind === "unexpected-stop",
    ).length;
    const bugchecks = [...byId.values()].filter((item) => item.kind === "bugcheck").length;
    const uptime = snapshot.value.uptimeSeconds;

    return result(
      [
        uptime !== null ? `Uptime ${formatUptime(uptime)}` : null,
        `${snapshot.value.shutdowns.length} shutdowns`,
        `${unexpectedStops} unexpected stops`,
        `${bugchecks} stop errors`,
      ]
        .filter(Boolean)
        .join(" · "),
      {
        capturedAt: formatWhen(snapshot.value.capturedAt),
        windowHours: sinceHours > 0 ? sinceHours : null,
        uptimeSeconds: snapshot.value.uptimeSeconds,
        activeSeconds: snapshot.value.activeSeconds,
        sleepSeconds: snapshot.value.sleepSeconds,
        bootTime: formatWhen(snapshot.value.bootTime),
        fastStartup: snapshot.value.fastStartup,
        log: snapshot.value.log
          ? {
              records: snapshot.value.log.recordCount,
              oldest: formatWhen(snapshot.value.log.oldestTime),
              full: snapshot.value.log.full,
            }
          : null,
        logError: clip(redactText(snapshot.value.logError, ctx.redact), 160),
        truncated: snapshot.value.truncated,
        counts: {
          shutdowns: snapshot.value.shutdowns.length,
          restarts: snapshot.value.restarts.length,
          powerOffs: snapshot.value.powerOffs.length,
          unexpectedStops,
          bugchecks,
        },
        returned: rows.length,
        dropped: Math.max(0, matched.length - rows.length),
        records: rows,
      },
      {
        capturedAt: formatWhen(snapshot.value.capturedAt),
        counts: {
          shutdowns: snapshot.value.shutdowns.length,
          restarts: snapshot.value.restarts.length,
          powerOffs: snapshot.value.powerOffs.length,
          unclassifiedStops: snapshot.value.unclassifiedStops.length,
        },
        records: matched.slice(0, 40).map((item) => ({
          id: item.id,
          kind: item.kind,
          time: formatWhen(item.time),
          timeNote: item.timeNote,
          headline: item.headline,
          detail: redactText(item.detail, ctx.redact),
          severity: item.severity,
          facts: item.facts.map((fact) => ({
            label: fact.label,
            value: redactText(fact.value, ctx.redact),
          })),
          events: item.events,
        })),
      },
      snapshot.cached,
    );
  },
};

type EventGroup = {
  id: string;
  channel: string;
  provider: string;
  eventId: number;
  level: string;
  count: number;
  first: number;
  last: number;
  headline: string;
  samples: LogsEvent[];
};

function groupEvents(events: LogsEvent[]): EventGroup[] {
  const groups = new Map<string, EventGroup>();

  for (const event of events) {
    const id = `${event.channel}|${event.provider}|${event.eventId}`;
    const time = event.time ?? 0;
    const existing = groups.get(id);

    if (!existing) {
      groups.set(id, {
        id,
        channel: event.channel,
        provider: event.provider,
        eventId: event.eventId,
        level: event.level,
        count: 1,
        first: time,
        last: time,
        headline: event.headline,
        samples: [event],
      });
      continue;
    }

    existing.count += 1;
    existing.first = Math.min(existing.first, time);
    existing.last = Math.max(existing.last, time);
    if (eventLevelRank(event.level) > eventLevelRank(existing.level)) {
      existing.level = event.level;
    }
    if (existing.samples.length < 3) {
      existing.samples.push(event);
    }
  }

  return [...groups.values()].sort(
    (left, right) =>
      eventLevelRank(right.level) - eventLevelRank(left.level) || right.last - left.last,
  );
}

const systemEvents: AgentTool = {
  name: "get_system_events",
  label: "Reading System and Application events",
  description:
    "Groups the curated System and Application diagnostic events by provider and event id. Defaults to the last 24 hours at warning level or higher.",
  parameters: {
    type: "object",
    properties: {
      sinceHours: {
        type: "number",
        description: "Window in hours, 1 to 168. Defaults to 24.",
      },
      minLevel: {
        type: "string",
        enum: ["information", "warning", "error", "critical"],
        description:
          "Minimum severity. Defaults to warning. Information includes boot and service-install events.",
      },
      channel: {
        type: "string",
        enum: ["System", "Application"],
        description: "Event log channel filter.",
      },
      provider: {
        type: "string",
        description: "Provider name filter, case-insensitive.",
      },
      eventId: {
        type: "number",
        description: "Only this Windows event id.",
      },
      groupId: {
        type: "string",
        description: "Drill into one group id from a previous digest.",
      },
      limit: {
        type: "number",
        description: "Groups to return, 1 to 6. Defaults to 6.",
      },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const sinceHours = clamp(readNumber(record.sinceHours) ?? 24, 1, 168);
    const minLevel = (readString(record.minLevel) ?? "warning").toLowerCase();
    const minRank =
      minLevel === "critical" ? 4 : minLevel === "error" ? 3 : minLevel === "warning" ? 2 : 1;
    const channel = readString(record.channel);
    const provider = readString(record.provider)?.toLowerCase() ?? null;
    const eventId = readNumber(record.eventId);
    const groupId = readString(record.groupId);
    const limit = clamp(readNumber(record.limit) ?? 6, 1, 6);

    const logs = await ctx.logs();
    const cutoff = Date.now() - sinceHours * 3_600_000;
    const events = logs.value.events.filter((event) => {
      if (event.time === null || event.time < cutoff) {
        return false;
      }
      if (eventLevelRank(event.level) < minRank) {
        return false;
      }
      if (channel && event.channel !== channel) {
        return false;
      }
      if (provider && !event.provider.toLowerCase().includes(provider)) {
        return false;
      }
      if (eventId !== null && event.eventId !== eventId) {
        return false;
      }
      return true;
    });

    if (groupId) {
      const selected = events.filter(
        (event) => `${event.channel}|${event.provider}|${event.eventId}` === groupId,
      );
      const returned = selected.slice(0, 4);
      return result(
        `${selected.length} curated events in one group`,
        {
          capturedAt: formatWhen(logs.value.capturedAt),
          windowHours: sinceHours,
          groupId,
          scope: "curated event IDs",
          total: selected.length,
          returned: returned.length,
          dropped: Math.max(0, selected.length - returned.length),
          events: returned.map((event) => ({
            recordId: event.recordId,
            time: formatWhen(event.time),
            level: event.level,
            headline: clip(event.headline, 80),
            detail: redactText(clip(event.detail, 180), ctx.redact),
          })),
        },
        {
          capturedAt: formatWhen(logs.value.capturedAt),
          groupId,
          events: selected.slice(0, 20).map((event) => ({
            ...event,
            detail: redactText(clip(event.detail, 500), ctx.redact),
          })),
        },
        logs.cached,
      );
    }

    const groups = groupEvents(events);
    const top = groups.slice(0, limit);
    const byLevel: Record<string, number> = {};
    for (const event of events) {
      byLevel[event.level] = (byLevel[event.level] ?? 0) + 1;
    }

    const summary =
      events.length === 0
        ? `No curated events at ${minLevel} level in the last ${sinceHours}h`
        : `${events.length} curated events in ${sinceHours}h · ${groups.length} groups · ${clip(top[0]?.headline ?? "", 60) ?? ""}`;

    return result(
      summary,
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        windowHours: sinceHours,
        scope: "curated event IDs",
        total: events.length,
        groupCount: groups.length,
        returned: top.length,
        dropped: Math.max(0, groups.length - top.length),
        byLevel,
        groups: top.map((group) => ({
          id: group.id,
          level: group.level,
          count: group.count,
          last: formatWhen(group.last),
          headline: clip(group.headline, 80),
        })),
      },
      {
        capturedAt: formatWhen(logs.value.capturedAt),
        groups: top.map((group) => ({
          id: group.id,
          headline: group.headline,
          count: group.count,
          samples: group.samples.map((event) => ({
            recordId: event.recordId,
            time: formatWhen(event.time),
            level: event.level,
            detail: redactText(clip(event.detail, 200), ctx.redact),
          })),
        })),
      },
      logs.cached,
    );
  },
};

const readEvidence: AgentTool = {
  name: "read_evidence",
  label: "Reading stored evidence",
  description:
    "Reopens a named slice of an earlier tool result by evidence id. Use it when a digest is not detailed enough.",
  parameters: {
    type: "object",
    properties: {
      evidenceId: {
        type: "string",
        description: "The evidence id returned by an earlier tool call.",
      },
      slice: {
        type: "string",
        description:
          "Optional dot path into the evidence, for example services or records.0.facts.",
      },
      limit: {
        type: "number",
        description: "Rows to return when the slice is an array, 1 to 40. Defaults to 20.",
      },
    },
    required: ["evidenceId"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const evidenceId = readString(record.evidenceId);
    if (!evidenceId) {
      throw new TypeError("Provide an evidence id.");
    }

    const stored = ctx.evidence.get(evidenceId);
    if (stored === undefined) {
      throw new Error("No stored evidence with that id. Run the probe first.");
    }

    const slice = readString(record.slice);
    const limit = clamp(readNumber(record.limit) ?? 20, 1, 40);
    let value = slice ? sliceValue(stored, slice) : stored;

    if (value === undefined) {
      throw new TypeError(`No "${slice}" slice in that evidence.`);
    }
    if (Array.isArray(value)) {
      value = value.slice(0, limit);
    }

    return result(
      `Read ${slice ?? "evidence"} from ${evidenceId}`,
      value,
      value,
    );
  },
};

function sliceValue(value: unknown, path: string): unknown {
  let current = value;

  for (const part of path.split(".")) {
    if (part === "__proto__" || part === "prototype" || part === "constructor") {
      return;
    }

    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return;
      }
      current = current[index];
      continue;
    }

    if (typeof current === "object" && current !== null) {
      current = (current as Record<string, unknown>)[part];
      continue;
    }

    return;
  }

  return current;
}

export const AGENT_TOOLS: AgentTool[] = [
  machineSpecs,
  batteryHealth,
  storageHealth,
  printerStatus,
  listServices,
  listProcesses,
  checkSignatures,
  auditServiceBinaries,
  auditProcessBinaries,
  serviceAction,
  stopProcess,
  runShellCommand,
  powerHistory,
  systemEvents,
  readEvidence,
];

export function toolDefinitions(tools: AgentTool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}
