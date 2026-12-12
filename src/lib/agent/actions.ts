import { invoke } from "@tauri-apps/api/core";

import {
  asRecord,
  clip,
  formatWhen,
  makeToolResult as result,
  readString,
  redactAccount,
  redactText,
} from "@/lib/agent/shape";
import type { AgentTool, ToolContext, ToolResult } from "@/lib/agent/types";
import { errorMessage } from "@/lib/errors";
import type { ActionProposal } from "@/types/aiChat";
import type { ServiceAction, ServiceInfo, ServiceListSnapshot } from "@/types/services";

type Prepared =
  | { ok: true; proposal: ActionProposal }
  | { ok: false; summary: string; reason: string };

/**
 * Services whose stop can destabilize Windows, the session, or security.
 * The model can still read them, but Ask AI will not change them.
 */
const PROTECTED_SERVICES = new Set([
  "rpcss",
  "dcomlaunch",
  "rpceptmapper",
  "lsm",
  "power",
  "plugplay",
  "samss",
  "winmgmt",
  "eventlog",
  "schedule",
  "bfe",
  "mpssvc",
  "windefend",
  "wdnisvc",
  "securityhealthservice",
  "sense",
  "cryptsvc",
  "trustedinstaller",
  "gpsvc",
  "profsvc",
  "usermanager",
  "brokerinfrastructure",
  "systemeventsbroker",
  "dnscache",
  "nsi",
  "netprofm",
  "dhcp",
  "nlasvc",
  "appinfo",
  "keyiso",
  "msiserver",
  "termservice",
  "vss",
  "swprv",
  "wscsvc",
]);

const ACTION_VERBS: Record<ServiceAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
};

const ACTION_EFFECTS: Record<ServiceAction, string> = {
  start: "Starts the service so its feature becomes available.",
  stop: "Stops the service. Anything using it will fail until it is started again.",
  restart: "Stops and starts the service. Active work may be interrupted.",
};

const ACTION_REVERSAL: Record<ServiceAction, string> = {
  start: "Stop the service again to reverse this.",
  stop: "Start the service again. Dependent services may not recover automatically.",
  restart: "Start the service again if it does not return to Running.",
};

function isServiceAction(value: string | null): value is ServiceAction {
  return value === "start" || value === "stop" || value === "restart";
}

function findService(services: ServiceInfo[], query: string): ServiceInfo[] {
  const target = query.trim().toLowerCase();
  const exact = services.filter(
    (service) =>
      service.name.toLowerCase() === target || service.displayName.toLowerCase() === target,
  );

  if (exact.length > 0) {
    return exact;
  }

  return services.filter(
    (service) =>
      service.name.toLowerCase().includes(target) ||
      service.displayName.toLowerCase().includes(target),
  );
}

function serviceBrief(service: ServiceInfo, redact: boolean) {
  return {
    name: service.name,
    displayName: service.displayName,
    state: service.state,
    startMode: service.startMode,
    account: redactAccount(service.startName, redact),
    serviceType: service.serviceType,
    pid: service.processId,
    binary: clip(redactText(service.pathName, redact), 160),
  };
}

function describeMatches(matches: ServiceInfo[]): string {
  return matches
    .slice(0, 5)
    .map((service) => `${service.name} (${service.displayName})`)
    .join(", ");
}

