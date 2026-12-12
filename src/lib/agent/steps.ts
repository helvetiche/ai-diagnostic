import type { AgentStep } from "@/types/aiChat";

/** Adds a step or replaces the matching one, keeping order stable. */
export function upsertStep(steps: AgentStep[], step: AgentStep): AgentStep[] {
  const index = steps.findIndex((item) => item.id === step.id);
  if (index === -1) {
    return [...steps, step];
  }

  const next = [...steps];
  next[index] = step;
  return next;
}
