import { CaretDownIcon, CheckIcon, MinusIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import type { AgentStep } from "@/types/aiChat";

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${Math.max(0, Math.round(ms))}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepMark({ status }: { status: AgentStep["status"] }) {
  if (status === "running") {
    return (
      <span
        className="mt-0.5 size-3 shrink-0 animate-spin rounded-full border border-muted-foreground/40 border-t-foreground"
        aria-hidden="true"
      />
    );
  }

  if (status === "skipped") {
    return (
      <MinusIcon
        size={12}
        weight="bold"
        className="mt-0.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    );
  }

  if (status === "failed") {
    return (
      <XIcon
        size={12}
        weight="bold"
        className="mt-0.5 shrink-0 text-critical"
        aria-hidden="true"
      />
    );
  }

  return (
    <CheckIcon
      size={12}
      weight="bold"
      className="mt-0.5 shrink-0 text-muted-foreground"
      aria-hidden="true"
    />
  );
}

function StepRow({ step }: { step: AgentStep }) {
  return (
    <li className="animate-in fade-in duration-[160ms] ease-soft">
      <div className="flex items-start gap-2 py-2">
        <StepMark status={step.status} />
        <div className="min-w-0 flex-1">
          <span className="text-[11px] leading-4 font-medium text-foreground">
            {step.label}
            <span className="sr-only">
              {step.status === "running"
                ? " running"
                : step.status === "failed"
                  ? " failed"
                  : step.status === "skipped"
                    ? " skipped"
                    : " done"}
            </span>
          </span>

          {step.summary ? (
            <p className="mt-0.5 text-[10px] leading-4 break-words text-muted-foreground">
              {step.summary}
            </p>
          ) : null}

          {step.error ? (
            <p className="mt-0.5 font-mono text-[9px] leading-4 break-words text-critical">
              {step.error}
            </p>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function StepTrace({
  steps,
  running = false,
  onStop,
}: {
  steps: AgentStep[];
  running?: boolean;
  onStop?: () => void;
}) {
  const [open, setOpen] = useState(running);

  // A new run reuses the mounted trace. Re-open it on the transition so a
  // trace collapsed after the previous run does not hide the new investigation.
  useEffect(() => {
    if (running) {
      setOpen(true);
    }
  }, [running]);

  const first = steps[0];
  const last = steps.at(-1);
  const elapsed = first
    ? Math.max(0, (last?.endedAt ?? Date.now()) - first.startedAt)
    : 0;
  const heading = running
    ? steps.length > 0
      ? `Investigating · ${steps.filter((step) => step.status !== "running").length}/${steps.length}`
      : "Starting"
    : `${steps.length} ${steps.length === 1 ? "step" : "steps"} · ${formatDuration(elapsed)}`;

  return (
    <div className="w-full max-w-[720px]">
      <div className="flex items-center gap-3 pb-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-10 min-w-0 items-center gap-1.5 font-mono text-[9px] tracking-wide text-muted-foreground uppercase transition-colors duration-[120ms] ease-soft hover:text-foreground"
        >
          <CaretDownIcon
            size={9}
            weight="bold"
            aria-hidden="true"
            className={cn(
              "shrink-0 transition-transform duration-[120ms] ease-soft",
              open && "rotate-180",
            )}
          />
          <span className="truncate" aria-live="polite">
            {heading}
          </span>
        </button>

        {running && onStop ? (
          <button
            type="button"
            onClick={onStop}
            className="min-h-10 shrink-0 font-mono text-[9px] tracking-wide text-muted-foreground uppercase transition-colors duration-[120ms] ease-soft hover:text-critical"
          >
            Stop
          </button>
        ) : null}
      </div>

      <div className="disclosure" data-open={open} inert={!open}>
        <div className="min-h-0">
          <ol className="mt-1">
            {steps.map((step) => (
              <StepRow key={step.id} step={step} />
            ))}
            {steps.length === 0 && running ? (
              <li className="flex items-center gap-2 py-2">
                <StepMark status="running" />
                <span className="font-mono text-[10px] text-muted-foreground">
                  Choosing the first check.
                </span>
              </li>
            ) : null}
          </ol>
        </div>
      </div>
    </div>
  );
}
