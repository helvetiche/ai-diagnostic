import { invoke } from "@tauri-apps/api/core";

import {
  activeProvider,
  AI_PROVIDERS,
  joinProviderUrl,
  resolveMaxTokens,
  type AiConfig,
} from "@/lib/aiConfig";
import { errorMessage } from "@/lib/errors";

export type ChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type ChatToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type ChatToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ChatReply = {
  content: string;
  /** Total tokens the provider reported for this turn, when it reports one. */
  tokens: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Provider-reported charge in USD for this turn, when reported. */
  costUsd: number | null;
  toolCalls: ChatToolCall[];
  finishReason: string | null;
};

export type ChatRequestOptions = {
  tools?: ChatToolDefinition[];
  signal?: AbortSignal;
  /** Stable id for providers that route by conversation. */
  sessionId?: string;
  /** Overrides the configured output cap for short utility requests. */
  maxTokens?: number;
};

export class ChatCancelledError extends Error {
  constructor() {
    super("AI request cancelled.");
    this.name = this.constructor.name;
  }
}

/**
 * A provider failure with enough context for the agent to decide whether a
 * retry is safe. Transient transport, rate-limit, and server errors are
 * retryable. Bad credentials, missing models, and invalid requests are not.
 */
export class ChatRequestError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "ChatRequestError";
    this.retryable = retryable;
  }
}

export function isRetryableChatError(error: unknown): boolean {
  return error instanceof ChatRequestError && error.retryable;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function isRetryableMessage(message: string): boolean {
  const status = /returned (?:HTTP )?(\d{3})\b/i.exec(message)?.[1];
  if (status) {
    return isRetryableStatus(Number(status));
  }
  return /timed out|timeout|empty reply|invalid .* response|could not reach|network|connection|reset|econn|temporar/i.test(
    message,
  );
}

const REQUEST_TIMEOUT_MS = 120_000;

type RawChatReply = {
  content?: unknown;
  tokens?: unknown;
  promptTokens?: unknown;
  completionTokens?: unknown;
  costUsd?: unknown;
  toolCalls?: unknown;
  finishReason?: unknown;
};

function readNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readContent(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }

  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part !== "object" || part === null || !("text" in part)) {
          return "";
        }
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      })
      .join("")
      .trim();
  }

  return "";
}

function readToolCalls(value: unknown): ChatToolCall[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }

    const call = item as {
      id?: unknown;
      type?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };

    if (typeof call.id !== "string" || !call.function) {
      return [];
    }

    const name = call.function.name;
    if (typeof name !== "string" || name.length === 0) {
      return [];
    }

    const rawArguments = call.function.arguments;
    const args =
      typeof rawArguments === "string"
        ? rawArguments
        : rawArguments === undefined
          ? "{}"
          : JSON.stringify(rawArguments);

    return [
      {
        id: call.id,
        type: "function" as const,
        function: { name, arguments: args },
      },
    ];
  });
}

function normalizeReply(raw: RawChatReply): ChatReply {
  const promptTokens = readNumber(raw.promptTokens);
  const completionTokens = readNumber(raw.completionTokens);
  const totalTokens =
    readNumber(raw.tokens) ??
    (promptTokens !== null || completionTokens !== null
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : null);

  return {
    content: readContent(raw.content),
    tokens: totalTokens,
    promptTokens,
    completionTokens,
    costUsd: readNumber(raw.costUsd),
    toolCalls: readToolCalls(raw.toolCalls),
    finishReason: typeof raw.finishReason === "string" ? raw.finishReason : null,
  };
}

/**
 * One provider turn.
 *
 * OpenRouter is called with browser fetch because its API allows the WebView
 * origin. OpenCode inference has no CORS headers (and rejects the preflight),
 * so those providers go through the Rust HTTP command instead. Both paths send
 * the same tool definitions and return the same normalized reply.
 */
