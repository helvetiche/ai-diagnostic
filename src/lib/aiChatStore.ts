import type { AgentStep, AiConversation, AiMessage } from "@/types/aiChat";

const STORAGE_KEY = "loupe-ai.ai.chat.v1";
const SNAPSHOT_VERSION = 1;
const MAX_CONVERSATIONS = 50;
const MAX_MESSAGES_PER_CONVERSATION = 200;

export type PersistedChatState = {
  version: typeof SNAPSHOT_VERSION;
  activeConversationId: string | null;
  conversations: AiConversation[];
  messages: AiMessage[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sanitizeStep(value: unknown): AgentStep | null {
  if (!isRecord(value)) {
    return null;
  }

  const status = value.status;
  if (status !== "running" && status !== "done" && status !== "failed" && status !== "skipped") {
    return null;
  }

  const id = asString(value.id);
  const tool = asString(value.tool);
  const label = asString(value.label);
  if (!id || !tool || !label) {
    return null;
  }

  return {
    id,
    tool,
    label,
    status,
    startedAt: asNumber(value.startedAt),
    endedAt: asNullableNumber(value.endedAt),
    summary: asNullableString(value.summary),
    cached: value.cached === true,
    error: asNullableString(value.error),
  };
}

function sanitizeConversation(value: unknown): AiConversation | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asString(value.id);
  if (!id) {
    return null;
  }

  const createdAt = asNumber(value.createdAt, Date.now());

  return {
    id,
    title: asString(value.title, "New chat"),
    contextKey: asString(value.contextKey, "machine"),
    createdAt,
    updatedAt: asNumber(value.updatedAt, createdAt),
    archived: value.archived === true,
  };
}

function sanitizeMessage(value: unknown): AiMessage | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = asString(value.id);
  const conversationId = asString(value.conversationId);
  const role = value.role;
  if (!id || !conversationId) {
    return null;
  }
  if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
    return null;
  }

  const message: AiMessage = {
    id,
    conversationId,
    role,
    content: asString(value.content),
    model: asNullableString(value.model),
    tokens: asNullableNumber(value.tokens),
    createdAt: asNumber(value.createdAt, Date.now()),
  };

  if (Array.isArray(value.steps)) {
    const steps = value.steps
      .map(sanitizeStep)
      .filter((step): step is AgentStep => step !== null);
    if (steps.length > 0) {
      message.steps = steps;
    }
  }

  if (isRecord(value.usage)) {
    message.usage = {
      promptTokens: asNullableNumber(value.usage.promptTokens),
      completionTokens: asNullableNumber(value.usage.completionTokens),
      totalTokens: asNullableNumber(value.usage.totalTokens),
      contextTokens: asNullableNumber(value.usage.contextTokens),
      costUsd: asNullableNumber(value.usage.costUsd),
    };
  }

  if (typeof value.partial === "boolean") {
    message.partial = value.partial;
  }

  if (typeof value.notice === "string") {
    message.notice = value.notice;
  }

  return message;
}

export function loadChatState(): PersistedChatState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== SNAPSHOT_VERSION) {
      return null;
    }

    const conversations = Array.isArray(parsed.conversations)
      ? parsed.conversations
          .map(sanitizeConversation)
          .filter((conversation): conversation is AiConversation => conversation !== null)
      : [];

    if (conversations.length === 0) {
      return null;
    }

    const ids = new Set(conversations.map((conversation) => conversation.id));
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages
          .map(sanitizeMessage)
          .filter(
            (message): message is AiMessage =>
              message !== null && ids.has(message.conversationId),
          )
      : [];
    const activeId = asNullableString(parsed.activeConversationId);

    return {
      version: SNAPSHOT_VERSION,
      activeConversationId:
        activeId && ids.has(activeId) ? activeId : conversations[0].id,
      conversations,
      messages,
    };
  } catch {
    return null;
  }
}

function trimState(
  state: PersistedChatState,
  maxConversations: number,
  maxMessagesPerConversation: number,
): PersistedChatState {
  let conversations = state.conversations.slice(-maxConversations);
  const activeId = state.activeConversationId;

  if (activeId && !conversations.some((conversation) => conversation.id === activeId)) {
    const active = state.conversations.find((conversation) => conversation.id === activeId);
    if (active) {
      conversations = [active, ...conversations.slice(1)];
    }
  }

  const ids = new Set(conversations.map((conversation) => conversation.id));
  const grouped = new Map<string, AiMessage[]>();

  for (const message of state.messages) {
    if (!ids.has(message.conversationId)) {
      continue;
    }
    const list = grouped.get(message.conversationId);
    if (list) {
      list.push(message);
    } else {
      grouped.set(message.conversationId, [message]);
    }
  }

  const messages: AiMessage[] = [];
  for (const conversation of conversations) {
    const list = grouped.get(conversation.id) ?? [];
    messages.push(...list.slice(-maxMessagesPerConversation));
  }

  return {
    version: SNAPSHOT_VERSION,
    activeConversationId: conversations.some((conversation) => conversation.id === activeId)
      ? activeId
      : (conversations[0]?.id ?? null),
    conversations,
    messages,
  };
}

/**
 * Best-effort write. When WebView storage is full, the snapshot is retried with
 * progressively fewer conversations and messages. The live session is never
 * changed; only the persisted copy is reduced.
 */
export function saveChatState(state: PersistedChatState): void {
  let maxConversations = MAX_CONVERSATIONS;
  let maxMessagesPerConversation = MAX_MESSAGES_PER_CONVERSATION;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const payload = trimState(state, maxConversations, maxMessagesPerConversation);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return;
    } catch {
      maxConversations = Math.max(1, Math.ceil(maxConversations / 2));
      maxMessagesPerConversation = Math.max(10, Math.floor(maxMessagesPerConversation / 2));
    }
  }
}
