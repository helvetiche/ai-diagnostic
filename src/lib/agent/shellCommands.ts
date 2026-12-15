import { invoke } from "@tauri-apps/api/core";

import { logAction, skipped } from "@/lib/agent/actions";
import {
  asRecord,
  clip,
  formatWhen,
  makeToolResult as result,
  readNumber,
  readString,
  redactText,
} from "@/lib/agent/shape";
import type { AgentTool } from "@/lib/agent/types";
import { errorMessage } from "@/lib/errors";
import type { ActionProposal } from "@/types/aiChat";
import type { ShellKind, ShellReview, ShellRunResult } from "@/types/shell";

const DEFAULT_TIMEOUT_SECONDS = 30;
const MIN_TIMEOUT_SECONDS = 5;
const MAX_TIMEOUT_SECONDS = 120;

type LimitedText = {
  text: string;
  truncated: boolean;
};

function limitText(value: string, max: number): LimitedText {
  if (value.length <= max) {
    return { text: value, truncated: false };
  }

  return {
    text: `${value.slice(0, max)}\n… ${value.length - max} characters omitted`,
    truncated: true,
  };
}

function parseShell(value: string | null): ShellKind | null {
  const normalized = value?.toLowerCase();
  return normalized === "powershell" || normalized === "cmd" ? normalized : null;
}

function shellLabel(shell: ShellKind): string {
  return shell === "cmd" ? "Command Prompt" : "PowerShell";
}

function outputSummary(run: ShellRunResult, timeoutSeconds: number): string {
  const duration =
    run.durationMs < 1_000
      ? `${run.durationMs} ms`
      : `${(run.durationMs / 1_000).toFixed(1)} s`;
  const output = [run.stdout, run.stderr]
    .map((value) => value.trim())
    .filter(Boolean)
    .join("\n");
  const lines = output ? output.split(/\r?\n/).length : 0;
  const lineLabel = lines > 0 ? ` · ${lines} ${lines === 1 ? "line" : "lines"}` : "";
  const state = run.timedOut
    ? `Timed out after ${timeoutSeconds} s`
    : run.exitCode === 0
      ? "Completed"
      : `Exited with code ${run.exitCode ?? "unknown"}`;

  return `${state} · ${duration}${lineLabel}`;
}

function outputDigest(run: ShellRunResult, redact: boolean) {
  const stdout = limitText(redactText(run.stdout.trim(), redact) ?? "", 400);
  const stderr = limitText(redactText(run.stderr.trim(), redact) ?? "", 150);

  return {
    shell: run.shell,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    stdout: stdout.text,
    stderr: stderr.text,
    outputTruncated: run.truncated || stdout.truncated || stderr.truncated,
    note: run.timedOut
      ? "The command was stopped at the timeout. Output may be partial."
      : null,
  };
}

function outputEvidence(run: ShellRunResult, command: string, redact: boolean) {
  const stdout = limitText(redactText(run.stdout.trim(), redact) ?? "", 2_000);
  const stderr = limitText(redactText(run.stderr.trim(), redact) ?? "", 1_000);
  const script = limitText(redactText(command, redact) ?? command, 3_500);

  return {
    shell: run.shell,
    command: script.text,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    stdout: stdout.text,
    stderr: stderr.text,
    outputTruncated: run.truncated || stdout.truncated || stderr.truncated,
  };
}

