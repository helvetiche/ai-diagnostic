import type { ShellKind } from "@/types/shell";

export type AiConversation = {
  id: string;
  title: string;
  contextKey: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
};

export type AgentStepStatus = "running" | "done" | "failed" | "skipped";

export type AgentStep = {
  id: string;
  tool: string;
  label: string;
  status: AgentStepStatus;
  startedAt: number;
  endedAt: number | null;
  summary: string | null;
  cached: boolean;
  error: string | null;
};

export type AgentUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  /** Prompt tokens on the last provider request. This is the context fill. */
  contextTokens: number | null;
  /** Provider-reported charge in USD. Null when the provider did not report it. */
  costUsd: number | null;
};

export type ActionRisk = "low" | "medium" | "high";

export type ActionProposal = {
  id: string;
  kind: "service" | "process" | "command";
  title: string;
  action: "start" | "stop" | "restart" | "run";
  target: string;
  targetLabel: string;
  currentState: string;
  risk: ActionRisk;
  effect: string;
  reversible: string;
  /** When true, auto mode still shows the confirmation card. */
  requiresApproval?: boolean;
  /** Short purpose shown on a generated command card. */
  purpose?: string;
  /** Safety warnings from the command review. */
  warnings?: string[];
  command?: {
    shell: ShellKind;
    script: string;
    timeoutSeconds: number;
  };
};

export type ConfirmationResult = {
  approved: boolean;
  reason: "approved" | "denied" | "timeout" | "cancelled";
};

export type AiMessage = {
  id: string;
  conversationId: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  model: string | null;
  tokens: number | null;
  createdAt: number;
  /** Tool trace for an assistant turn. Local only. */
  steps?: AgentStep[];
  usage?: AgentUsage | null;
  /** The run stopped at a budget or a provider without tools. */
  partial?: boolean;
  /** One line explaining a fallback or a partial answer. */
  notice?: string | null;
};