export async function requestChatReply(
  config: AiConfig,
  messages: ChatMessage[],
  options: ChatRequestOptions = {},
): Promise<ChatReply> {
  const provider = AI_PROVIDERS[config.provider];
  const settings = activeProvider(config);
  const apiKey = settings.apiKey.trim();
  const tools = options.tools && options.tools.length > 0 ? options.tools : null;

  if (options.signal?.aborted) {
    throw new ChatCancelledError();
  }

  if (!apiKey && provider.transport === "fetch") {
    throw new Error(`Add your ${provider.label} API key in AI settings first.`);
  }

  const model = settings.models.find((item) => item.id === settings.model);
  const sendTemperature = model?.temperature !== false;
  // Auto resolves to the model's reported output cap; a pinned number is
  // clamped to the app's 512-8192 range.
  const maxTokens = options.maxTokens ?? resolveMaxTokens(config);

  if (provider.transport === "native") {
    try {
      const raw = await invoke<RawChatReply>("ai_chat", {
        url: joinProviderUrl(settings.baseUrl, provider.chatPath),
        apiKey: apiKey || null,
        model: settings.model,
        messages,
        temperature: sendTemperature ? config.temperature : null,
        maxTokens,
        sessionId: provider.needsSession
          ? `loupe-ai-${options.sessionId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`
          : null,
        provider: provider.label,
        tools,
        toolChoice: tools ? "auto" : null,
      });

      if (options.signal?.aborted) {
        throw new ChatCancelledError();
      }

      return normalizeReply(raw);
    } catch (error) {
      if (options.signal?.aborted) {
        throw new ChatCancelledError();
      }
      if (error instanceof ChatCancelledError || error instanceof ChatRequestError) {
        throw error;
      }
      const message = errorMessage(error);
      throw new ChatRequestError(message, isRetryableMessage(message));
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort);

  try {
    const response = await fetch(joinProviderUrl(settings.baseUrl, provider.chatPath), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "Loupe AI",
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        ...(sendTemperature ? { temperature: config.temperature } : {}),
        max_tokens: maxTokens,
        ...(tools ? { tools, tool_choice: "auto" } : {}),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new ChatRequestError(
        `${provider.label} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
        isRetryableStatus(response.status),
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: unknown;
          tool_calls?: unknown;
        };
        finish_reason?: unknown;
      }>;
      usage?: {
        total_tokens?: unknown;
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        cost?: unknown;
        total_cost?: unknown;
      };
    };

    if (options.signal?.aborted) {
      throw new ChatCancelledError();
    }

    const choice = payload.choices?.[0];
    return normalizeReply({
      content: choice?.message?.content,
      toolCalls: choice?.message?.tool_calls,
      finishReason: choice?.finish_reason,
      tokens: payload.usage?.total_tokens,
      promptTokens: payload.usage?.prompt_tokens,
      completionTokens: payload.usage?.completion_tokens,
      costUsd: payload.usage?.cost ?? payload.usage?.total_cost,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new ChatCancelledError();
    }
    if (error instanceof ChatCancelledError || error instanceof ChatRequestError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      if (timedOut) {
        throw new ChatRequestError("AI request timed out.", true);
      }
      throw new ChatCancelledError();
    }
    const message = errorMessage(error);
    throw new ChatRequestError(message, true);
  } finally {
    window.clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

function cleanConversationTitle(raw: string): string {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (!firstLine) {
    return "";
  }

  const clean = firstLine
    .replace(/^title\s*:\s*/i, "")
    .replace(/^[\s"'`*#]+/, "")
    .replace(/[\s"'`*.]+$/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean) {
    return "";
  }

  return clean.length > 48 ? `${clean.slice(0, 47).trimEnd()}…` : clean;
}

/**
 * Asks the configured model for a topic title after the first exchange.
 * Best effort: the caller keeps its placeholder when this throws or returns
 * an empty string.
 */
export async function generateConversationTitle(
  config: AiConfig,
  question: string,
  answer: string,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const reply = await requestChatReply(
    config,
    [
      {
        role: "system",
        content:
          "Write a short title for a Windows diagnostic conversation. Reply with only the title: sentence case, 2 to 6 words, named after the topic. No quotes, no markdown, no trailing punctuation. Do not repeat the question.",
      },
      {
        role: "user",
        content: answer.trim()
          ? `Question: ${question}\n\nAnswer excerpt:\n${answer.slice(0, 1200)}`
          : `Question: ${question}`,
      },
    ],
    { signal: options.signal, maxTokens: 1024 },
  );

  return cleanConversationTitle(reply.content);
}