function prepareServiceAction(service: ServiceInfo, action: ServiceAction): Prepared {
  const display = service.displayName || service.name;
  const name = service.name.toLowerCase();
  const state = service.state.toLowerCase();
  const verb = ACTION_VERBS[action];

  if (state.includes("pending")) {
    return {
      ok: false,
      summary: `${display} is changing state. Try again when it settles.`,
      reason: "transition",
    };
  }

  if (action === "start") {
    if (state === "running") {
      return { ok: false, summary: `${display} is already running.`, reason: "already" };
    }
    if (service.startMode.toLowerCase() === "disabled") {
      return {
        ok: false,
        summary: `${display} is disabled. Change its startup type in Windows Services first.`,
        reason: "disabled",
      };
    }
    if (state === "paused") {
      return {
        ok: false,
        summary: `${display} is paused. Resume it from the Services screen first.`,
        reason: "paused",
      };
    }
    if (state !== "stopped") {
      return {
        ok: false,
        summary: `${display} is in state ${service.state}. Use the Services screen to change it.`,
        reason: "not-stopped",
      };
    }
  } else {
    if (state === "stopped") {
      return {
        ok: false,
        summary:
          action === "stop"
            ? `${display} is already stopped.`
            : `${display} is stopped. Start it instead of restarting it.`,
        reason: "already",
      };
    }
    if (state === "paused") {
      return {
        ok: false,
        summary: `${display} is paused. Resume or stop it from the Services screen first.`,
        reason: "paused",
      };
    }
    if (state !== "running") {
      return {
        ok: false,
        summary: `${display} is not running. Use the Services screen to change it.`,
        reason: "not-running",
      };
    }
    if (PROTECTED_SERVICES.has(name)) {
      return {
        ok: false,
        summary: `${display} is protected from AI actions. Use the Services screen if you need to change it.`,
        reason: "protected",
      };
    }
    if (!service.acceptStop) {
      return {
        ok: false,
        summary: `Windows reports that ${display} cannot be stopped.`,
        reason: "not-stoppable",
      };
    }
  }

  const proposal: ActionProposal = {
    id: `action-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: "service",
    title: `${verb} ${display}`,
    action,
    target: service.name,
    targetLabel: display,
    currentState: service.state,
    risk: action === "stop" ? "high" : action === "restart" ? "medium" : "low",
    effect: ACTION_EFFECTS[action],
    reversible: ACTION_REVERSAL[action],
  };

  return { ok: true, proposal };
}

export function skipped(summary: string, digest: unknown, evidence: unknown): ToolResult {
  return { ...result(summary, digest, evidence, false), skipped: true };
}

export async function logAction(
  ctx: ToolContext,
  record: Record<string, unknown>,
): Promise<{ logged: boolean; error: string | null }> {
  try {
    await invoke("log_action", {
      record: {
        loggedAt: new Date().toISOString(),
        runId: ctx.runId,
        autoApprove: ctx.autoApprove,
        ...record,
      },
    });
    return { logged: true, error: null };
  } catch (error) {
    return {
      logged: false,
      error: errorMessage(error),
    };
  }
}

async function readService(serviceName: string): Promise<ServiceInfo | null> {
  const snapshot = await invoke<ServiceListSnapshot>("list_services");
  return snapshot.services.find((service) => service.name === serviceName) ?? null;
}

export const serviceAction: AgentTool = {
  name: "service_action",
  label: "Preparing service action",
  description:
    "Proposes a service start, stop, or restart. Runs after approval or in auto mode; protected services cannot be stopped or restarted.",
  kind: "action",
  timeoutMs: 180_000,
  parameters: {
    type: "object",
    properties: {
      service: {
        type: "string",
        description: "Exact service name or display name, such as Spooler or Print Spooler.",
      },
      action: {
        type: "string",
        enum: ["start", "stop", "restart"],
        description: "The proposed action.",
      },
    },
    required: ["service", "action"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const query = readString(record.service);
    const action = readString(record.action)?.toLowerCase() ?? null;

    if (!query) {
      throw new TypeError("Provide a service name.");
    }
    if (!isServiceAction(action)) {
      throw new TypeError("Action must be start, stop, or restart.");
    }

    const snapshot = await invoke<ServiceListSnapshot>("list_services");
    const matches = findService(snapshot.services, query);

    if (matches.length === 0) {
      throw new Error(`No service matched "${query}".`);
    }
    if (matches.length > 1) {
      throw new Error(
        `"${query}" matched more than one service: ${describeMatches(matches)}. Use the exact service name.`,
      );
    }

    const service = matches[0];
    const prepared = prepareServiceAction(service, action);

    if (!prepared.ok) {
      const audit = await logAction(ctx, {
        action,
        service: service.name,
        refused: true,
        approved: false,
        reason: prepared.reason,
        executed: false,
        stateBefore: service.state,
        stateAfter: service.state,
        error: null,
      });

      return skipped(
        prepared.summary,
        {
          action,
          service: service.name,
          refused: true,
          reason: prepared.reason,
          auditLogged: audit.logged,
        },
        { service: serviceBrief(service, ctx.redact), audit },
      );
    }

    const { proposal } = prepared;
    const decision = await ctx.requestConfirmation(proposal);

    if (!decision.approved) {
      const summary =
        decision.reason === "timeout"
          ? "Confirmation timed out. Nothing ran."
          : decision.reason === "cancelled"
            ? "Confirmation cancelled. Nothing ran."
            : "Denied. Nothing ran.";
      const audit = await logAction(ctx, {
        proposal,
        approved: false,
        reason: decision.reason,
        executed: false,
        stateBefore: service.state,
        stateAfter: service.state,
        error: null,
      });

      return skipped(
        summary,
        {
          action,
          service: service.name,
          refused: true,
          reason: decision.reason,
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(service, ctx.redact), audit },
      );
    }

    if (ctx.signal.aborted) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "cancelled",
        executed: false,
        stateBefore: service.state,
        stateAfter: service.state,
        error: null,
      });

      return skipped(
        "Cancelled before execution. Nothing ran.",
        {
          action,
          service: service.name,
          refused: true,
          reason: "cancelled",
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(service, ctx.redact), audit },
      );
    }

    let current: ServiceInfo | null = null;
    let readFailure: string | null = null;
    try {
      current = await readService(service.name);
    } catch (error) {
      readFailure = errorMessage(error);
    }

    if (readFailure !== null) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "recheck-failed",
        executed: false,
        stateBefore: service.state,
        stateAfter: null,
        error: readFailure,
      });

      return skipped(
        `Could not re-read the service. Nothing ran. ${readFailure}`,
        {
          action,
          service: service.name,
          refused: true,
          reason: "recheck-failed",
          error: readFailure,
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(service, ctx.redact), audit },
      );
    }

    if (!current) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "missing",
        executed: false,
        stateBefore: service.state,
        stateAfter: null,
        error: "The service is no longer in the service list.",
      });

      return skipped(
        "The service is no longer in the service list. Nothing ran.",
        {
          action,
          service: service.name,
          refused: true,
          reason: "missing",
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(service, ctx.redact), audit },
      );
    }

    const recheck = prepareServiceAction(current, action);
    if (!recheck.ok) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "state-changed",
        executed: false,
        stateBefore: current.state,
        stateAfter: current.state,
        error: recheck.summary,
      });

      return skipped(
        `${recheck.summary} Nothing ran.`,
        {
          action,
          service: current.name,
          refused: true,
          reason: "state-changed",
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(current, ctx.redact), audit },
      );
    }

    if (ctx.signal.aborted) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "cancelled",
        executed: false,
        stateBefore: current.state,
        stateAfter: current.state,
        error: null,
      });

      return skipped(
        "Cancelled before execution. Nothing ran.",
        {
          action,
          service: current.name,
          refused: true,
          reason: "cancelled",
          auditLogged: audit.logged,
        },
        { proposal, service: serviceBrief(current, ctx.redact), audit },
      );
    }

    const command =
      action === "start"
        ? "start_service"
        : action === "stop"
          ? "stop_service"
          : "restart_service";
    const verb = ACTION_VERBS[action];
    const display = current.displayName || current.name;

    try {
      await invoke(command, { name: current.name });
    } catch (error) {
      const message = errorMessage(error);
      let stateAfter: string | null = null;
      try {
        stateAfter = (await readService(current.name))?.state ?? null;
      } catch {
        stateAfter = null;
      }
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "approved",
        executed: true,
        stateBefore: current.state,
        stateAfter,
        error: message,
      });

      throw new Error(
        `${verb} ${display} failed: ${message}${audit.logged ? "" : " The action log could not be written."}`,
      );
    }

    let updated: ServiceInfo | null = null;
    let readError: string | null = null;
    try {
      updated = await readService(current.name);
    } catch (error) {
      readError = errorMessage(error);
    }

    const stateAfter = updated?.state ?? null;
    const expected = action === "start" || action === "restart" ? "Running" : "Stopped";
    const verified = stateAfter === expected;
    const baseSummary = verified
      ? `${verb} ${display} · ${stateAfter}`
      : readError
        ? `${verb} ${display} requested · the service state could not be re-read`
        : stateAfter === null
          ? `${verb} ${display} requested · the service is no longer listed`
          : `${verb} ${display} requested · state is ${stateAfter}`;

    const audit = await logAction(ctx, {
      proposal,
      approved: true,
      reason: "approved",
      executed: true,
      stateBefore: current.state,
      stateAfter,
      error: readError,
    });
    const summary = audit.logged
      ? baseSummary
      : `${baseSummary} The action log could not be written.`;

    return result(
      summary,
      {
        action,
        service: service.name,
        result: verified ? "ok" : "unverified",
        stateBefore: current.state,
        stateAfter,
        error: readError,
        capturedAt: formatWhen(Date.now()),
        auditLogged: audit.logged,
      },
      {
        proposal,
        service: serviceBrief(current, ctx.redact),
        stateAfter,
        readError,
        audit,
      },
      false,
    );
  },
};
