import { invoke } from "@tauri-apps/api/core";

import { logAction, skipped } from "@/lib/agent/actions";
import {
  asRecord,
  clip,
  formatWhen,
  makeToolResult as result,
  readNumber,
  readString,
  redactPath,
} from "@/lib/agent/shape";
import type { AgentTool } from "@/lib/agent/types";
import { errorMessage } from "@/lib/errors";
import { isProtectedProcess } from "@/lib/processSafety";
import type { ActionProposal } from "@/types/aiChat";
import type { ProcessSample } from "@/types/processes";

type Prepared =
  | { ok: true; proposal: ActionProposal }
  | { ok: false; summary: string; reason: string };

async function readProcesses(): Promise<ProcessSample[]> {
  return invoke<ProcessSample[]>("get_processes");
}

function findProcess(processes: ProcessSample[], pid: number): ProcessSample | null {
  return processes.find((process) => process.pid === pid) ?? null;
}

function sameProcessName(left: string, right: string): boolean {
  return left.toLowerCase().replace(/\.exe$/, "") === right.toLowerCase().replace(/\.exe$/, "");
}

async function waitForProcessExit(pid: number): Promise<ProcessSample | null> {
  const deadline = Date.now() + 2_000;
  let current = findProcess(await readProcesses(), pid);

  while (current && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- each poll depends on the last read
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    current = findProcess(await readProcesses(), pid);
  }

  return current;
}

function processBrief(process: ProcessSample, redact: boolean) {
  return {
    pid: process.pid,
    name: process.name,
    path: clip(redactPath(process.exe, redact), 160),
    cpu: process.cpu,
    memoryMb: Math.round(process.memory / 1024 ** 2),
    gpu: process.gpu,
  };
}

