import { invoke } from "@tauri-apps/api/core";

import type {
  AgentRunResult,
  AgentSnapshot,
  AgentTool,
  ToolContext,
  ToolResult,
} from "@/lib/agent/types";
import { cached, createCache } from "@/lib/agent/cache";
import { buildSystemPrompt } from "@/lib/agent/prompt";
import { upsertStep } from "@/lib/agent/steps";
import {
  asRecord,
  estimateTokens,
  formatWhen,
  jsonSize,
  readNumber,
  readString,
} from "@/lib/agent/shape";
import { AGENT_TOOLS, toolDefinitions } from "@/lib/agent/tools";
import {
  ChatCancelledError,
  isRetryableChatError,
  requestChatReply,
  type ChatMessage,
  type ChatReply,
  type ChatRequestOptions,
  type ChatTurn,
} from "@/lib/aiChat";
import { activeProvider, type AiConfig } from "@/lib/aiConfig";
import { errorMessage } from "@/lib/errors";
import { stripCitationMarkers } from "@/lib/format";
import { preloadCache } from "@/lib/preloadCache";
import type {
  ActionProposal,
  AgentStep,
  AgentUsage,
  ConfirmationResult,
} from "@/types/aiChat";
import type { BatteryReport } from "@/types/battery";
import type { LogsSnapshot } from "@/types/logs";
import type { PowerSnapshot } from "@/types/power";
import type { ProcessListSample, ProcessSample } from "@/types/processes";
import type { ResourceSample } from "@/types/resources";
import type { ServiceListSnapshot } from "@/types/services";

const MAX_ROUNDS = 8;
const MAX_TOOL_CALLS = 12;
const MAX_ACTIONS_PER_RUN = 3;
const MAX_INPUT_TOKENS = 24_000;
const MAX_HISTORY_TOKENS = 6_000;
const MAX_ROUND_DIGEST_CHARS = 6_000;
const TOOL_TIMEOUT_MS = 30_000;
const LOGS_PRELOAD_TTL_MS = 60_000;
const BATTERY_REPORT_TTL_MS = 5 * 60_000;
const MAX_PROVIDER_ATTEMPTS = 3;
const PROVIDER_RETRY_BASE_MS = 1_500;
const MAX_TOOL_ATTEMPTS = 2;
const TOOL_RETRY_DELAY_MS = 500;
const MAX_EMPTY_REPLY_REPAIRS = 1;

function buildContextSnapshot(screen: string): AgentSnapshot {
  const last = (preloadCache.resourceSamples ?? []).at(-1) ?? null;

  return {
    screen,
    time: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
    sampledAt: last ? formatWhen(last.sampledAt) : null,
    cpu: last?.cpuBrand ?? null,
    memoryGb: last?.memoryTotal ? Math.round(last.memoryTotal / 1024 ** 3) : null,
    uptimeSeconds: last?.uptime ?? null,
  };
}

function createToolContext({
  onConfirm,
  autoApprove,
  signal,
  runId,
}: {
  onConfirm: (proposal: ActionProposal) => Promise<ConfirmationResult>;
  autoApprove: boolean;
  signal: AbortSignal;
  runId: string;
}): ToolContext {
  const cache = createCache();
  const evidence = new Map<string, unknown>();

  return {
    evidence,
    redact: true,
    requestConfirmation: onConfirm,
    autoApprove,
    signal,
    runId,
    logs: async (maxAgeMs = LOGS_PRELOAD_TTL_MS) => {
      const preloaded = preloadCache.logsSnapshot;
      if (preloaded && Date.now() - preloaded.capturedAt <= maxAgeMs) {
        return { value: preloaded, cached: true, at: preloaded.capturedAt };
      }
      return cached(cache, "logs", maxAgeMs, () => invoke<LogsSnapshot>("logs_snapshot"));
    },
    batteryReport: () =>
      cached(cache, "battery-report", BATTERY_REPORT_TTL_MS, () =>
        invoke<BatteryReport>("battery_report"),
      ),
    services: () =>
      cached(cache, "services", 15_000, () => invoke<ServiceListSnapshot>("list_services")),
    processes: () =>
      cached(cache, "processes", 5_000, async () => {
        const processes = await invoke<ProcessSample[]>("get_processes");
        return { sampledAt: Date.now(), processes } satisfies ProcessListSample;
      }),
    power: () =>
      cached(cache, "power", 60_000, () => invoke<PowerSnapshot>("power_history")),
    resourceHistory: () =>
      cached(cache, "resources", 5_000, () => invoke<ResourceSample[]>("resource_history")),
  };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseArguments(raw: string): unknown {
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new TypeError("The model sent invalid tool arguments.");
  }
}

