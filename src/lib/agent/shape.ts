import type { ToolResult } from "@/lib/agent/types";

const LEVEL_RANK: Record<string, number> = {
  Critical: 4,
  Error: 3,
  Warning: 2,
  Information: 1,
  Verbose: 0,
};

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function eventLevelRank(level: string): number {
  return LEVEL_RANK[level] ?? 1;
}

export function formatWhen(epochMs: number | null): string | null {
  if (epochMs === null || !Number.isFinite(epochMs)) {
    return null;
  }

  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function clip(value: string | null | undefined, max = 240): string | null {
  if (!value) {
    return null;
  }

  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) {
    return text;
  }

  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function redactPath(path: string | null | undefined, redact: boolean): string | null {
  if (!path) {
    return null;
  }
  if (!redact) {
    return path;
  }

  return path.replace(/^("?)([A-Za-z]:\\Users\\)[^\\]+/i, "$1$2<user>");
}

/** Redacts profile paths embedded anywhere in free text, such as event detail. */
export function redactText(value: string | null | undefined, redact: boolean): string | null {
  if (!value) {
    return null;
  }
  if (!redact) {
    return value;
  }

  return value.replace(/([A-Za-z]:\\Users\\)[^\\\s"']+/gi, "$1<user>");
}

const SERVICE_ACCOUNTS = new Set([
  "localsystem",
  "nt authority\\system",
  "localservice",
  "nt authority\\localservice",
  "networkservice",
  "nt authority\\networkservice",
]);

/** Keeps built-in service accounts and hides a named user or domain account. */
export function redactAccount(
  value: string | null | undefined,
  redact: boolean,
): string | null {
  if (!value) {
    return null;
  }
  if (!redact || SERVICE_ACCOUNTS.has(value.toLowerCase())) {
    return value;
  }

  const separator = value.indexOf("\\");
  return separator >= 0 ? `${value.slice(0, separator)}\\<user>` : "<user>";
}

export function jsonSize(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

export function estimateTokens(value: unknown): number {
  return Math.ceil(jsonSize(value) / 4);
}

/** Drops null, undefined, empty strings, and empty containers. */
export function prune(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map(prune)
      .filter((item) => item !== null && item !== undefined && item !== "");
  }

  if (typeof value === "object" && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === null || item === undefined || item === "") {
        continue;
      }
      const next = prune(item);
      if (Array.isArray(next) && next.length === 0) {
        continue;
      }
      if (
        typeof next === "object" &&
        next !== null &&
        !Array.isArray(next) &&
        Object.keys(next).length === 0
      ) {
        continue;
      }
      result[key] = next;
    }
    return result;
  }

  return value;
}

function shrinkArrays(value: unknown): unknown {
  if (Array.isArray(value)) {
    const keep = value.length > 1 ? Math.max(1, Math.ceil(value.length / 2)) : value.length;
    return value.slice(0, keep).map(shrinkArrays);
  }

  if (typeof value === "object" && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = shrinkArrays(item);
    }
    return result;
  }

  return value;
}

/**
 * Last-resort size guard. Tools shape their own payloads; this only stops a
 * bug from sending a large object to the provider.
 */
export function fitPayload(value: unknown, maxChars = 1500): unknown {
  const pruned = prune(value);
  if (jsonSize(pruned) <= maxChars) {
    return pruned;
  }

  let current = structuredClone(pruned);
  for (let pass = 0; pass < 8; pass += 1) {
    current = shrinkArrays(current);
    if (jsonSize(current) <= maxChars) {
      return current;
    }
  }

  return { truncated: true, note: "The shaped result exceeded its size limit." };
}

const DIGEST_MAX_CHARS = 1500;
const EVIDENCE_MAX_CHARS = 8000;

export function makeToolResult(
  summary: string,
  digest: unknown,
  evidence: unknown,
  cached = false,
): ToolResult {
  return {
    summary,
    digest: fitPayload(digest, DIGEST_MAX_CHARS),
    evidence: fitPayload(evidence, EVIDENCE_MAX_CHARS),
    cached,
  };
}
