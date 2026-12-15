import {
  ArrowsClockwiseIcon,
  CheckIcon,
  CopyIcon,
  PlayIcon,
  StopIcon,
  TerminalWindowIcon,
  WarningIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/primitives/Button";
import { Meter } from "@/components/primitives/Meter";
import { copyText } from "@/lib/clipboard";
import type { ActionProposal } from "@/types/aiChat";

export const ACTION_CONFIRM_TIMEOUT_MS = 120_000;

const ACTION_VERBS: Record<ActionProposal["action"], string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
  run: "Run",
};

function ActionGlyph({
  action,
  size = 12,
}: {
  action: ActionProposal["action"];
  size?: number;
}) {
  if (action === "start") {
    return <PlayIcon size={size} weight="fill" aria-hidden="true" />;
  }
  if (action === "stop") {
    return <StopIcon size={size} weight="fill" aria-hidden="true" />;
  }
  if (action === "run") {
    return <TerminalWindowIcon size={size} aria-hidden="true" />;
  }
  return <ArrowsClockwiseIcon size={size} aria-hidden="true" />;
}

export function ActionConfirmation({
  proposal,
  onApprove,
  onDeny,
}: {
  proposal: ActionProposal;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const [remaining, setRemaining] = useState(100);
  const [copied, setCopied] = useState(false);
  const titleId = `action-${proposal.id}`;
  const actionLabel =
    proposal.kind === "process"
      ? "Stop process"
      : proposal.kind === "command"
        ? "Run command"
        : `${ACTION_VERBS[proposal.action]} service`;

  async function handleCopyCommand() {
    if (!proposal.command) {
      return;
    }

    try {
      await copyText(proposal.command.script);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_200);
    } catch {
      setCopied(false);
    }
  }

  useEffect(() => {
    // Focus the safe choice, never the approve button.
    denyRef.current?.focus();
  }, [proposal.id]);

  useEffect(() => {
    const startedAt = Date.now();
    setRemaining(100);

    const timer = window.setInterval(() => {
      const left = Math.max(
        0,
        100 - ((Date.now() - startedAt) / ACTION_CONFIRM_TIMEOUT_MS) * 100,
      );
      setRemaining(left);
      if (left === 0) {
        window.clearInterval(timer);
      }
    }, 500);

    return () => window.clearInterval(timer);
  }, [proposal.id]);

  return (
    <section aria-labelledby={titleId} className="shrink-0 px-4 py-3">
      <div className="mx-auto w-full max-w-[1040px] border border-border">
        <div className="flex flex-wrap items-center gap-3 px-3 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-muted-foreground">
              <ActionGlyph action={proposal.action} size={14} />
            </span>
            <h2
              id={titleId}
              className="min-w-0 font-mono text-[10px] leading-4 font-medium tracking-wide break-words text-foreground uppercase"
            >
              {proposal.title}
            </h2>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button
              ref={denyRef}
              type="button"
              variant="ghost"
              className="h-8 gap-1.5 px-2.5 font-mono text-[11px] uppercase"
              onClick={onDeny}
            >
              <XIcon size={12} weight="bold" aria-hidden="true" />
              Deny
            </Button>
            <Button
              type="button"
              variant={proposal.risk === "high" ? "danger" : "primary"}
              className="h-8 gap-1.5 px-2.5 font-mono text-[11px] uppercase"
              onClick={onApprove}
            >
              <ActionGlyph action={proposal.action} />
              {actionLabel}
            </Button>
          </div>
        </div>

        {proposal.command ? (
          <div className="border-t border-border-subtle px-3 py-2">
            <div className="relative">
              <pre
                aria-label="Command to run"
                className="max-h-32 overflow-auto border border-border-subtle bg-surface-muted py-2 pr-9 pl-2 font-mono text-[10px] leading-4 break-all whitespace-pre-wrap text-foreground"
              >
                {proposal.command.script}
              </pre>
              <button
                type="button"
                onClick={() => void handleCopyCommand()}
                aria-label={copied ? "Copied command" : "Copy command"}
                title={copied ? "Copied" : "Copy command"}
                className="absolute top-1.5 right-1.5 border border-border-subtle bg-surface p-1 text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
              >
                {copied ? (
                  <CheckIcon size={11} className="text-success" aria-hidden="true" />
                ) : (
                  <CopyIcon size={11} aria-hidden="true" />
                )}
              </button>
            </div>

            <div className="mt-1.5 flex flex-col gap-0.5">
              <p
                className={
                  proposal.risk === "high"
                    ? "font-mono text-[9px] tracking-wide text-critical uppercase"
                    : proposal.risk === "medium"
                      ? "font-mono text-[9px] tracking-wide text-warning uppercase"
                      : "font-mono text-[9px] tracking-wide text-muted-foreground uppercase"
                }
              >
                {proposal.risk === "high"
                  ? "High risk"
                  : proposal.risk === "medium"
                    ? "Medium risk"
                    : "Low risk"}
              </p>
              {proposal.purpose ? (
                <p className="text-[10px] leading-4 text-muted-foreground">{proposal.purpose}</p>
              ) : null}
              {proposal.warnings?.length ? (
                <ul className="flex flex-col gap-0.5">
                  {proposal.warnings.map((warning) => (
                    <li
                      key={warning}
                      className="flex items-start gap-1 text-[10px] leading-4 text-warning"
                    >
                      <WarningIcon
                        size={10}
                        weight="fill"
                        className="mt-1 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{warning}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-[10px] leading-4 text-muted-foreground">
                Runs with administrator rights from the temp folder. There is no automatic
                rollback. A capped result is sent to the AI provider.
              </p>
            </div>
          </div>
        ) : null}

        <Meter
          className="px-3 pb-2"
          label="Time remaining to confirm"
          value={remaining}
          tone="primary"
        />
      </div>
    </section>
  );
}