function trimHistory(history: ChatTurn[]): ChatMessage[] {
  const messages: ChatMessage[] = history.map((turn) =>
    turn.role === "user"
      ? { role: "user", content: turn.content }
      : { role: "assistant", content: turn.content },
  );

  while (messages.length > 1 && estimateTokens(messages) > MAX_HISTORY_TOKENS) {
    messages.shift();
  }

  while (messages.length > 0 && messages[0].role === "assistant") {
    messages.shift();
  }

  return messages;
}

function sumTokens(left: number | null, right: number | null): number | null {
  if (left === null && right === null) {
    return null;
  }
  return (left ?? 0) + (right ?? 0);
}

function addUsage(total: AgentUsage, reply: ChatReply): AgentUsage {
  return {
    promptTokens: sumTokens(total.promptTokens, reply.promptTokens),
    completionTokens: sumTokens(total.completionTokens, reply.completionTokens),
    totalTokens: sumTokens(total.totalTokens, reply.tokens),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label} timed out.`)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isToolRejection(error: unknown): boolean {
  const message = errorMessage(error);
  // A tool-related rejection is usually a 400 or 422. Retry once without
  // tools; if the retry also fails, the original error is the useful one.
  const status = /returned (?:HTTP )?(\d{3})\b/i.exec(message)?.[1];
  return status === "400" || status === "422";
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ChatCancelledError());
      return;
    }

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new ChatCancelledError());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Retries transient provider failures with a short backoff. Cancellation wins
 * over a retry, and permanent failures such as a bad key are thrown at once.
 */
async function requestWithRetry(
  config: AiConfig,
  conversation: ChatMessage[],
  options: ChatRequestOptions,
): Promise<ChatReply> {
  const signal = options.signal;
  if (!signal) {
    throw new TypeError("A provider request needs an abort signal.");
  }

  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_PROVIDER_ATTEMPTS; attempt += 1) {
    if (signal.aborted) {
      throw new ChatCancelledError();
    }

    try {
      // oxlint-disable-next-line no-await-in-loop -- retries depend on the last failure
      return await requestChatReply(config, conversation, options);
    } catch (error) {
      lastError = error;
      if (error instanceof ChatCancelledError) {
        throw error;
      }
      if (attempt >= MAX_PROVIDER_ATTEMPTS - 1 || !isRetryableChatError(error)) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- backoff depends on the attempt
      await sleep(PROVIDER_RETRY_BASE_MS * 2 ** attempt, signal);
    }
  }

  throw lastError ?? new Error("The AI provider returned no reply.");
}

/**
 * Read probes can fail on a transient WMI, PowerShell, or RPC error. Retry one
 * time. Validation errors and every action tool are never retried: an action
 * needs a new proposal and a new approval.
 */
function isRetryableToolError(tool: AgentTool, error: unknown): boolean {
  if (
    tool.kind === "action" ||
    error instanceof TypeError ||
    error instanceof ChatCancelledError
  ) {
    return false;
  }

  const message = errorMessage(error);
  if (/access is denied|not allowed|permission denied/i.test(message)) {
    return false;
  }

  return /timed out|timeout|temporar|unavailable|try again|WMI|PowerShell|RPC|ECONN|network|busy|not responding|0x8007|could not read|could not open|task failed/i.test(
    message,
  );
}

/**
 * Keeps the conversation small. The last two tool digests stay verbatim; older
 * ones compact to a summary plus evidence id. The message ids stay intact so
 * the provider still sees a valid tool-call chain.
 */
function compactToolMessages(messages: ChatMessage[]) {
  const indexes = messages.flatMap((message, index) =>
    message.role === "tool" ? [index] : [],
  );

  for (const index of indexes.slice(0, Math.max(0, indexes.length - 2))) {
    const message = messages[index];
    if (message.role !== "tool" || message.content.startsWith('{"compact":true')) {
      continue;
    }

    const parsed = asRecord(safeJson(message.content));
    messages[index] = {
      role: "tool",
      tool_call_id: message.tool_call_id,
      content: JSON.stringify({
        compact: true,
        step: readNumber(parsed.step),
        evidenceId: readString(parsed.evidenceId),
        summary: readString(parsed.summary) ?? "Earlier result",
        ...(parsed.skipped === true ? { skipped: true } : {}),
        error: readString(parsed.error),
        note: "Use read_evidence for detail.",
      }),
    };
  }
}

export async function runAgent({
  config,
  history,
  question,
  screen,
  autoApprove,
  signal,
  onStep,
  onConfirm,
}: {
  config: AiConfig;
  history: ChatTurn[];
  question: string;
  screen: string;
  autoApprove: boolean;
  signal: AbortSignal;
  onStep: (step: AgentStep) => void;
  onConfirm: (proposal: ActionProposal) => Promise<ConfirmationResult>;
}): Promise<AgentRunResult> {
  const settings = activeProvider(config);
  const model = settings.models.find((item) => item.id === settings.model);
  const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const ctx = createToolContext({ onConfirm, autoApprove, signal, runId });
  const tools = toolDefinitions(AGENT_TOOLS);
  const toolTokens = estimateTokens(tools);

  let toolsEnabled = model?.supportsTools !== false;
  let notice = toolsEnabled
    ? null
    : "No tool access with this model. The answer uses only the conversation and snapshot.";
  let partial = false;
  let toolCalls = 0;
  let actions = 0;
  let emptyReplyRepairs = 0;
  const failedCalls = new Map<string, number>();
  let steps: AgentStep[] = [];
  let usage: AgentUsage = {
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
  };

  const conversation: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(buildContextSnapshot(screen)) },
    ...trimHistory(history),
    { role: "user", content: question },
  ];

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    if (signal.aborted) {
      throw new ChatCancelledError();
    }

    if (estimateTokens(conversation) + toolTokens > MAX_INPUT_TOKENS) {
      partial = true;
      notice = notice ?? "The investigation reached its context budget.";
      break;
    }

    let reply: ChatReply | null = null;
    try {
      // oxlint-disable-next-line no-await-in-loop -- each round depends on the last
      reply = await requestWithRetry(config, conversation, {
        tools: toolsEnabled ? tools : undefined,
        signal,
        sessionId: runId,
      });
    } catch (error) {
      if (toolsEnabled && isToolRejection(error)) {
        toolsEnabled = false;
        partial = true;
        notice = "No tool access with this model. The answer uses only the conversation and snapshot.";
        try {
          // oxlint-disable-next-line no-await-in-loop -- retry depends on the failure
          reply = await requestWithRetry(config, conversation, { signal, sessionId: runId });
        } catch {
          throw error;
        }
      } else {
        throw error;
      }
    }

    if (!reply) {
      throw new Error("The AI provider returned no reply.");
    }

    usage = addUsage(usage, reply);

    if (reply.toolCalls.length === 0) {
      const truncated = reply.finishReason === "length";
      const empty = !reply.content && !truncated;

      if (empty && emptyReplyRepairs < MAX_EMPTY_REPLY_REPAIRS) {
        emptyReplyRepairs += 1;
        conversation.push({
          role: "user",
          content:
            "Your last reply was empty. Answer the question now from the evidence above. If one more check is needed, call a tool.",
        });
        continue;
      }

      if (empty) {
        partial = true;
        notice = notice ?? "The provider returned an empty answer.";
      }

      return {
        content: stripCitationMarkers(
          reply.content ||
            (truncated
              ? "The model hit its output limit before writing an answer."
              : "(no response)"),
        ),
        steps,
        usage,
        partial: partial || truncated,
        notice: truncated
          ? "The answer was cut off at the output limit. Raise Max tokens or switch models in AI settings."
          : notice,
      };
    }

    if (!toolsEnabled) {
      return {
        content: stripCitationMarkers(reply.content || "This model cannot run tools."),
        steps,
        usage,
        partial: true,
        notice: notice ?? "No tool access with this model.",
      };
    }

    conversation.push({
      role: "assistant",
      content: reply.content || "",
      tool_calls: reply.toolCalls,
    });

    let roundDigestChars = 0;

    for (let callIndex = 0; callIndex < reply.toolCalls.length; callIndex += 1) {
      const call = reply.toolCalls[callIndex];

      if (signal.aborted) {
        throw new ChatCancelledError();
      }

      const toolBudgetReached = toolCalls >= MAX_TOOL_CALLS;
      const roundBudgetReached = roundDigestChars > MAX_ROUND_DIGEST_CHARS;

      if (toolBudgetReached || roundBudgetReached) {
        partial = true;
        notice =
          notice ??
          (toolBudgetReached
            ? "The investigation reached its tool budget."
            : "The investigation reached its per-round evidence budget.");
        // Every announced tool call needs a response, or the next provider
        // turn is invalid. Answer the remainder with a budget error.
        const reason = toolBudgetReached
          ? "Tool budget reached."
          : "Round evidence budget reached. Use read_evidence for detail.";
        for (const pending of reply.toolCalls.slice(callIndex)) {
          conversation.push({
            role: "tool",
            tool_call_id: pending.id,
            content: JSON.stringify({ error: reason }),
          });
        }
        break;
      }
      toolCalls += 1;

      const tool = AGENT_TOOLS.find((item) => item.name === call.function.name);
      let step: AgentStep = {
        id: call.id,
        tool: call.function.name,
        label: tool?.label ?? "Unknown tool",
        status: "running",
        startedAt: Date.now(),
        endedAt: null,
        summary: null,
        cached: false,
        error: null,
      };

      steps = upsertStep(steps, step);
      onStep(step);

      try {
        if (!tool) {
          throw new TypeError(`Unknown tool: ${call.function.name}`);
        }

        if (tool.kind === "action" && actions >= MAX_ACTIONS_PER_RUN) {
          partial = true;
          notice = notice ?? "The investigation reached its action limit.";
          throw new Error("This run has reached its action limit.");
        }
        if (tool.kind === "action") {
          actions += 1;
        }

        const args = parseArguments(call.function.arguments);
        let output: ToolResult | null = null;
        for (let attempt = 0; attempt < MAX_TOOL_ATTEMPTS; attempt += 1) {
          try {
            // oxlint-disable-next-line no-await-in-loop -- a retry depends on the last failure
            output = await withTimeout(
              tool.run(args, ctx),
              tool.timeoutMs ?? TOOL_TIMEOUT_MS,
              tool.label,
            );
            break;
          } catch (error) {
            if (error instanceof ChatCancelledError) {
              throw error;
            }
            if (attempt >= MAX_TOOL_ATTEMPTS - 1 || !isRetryableToolError(tool, error)) {
              throw error;
            }
            // oxlint-disable-next-line no-await-in-loop -- backoff depends on the attempt
            await sleep(TOOL_RETRY_DELAY_MS, signal);
          }
        }

        if (!output) {
          throw new Error(`${tool.label} returned no result.`);
        }
        ctx.evidence.set(call.id, output.evidence);

        step = {
          ...step,
          status: output.skipped ? "skipped" : "done",
          endedAt: Date.now(),
          summary: output.summary,
          cached: output.cached === true,
        };
        steps = upsertStep(steps, step);
        onStep(step);

        roundDigestChars += jsonSize(output.digest);
        conversation.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            step: toolCalls,
            evidenceId: call.id,
            summary: output.summary,
            digest: output.digest,
            ...(output.skipped ? { skipped: true } : {}),
            note: "Use read_evidence for detail.",
          }),
        });
      } catch (error) {
        if (error instanceof ChatCancelledError) {
          throw error;
        }

        const message = errorMessage(error);
        const callKey = `${call.function.name}:${call.function.arguments}`;
        const failureCount = (failedCalls.get(callKey) ?? 0) + 1;
        failedCalls.set(callKey, failureCount);

        step = {
          ...step,
          status: "failed",
          endedAt: Date.now(),
          summary: null,
          error: message,
        };
        steps = upsertStep(steps, step);
        onStep(step);

        const repair = !tool
          ? "Use only tools defined in the tool list."
          : tool.kind === "action"
            ? "Do not retry an action automatically. Report the failure."
            : failureCount > 1
              ? "This exact call already failed. Do not repeat it. Choose another tool or answer from the evidence."
              : "Correct the arguments or choose another tool. Retry once only if the failure is transient.";

        conversation.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ step: toolCalls, error: message, repair }),
        });
      }
    }

    compactToolMessages(conversation);

    if (estimateTokens(conversation) + toolTokens > MAX_INPUT_TOKENS) {
      partial = true;
      notice = notice ?? "The investigation reached its context budget.";
      break;
    }
  }

  partial = true;
  notice = notice ?? "The investigation reached its round limit.";

  try {
    const final = await requestWithRetry(
      config,
      [
        ...conversation,
        {
          role: "user",
          content:
            "The investigation reached its limit. Answer now from the evidence above. Do not request more tools.",
        },
      ],
      { signal, sessionId: runId },
    );
    usage = addUsage(usage, final);
    if (final.finishReason === "length") {
      partial = true;
      notice = "The answer was cut off at the output limit. Raise Max tokens or switch models in AI settings.";
    }

    return {
      content: stripCitationMarkers(
        final.content || "The investigation reached its limit before a final summary.",
      ),
      steps,
      usage,
      partial,
      notice,
    };
  } catch (error) {
    if (error instanceof ChatCancelledError) {
      throw error;
    }

    return {
      content: "The investigation reached its limit before a final summary.",
      steps,
      usage,
      partial: true,
      notice: notice ?? "The provider did not return a final summary.",
    };
  }
}
