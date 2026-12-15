import type {
  ActionProposal,
  AgentStep,
  AgentUsage,
  ConfirmationResult,
} from "@/types/aiChat";
import type { BatteryReport } from "@/types/battery";
import type { LogsSnapshot } from "@/types/logs";
import type { PowerSnapshot } from "@/types/power";
import type { ProcessListSample } from "@/types/processes";
import type { ResourceSample } from "@/types/resources";
import type { ServiceListSnapshot } from "@/types/services";

import type { Cached } from "@/lib/agent/cache";

export type ToolContext = {
  /** `maxAgeMs` lets static inventory reuse a snapshot longer than events do. */
  logs: (maxAgeMs?: number) => Promise<Cached<LogsSnapshot>>;
  batteryReport: () => Promise<Cached<BatteryReport>>;
  services: () => Promise<Cached<ServiceListSnapshot>>;
  processes: () => Promise<Cached<ProcessListSample>>;
  power: () => Promise<Cached<PowerSnapshot>>;
  resourceHistory: () => Promise<Cached<ResourceSample[]>>;
  /** Full shaped results, keyed by tool call id. Never sent to the provider. */
  evidence: Map<string, unknown>;
  /** Replace the user name in Windows profile paths. */
  redact: boolean;
  /**
   * The technician must approve every action before it runs, unless auto mode
   * is on. `requireManual` forces the card even when auto mode is on.
   */
  requestConfirmation: (
    proposal: ActionProposal,
    options?: { requireManual?: boolean },
  ) => Promise<ConfirmationResult>;
  /** Whether this run pre-approves validated action proposals. */
  autoApprove: boolean;
  /** Whether generated commands may change the registry. */
  allowRegistry: boolean;
  signal: AbortSignal;
  runId: string;
};

export type ToolResult = {
  /** One line shown in the step row. */
  summary: string;
  /** Aggregated payload sent to the model. Capped by the registry. */
  digest: unknown;
  /** Full shaped result for read_evidence. Stays local. */
  evidence: unknown;
  cached?: boolean;
  /** The technician denied the action, the confirmation expired, or the preflight refused it. */
  skipped?: boolean;
};

export type AgentTool = {
  name: string;
  /** Progress copy, present participle, sentence case. */
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Actions are proposals that wait for technician approval. */
  kind?: "read" | "action";
  /** Action tools need time for the confirmation card. */
  timeoutMs?: number;
  run: (args: unknown, ctx: ToolContext) => Promise<ToolResult>;
};

export type AgentSnapshot = {
  screen: string;
  time: string;
  timeZone: string;
  sampledAt: string | null;
  cpu: string | null;
  memoryGb: number | null;
  uptimeSeconds: number | null;
  /** True when reviewed actions and commands run without a confirmation card. */
  autoApprove: boolean;
  /** True when generated commands may change the registry. */
  allowRegistry: boolean;
};

export type AgentRunResult = {
  content: string;
  steps: AgentStep[];
  usage: AgentUsage;
  /** The run hit a budget, a cancel, or a provider without tools. */
  partial: boolean;
  notice: string | null;
};
