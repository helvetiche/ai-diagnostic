import { ArrowsClockwiseIcon, PlayIcon, StopIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/primitives/Button";
import { Meter } from "@/components/primitives/Meter";
import type { ActionProposal } from "@/types/aiChat";

export const ACTION_CONFIRM_TIMEOUT_MS = 120_000;

const ACTION_VERBS: Record<ActionProposal["action"], string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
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
  const titleId = `action-${proposal.id}`;
  const actionLabel =
    proposal.kind === "process" ? "Stop process" : `${ACTION_VERBS[proposal.action]} service`;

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