function prepareProcessStop(process: ProcessSample): Prepared {
  if (process.pid <= 4 || isProtectedProcess(process.name)) {
    return {
      ok: false,
      summary: `${process.name} (PID ${process.pid}) is protected from AI actions.`,
      reason: "protected",
    };
  }

  const proposal: ActionProposal = {
    id: `action-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: "process",
    title: `Stop ${process.name} (PID ${process.pid})`,
    action: "stop",
    target: String(process.pid),
    targetLabel: process.name,
    currentState: "Running",
    risk: "high",
    effect: "Ends the process immediately. Unsaved work in it is lost.",
    reversible: "Reopen the app to start it again.",
  };

  return { ok: true, proposal };
}

export const stopProcess: AgentTool = {
  name: "stop_process",
  label: "Preparing process stop",
  description:
    "Proposes stopping a running process by PID. Runs after approval or in auto mode. Critical processes are refused.",
  kind: "action",
  timeoutMs: 180_000,
  parameters: {
    type: "object",
    properties: {
      pid: {
        type: "number",
        description: "Exact process ID from list_processes.",
      },
      process: {
        type: "string",
        description: "Optional process name used to verify the PID.",
      },
    },
    required: ["pid"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const pid = Math.trunc(readNumber(record.pid) ?? 0);
    const expectedName = readString(record.process);

    if (pid <= 0) {
      throw new TypeError("Provide the exact process PID.");
    }

    const processes = await readProcesses();
    const process = findProcess(processes, pid);

    if (!process) {
      const audit = await logAction(ctx, {
        action: "stop",
        process: pid,
        approved: false,
        reason: "not-running",
        executed: false,
        stateBefore: null,
        stateAfter: null,
        error: null,
      });
      return skipped(
        `Process ${pid} is not running. Nothing to stop.`,
        { action: "stop", pid, refused: true, reason: "not-running", auditLogged: audit.logged },
        { process: null, audit },
      );
    }

    if (expectedName && !sameProcessName(process.name, expectedName)) {
      const audit = await logAction(ctx, {
        action: "stop",
        process: pid,
        expectedName,
        approved: false,
        reason: "state-changed",
        executed: false,
        stateBefore: process.name,
        stateAfter: process.name,
        error: null,
      });
      return skipped(
        `PID ${pid} now belongs to ${process.name}, not ${expectedName}. Nothing ran.`,
        {
          action: "stop",
          pid,
          refused: true,
          reason: "state-changed",
          auditLogged: audit.logged,
        },
        { process: processBrief(process, ctx.redact), audit },
      );
    }

    const prepared = prepareProcessStop(process);
    if (!prepared.ok) {
      const audit = await logAction(ctx, {
        action: "stop",
        process: process.name,
        pid: process.pid,
        approved: false,
        reason: prepared.reason,
        executed: false,
        stateBefore: "Running",
        stateAfter: "Running",
        error: null,
      });
      return skipped(
        prepared.summary,
        {
          action: "stop",
          process: process.name,
          pid: process.pid,
          refused: true,
          reason: prepared.reason,
          auditLogged: audit.logged,
        },
        { process: processBrief(process, ctx.redact), audit },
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
        stateBefore: "Running",
        stateAfter: "Running",
        error: null,
      });
      return skipped(
        summary,
        {
          action: "stop",
          process: process.name,
          pid: process.pid,
          refused: true,
          reason: decision.reason,
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(process, ctx.redact), audit },
      );
    }

    if (ctx.signal.aborted) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "cancelled",
        executed: false,
        stateBefore: "Running",
        stateAfter: "Running",
        error: null,
      });
      return skipped(
        "Cancelled before execution. Nothing ran.",
        {
          action: "stop",
          process: process.name,
          pid: process.pid,
          refused: true,
          reason: "cancelled",
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(process, ctx.redact), audit },
      );
    }

    const current = findProcess(await readProcesses(), pid);
    if (!current) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "exited",
        executed: false,
        stateBefore: "Running",
        stateAfter: "Exited",
        error: "The process exited before execution.",
      });
      return skipped(
        "The process exited before execution. Nothing ran.",
        {
          action: "stop",
          process: process.name,
          pid: process.pid,
          refused: true,
          reason: "exited",
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(process, ctx.redact), audit },
      );
    }

    if (!sameProcessName(current.name, process.name)) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "state-changed",
        executed: false,
        stateBefore: process.name,
        stateAfter: current.name,
        error: "The PID now belongs to a different process.",
      });
      return skipped(
        `PID ${pid} now belongs to ${current.name}. Nothing ran.`,
        {
          action: "stop",
          process: current.name,
          pid,
          refused: true,
          reason: "state-changed",
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(current, ctx.redact), audit },
      );
    }

    const recheck = prepareProcessStop(current);
    if (!recheck.ok) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "state-changed",
        executed: false,
        stateBefore: "Running",
        stateAfter: "Running",
        error: recheck.summary,
      });
      return skipped(
        `${recheck.summary} Nothing ran.`,
        {
          action: "stop",
          process: current.name,
          pid,
          refused: true,
          reason: "state-changed",
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(current, ctx.redact), audit },
      );
    }

    if (ctx.signal.aborted) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "cancelled",
        executed: false,
        stateBefore: "Running",
        stateAfter: "Running",
        error: null,
      });
      return skipped(
        "Cancelled before execution. Nothing ran.",
        {
          action: "stop",
          process: current.name,
          pid,
          refused: true,
          reason: "cancelled",
          auditLogged: audit.logged,
        },
        { proposal, process: processBrief(current, ctx.redact), audit },
      );
    }

    try {
      await invoke("terminate_process", { pid: current.pid });
    } catch (error) {
      const message = errorMessage(error);
      let stateAfter: string | null = null;
      try {
        stateAfter = findProcess(await readProcesses(), pid) ? "Running" : "Exited";
      } catch {
        stateAfter = null;
      }
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "approved",
        executed: true,
        stateBefore: "Running",
        stateAfter,
        error: message,
      });
      throw new Error(
        `Stopping ${current.name} (PID ${pid}) failed: ${message}${audit.logged ? "" : " The action log could not be written."}`,
      );
    }

    let stateAfter: string | null = null;
    let readError: string | null = null;
    try {
      const remaining = await waitForProcessExit(pid);
      stateAfter = remaining ? "Running" : "Exited";
    } catch (error) {
      readError = errorMessage(error);
    }

    const verified = stateAfter === "Exited";
    const baseSummary = verified
      ? `Stopped ${current.name} (PID ${pid})`
      : stateAfter === "Running"
        ? `Stop ${current.name} (PID ${pid}) requested · still running`
        : `Stop ${current.name} (PID ${pid}) requested · state could not be re-read`;
    const audit = await logAction(ctx, {
      proposal,
      approved: true,
      reason: "approved",
      executed: true,
      stateBefore: "Running",
      stateAfter,
      error: readError,
    });
    const summary = audit.logged
      ? baseSummary
      : `${baseSummary} The action log could not be written.`;

    return result(
      summary,
      {
        action: "stop",
        process: current.name,
        pid,
        result: verified ? "ok" : "unverified",
        stateBefore: "Running",
        stateAfter,
        error: readError,
        capturedAt: formatWhen(Date.now()),
        auditLogged: audit.logged,
      },
      {
        proposal,
        process: processBrief(current, ctx.redact),
        stateAfter,
        readError,
        audit,
      },
      false,
    );
  },
};