export const runShellCommand: AgentTool = {
  name: "run_shell_command",
  label: "Preparing shell command",
  description:
    "Proposes one PowerShell or CMD command for a direct technician request, including opening an app with Start-Process. Call it in the same turn; the app shows the card when approval is needed. With auto mode on, a reviewed command runs immediately. Blocked commands never run.",
  kind: "action",
  timeoutMs: 300_000,
  parameters: {
    type: "object",
    properties: {
      shell: {
        type: "string",
        enum: ["powershell", "cmd"],
        description: "Shell to use. Defaults to PowerShell.",
      },
      command: {
        type: "string",
        description: "Exact command or short script. Maximum 4000 characters.",
      },
      purpose: {
        type: "string",
        description: "One short sentence describing what the command does.",
      },
      timeoutSeconds: {
        type: "number",
        description: "Run time limit in seconds, 5 to 120. Defaults to 30.",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const record = asRecord(args);
    const shell = parseShell(readString(record.shell)) ?? "powershell";
    const command = readString(record.command);
    const purpose = clip(readString(record.purpose), 160);
    const timeoutSeconds = Math.min(
      MAX_TIMEOUT_SECONDS,
      Math.max(
        MIN_TIMEOUT_SECONDS,
        Math.round(readNumber(record.timeoutSeconds) ?? DEFAULT_TIMEOUT_SECONDS),
      ),
    );

    if (!command) {
      throw new TypeError("Provide the command to run.");
    }

    const review = await invoke<ShellReview>("review_shell_command", {
      shell,
      command,
      allowRegistry: ctx.allowRegistry,
    });

    if (!review.allowed) {
      const reason = review.reason ?? "This command is blocked by the safety policy.";
      const audit = await logAction(ctx, {
        action: "run",
        shell,
        command,
        purpose,
        risk: review.risk,
        refused: true,
        reason: "blocked",
        executed: false,
        error: reason,
      });

      return skipped(
        `Blocked: ${reason}`,
        {
          shell,
          command: limitText(redactText(command, ctx.redact) ?? command, 300).text,
          refused: true,
          reason: "blocked",
          warnings: review.warnings,
          auditLogged: audit.logged,
        },
        {
          review,
          command,
          purpose,
          audit,
        },
      );
    }

    const proposal: ActionProposal = {
      id: `action-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      kind: "command",
      title: shell === "cmd" ? "Run CMD command" : "Run PowerShell command",
      action: "run",
      target: command,
      targetLabel: purpose ?? "Generated command",
      currentState: "Not run",
      risk: review.risk,
      effect: "Runs the exact command shown with this app's administrator rights.",
      reversible: "Depends on the command. There is no automatic rollback.",
      ...(purpose ? { purpose } : {}),
      warnings: review.warnings,
      command: { shell, script: command, timeoutSeconds },
    };

    // Auto mode runs reviewed commands immediately. With auto mode off, the
    // panel shows the exact command and waits for a click.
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
        error: null,
      });

      return skipped(
        summary,
        {
          shell,
          command: limitText(redactText(command, ctx.redact) ?? command, 300).text,
          refused: true,
          reason: decision.reason,
          auditLogged: audit.logged,
        },
        {
          proposalId: proposal.id,
          command,
          purpose,
          risk: review.risk,
          warnings: review.warnings,
          audit,
        },
      );
    }

    if (ctx.signal.aborted) {
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "cancelled",
        executed: false,
        error: null,
      });

      return skipped(
        "Cancelled before execution. Nothing ran.",
        {
          shell,
          command: limitText(redactText(command, ctx.redact) ?? command, 300).text,
          refused: true,
          reason: "cancelled",
          auditLogged: audit.logged,
        },
        {
          proposalId: proposal.id,
          command,
          purpose,
          risk: review.risk,
          warnings: review.warnings,
          audit,
        },
      );
    }

    let run: ShellRunResult;
    try {
      run = await invoke<ShellRunResult>("run_shell_command", {
        shell,
        command,
        timeoutSeconds,
        allowRegistry: ctx.allowRegistry,
      });
    } catch (error) {
      const message = errorMessage(error);
      const audit = await logAction(ctx, {
        proposal,
        approved: true,
        reason: "approved",
        executed: false,
        error: message,
      });

      throw new Error(
        `${shellLabel(shell)} command failed to start: ${message}${
          audit.logged ? "" : " The action log could not be written."
        }`,
      );
    }

    const audit = await logAction(ctx, {
      proposal,
      approved: true,
      reason: "approved",
      executed: true,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      truncated: run.truncated,
      error: null,
    });
    const autoRan = ctx.autoApprove;
    const summary = `${autoRan ? "Auto · " : ""}${outputSummary(run, timeoutSeconds)}`;
    const auditNote = audit.logged ? "" : " The action log could not be written.";

    return result(
      `${summary}${auditNote}`,
      {
        ...outputDigest(run, ctx.redact),
        command: limitText(redactText(command, ctx.redact) ?? command, 200).text,
        auto: autoRan,
        capturedAt: formatWhen(Date.now()),
        auditLogged: audit.logged,
      },
      {
        ...outputEvidence(run, command, ctx.redact),
        proposalId: proposal.id,
        risk: review.risk,
        warnings: review.warnings,
        auto: autoRan,
        audit,
      },
      false,
    );
  },
};
