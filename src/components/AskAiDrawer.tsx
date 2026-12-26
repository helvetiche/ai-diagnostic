import {
  ArrowRightIcon,
  CaretDownIcon,
  ChatCircleDotsIcon,
  ChatCircleTextIcon,
  CheckIcon,
  DownloadSimpleIcon,
  GearIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  SquaresFourIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import {
  ACTION_CONFIRM_TIMEOUT_MS,
  ActionConfirmation,
} from "@/components/agent/ActionConfirmation";
import { StepTrace } from "@/components/agent/StepTrace";
import BorderGlow from "@/components/BorderGlow";
import { MarkdownText } from "@/components/MarkdownText";
import { SessionDrawer } from "@/components/SessionDrawer";
import { Button } from "@/components/primitives/Button";
import { MAX_INPUT_TOKENS, runAgent } from "@/lib/agent/run";
import { upsertStep } from "@/lib/agent/steps";
import {
  ChatCancelledError,
  generateConversationTitle,
  type ChatTurn,
} from "@/lib/aiChat";
import {
  loadChatState,
  saveChatState,
  type PersistedChatState,
} from "@/lib/aiChatStore";
import { saveConversationMarkdown } from "@/lib/aiMarkdown";
import { errorMessage } from "@/lib/errors";
import { stripCitationMarkers } from "@/lib/format";
import {
  activeProvider,
  AI_PROVIDERS,
  updateActiveProvider,
  useAiConfig,
  type AiConfig,
  type AiModel,
} from "@/lib/aiConfig";
import { cn } from "@/lib/utils";
import type {
  ActionProposal,
  AgentStep,
  AiConversation,
  AiMessage,
  ConfirmationResult,
} from "@/types/aiChat";

const SUGGESTIONS = [
  "What is my battery health?",
  "What are the specs of this PC?",
  "Is anything suspicious in my services?",
  "Review my recent logs",
  "Clear the temp files on this PC",
] as const;

const MAX_VISIBLE_TABS = 3;
const MESSAGE_PAGE_EXCHANGES = 5;
const NEW_CONVERSATION_TITLE = "New chat";
const TITLE_REQUEST_TIMEOUT_MS = 30_000;

function sliceLastExchanges(messages: AiMessage[], exchanges: number): AiMessage[] {
  let seen = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role !== "user") {
      continue;
    }

    seen += 1;
    if (seen >= exchanges) {
      return messages.slice(index);
    }
  }

  return messages;
}

type MessageSetter = (
  update: SetStateAction<AiMessage[]>,
  targetConversationId?: string | null,
) => void;
type ConversationSetter = Dispatch<SetStateAction<AiConversation[]>>;
type NullableStringSetter = Dispatch<SetStateAction<string | null>>;
type BooleanSetter = Dispatch<SetStateAction<boolean>>;

function formatMessageTime(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatTokenCount(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}m`;
  }
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

function formatUsd(value: number | null): string {
  if (value === null) {
    return "—";
  }
  if (value > 0 && value < 0.000001) {
    return "<$0.000001";
  }
  return USD_FORMATTER.format(Math.max(0, value));
}

const ChatMessageRow = memo(function ChatMessageRow({ message }: { message: AiMessage }) {
  const tokens = message.usage?.totalTokens ?? message.tokens;
  const promptTokens = message.usage?.promptTokens;
  const completionTokens = message.usage?.completionTokens;
  const costUsd = message.usage?.costUsd ?? null;
  const tokenDetail =
    typeof promptTokens === "number" && typeof completionTokens === "number"
      ? ` (${formatTokenCount(promptTokens)} in / ${formatTokenCount(completionTokens)} out)`
      : "";
  const costDetail = costUsd !== null ? ` · ${formatUsd(costUsd)}` : "";

  return (
    <div
      className={cn(
        "flex w-full flex-col gap-1",
        message.role === "user" ? "items-end" : "items-start",
      )}
    >
      {message.role === "assistant" && message.steps && message.steps.length > 0 ? (
        <StepTrace steps={message.steps} />
      ) : null}

      <div
        className={cn(
          "max-w-[85%] px-3 py-2 text-[12px] leading-5 break-words",
          message.role === "user"
            ? "bg-primary text-primary-foreground"
            : "font-sans text-foreground",
        )}
      >
        {message.role === "assistant" ? (
          <MarkdownText text={stripCitationMarkers(message.content)} />
        ) : (
          <span className="font-sans whitespace-pre-wrap">{message.content}</span>
        )}
      </div>

      {message.notice ? (
        <p className="max-w-[85%] font-mono text-[9px] leading-4 break-words text-warning">
          {message.notice}
        </p>
      ) : null}

      <span className="font-mono text-[9px] text-muted-foreground tabular-nums">
        {formatMessageTime(message.createdAt)}
        {message.role === "assistant"
          ? ` · ${typeof tokens === "number" ? tokens.toLocaleString() : "—"} tokens${tokenDetail}${costDetail}`
          : ""}
        {message.partial ? " · partial" : ""}
      </span>
    </div>
  );
});

async function saveConversationMessages(
  messages: AiMessage[],
  setSaveStatus: NullableStringSetter,
) {
  if (messages.length === 0) {
    return;
  }
  try {
    const path = await saveConversationMarkdown(messages);
    setSaveStatus(`Saved to ${path}`);
  } catch (cause) {
    setSaveStatus(errorMessage(cause));
  }
}

const LOCAL_CONTEXT_KEY = "machine";

function makeLocalConversation(): AiConversation {
  const now = Date.now();
  return {
    id: `local-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: NEW_CONVERSATION_TITLE,
    contextKey: LOCAL_CONTEXT_KEY,
    createdAt: now,
    updatedAt: now,
    archived: false,
  };
}

/**
 * Conversation state hydrates from local storage and writes back on change.
 * The agent's read-only probes still go through Tauri commands.
 */
function useConversationState() {
  const [snapshot] = useState(loadChatState);
  const [conversations, setConversations] = useState<AiConversation[]>(() => {
    const saved = snapshot?.conversations ?? [];
    return saved.length > 0 ? saved : [makeLocalConversation()];
  });
  const [conversationId, setConversationId] = useState<string | null>(() => {
    const savedId = snapshot?.activeConversationId ?? null;
    if (savedId && conversations.some((conversation) => conversation.id === savedId)) {
      return savedId;
    }
    return conversations[0]?.id ?? null;
  });
  const conversationIdRef = useRef<string | null>(conversationId);
  const pendingSaveRef = useRef<PersistedChatState | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const [allMessages, setAllMessages] = useState<AiMessage[]>(() => {
    const ids = new Set(conversations.map((conversation) => conversation.id));
    return (snapshot?.messages ?? []).filter((message) => ids.has(message.conversationId));
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const messages = useMemo(
    () => allMessages.filter((message) => message.conversationId === conversationId),
    [allMessages, conversationId],
  );

  useEffect(() => {
    pendingSaveRef.current = {
      version: 1,
      activeConversationId: conversationId,
      conversations,
      messages: allMessages,
    };

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    // A full snapshot is a few MB with many conversations. Persist after the
    // UI settles instead of serializing on every streamed message.
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      if (pendingSaveRef.current) {
        saveChatState(pendingSaveRef.current);
      }
    }, 300);
  }, [conversationId, conversations, allMessages]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingSaveRef.current) {
        saveChatState(pendingSaveRef.current);
        pendingSaveRef.current = null;
      }
    };
  }, []);

  function setActiveConversationId(id: string | null) {
    conversationIdRef.current = id;
    setConversationId(id);
  }

  function getActiveConversationId() {
    return conversationIdRef.current;
  }

  function setMessages(
    update: SetStateAction<AiMessage[]>,
    targetId: string | null = conversationIdRef.current,
  ) {
    setAllMessages(update);
    if (targetId) {
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.id === targetId ? { ...conversation, updatedAt: Date.now() } : conversation,
        ),
      );
    }
  }

  function activateConversation(id: string) {
    setActiveConversationId(id);
    setError(null);
    setSaveStatus(null);
  }

  function newConversation() {
    const existing = conversations.find(
      (conversation) => conversation.title === NEW_CONVERSATION_TITLE,
    );
    if (existing) {
      setConversations((prev) => [
        ...prev.filter((conversation) => conversation.id === existing.id),
        ...prev.filter((conversation) => conversation.id !== existing.id),
      ]);
      setActiveConversationId(existing.id);
      setError(null);
      setSaveStatus(null);
      return existing;
    }

    const conv = makeLocalConversation();
    setConversations((prev) => [conv, ...prev]);
    setActiveConversationId(conv.id);
    setError(null);
    setSaveStatus(null);
    return conv;
  }

  function deleteConversation(id: string) {
    const remaining = conversations.filter((conversation) => conversation.id !== id);
    setConversations(remaining);
    setAllMessages((prev) => prev.filter((message) => message.conversationId !== id));
    if (id === conversationId) {
      if (remaining.length > 0) {
        activateConversation(remaining[0].id);
      } else {
        newConversation();
      }
    }
  }

  async function saveMarkdown() {
    await saveConversationMessages(messages, setSaveStatus);
  }

  return {
    conversations,
    conversationId,
    messages,
    sending,
    error,
    saveStatus,
    sessionsOpen,
    setConversations,
    setMessages,
    setError,
    setSending,
    setSessionsOpen,
    activateConversation,
    newConversation,
    deleteConversation,
    saveMarkdown,
    getActiveConversationId,
  };
}

function useAgentRun({
  config,
  conversations,
  messages,
  sending,
  screen,
  getActiveConversationId,
  setConversations,
  setMessages,
  setError,
  setSending,
  newConversation,
}: {
  config: AiConfig;
  conversations: AiConversation[];
  messages: AiMessage[];
  sending: boolean;
  screen: string;
  getActiveConversationId: () => string | null;
  setConversations: ConversationSetter;
  setMessages: MessageSetter;
  setError: NullableStringSetter;
  setSending: BooleanSetter;
  newConversation: () => AiConversation;
}) {
  const [query, setQuery] = useState("");
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const [liveVersion, setLiveVersion] = useState(0);
  const [pendingAction, setPendingAction] = useState<ActionProposal | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const runTokenRef = useRef(0);
  const titleRequestsRef = useRef<Set<string>>(new Set());
  const pendingActionRef = useRef<{
    resolve: (result: ConfirmationResult) => void;
    timer: number;
  } | null>(null);

  const settlePendingAction = useCallback((result: ConfirmationResult) => {
    const pending = pendingActionRef.current;
    if (!pending) {
      return;
    }

    window.clearTimeout(pending.timer);
    pendingActionRef.current = null;
    setPendingAction(null);
    pending.resolve(result);
  }, []);

  function requestConfirmation(
    proposal: ActionProposal,
    autoApprove: boolean,
    options?: { requireManual?: boolean },
  ): Promise<ConfirmationResult> {
    return new Promise<ConfirmationResult>((resolve) => {
      // After Stop the ref is null; a proposal that arrives late must never
      // show a card for a run that no longer exists.
      if (!abortRef.current || abortRef.current.signal.aborted) {
        resolve({ approved: false, reason: "cancelled" });
        return;
      }
      // A tool can still force the card with requireManual or requiresApproval.
      // Otherwise auto mode covers every reviewed action, including commands.
      if (
        autoApprove &&
        options?.requireManual !== true &&
        proposal.requiresApproval !== true
      ) {
        resolve({ approved: true, reason: "approved" });
        return;
      }
      if (pendingActionRef.current) {
        resolve({ approved: false, reason: "cancelled" });
        return;
      }

      const timer = window.setTimeout(() => {
        pendingActionRef.current = null;
        setPendingAction(null);
        resolve({ approved: false, reason: "timeout" });
      }, ACTION_CONFIRM_TIMEOUT_MS);

      pendingActionRef.current = { resolve, timer };
      setPendingAction(proposal);
    });
  }

  function approveAction() {
    settlePendingAction({ approved: true, reason: "approved" });
  }

  function denyAction() {
    settlePendingAction({ approved: false, reason: "denied" });
  }

  const stop = useCallback(() => {
    runningRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    settlePendingAction({ approved: false, reason: "cancelled" });
    setSending(false);
    setLiveSteps([]);
  }, [settlePendingAction, setSending]);

  function clearLiveSteps() {
    setLiveSteps([]);
  }

  async function generateTitle(conversationId: string, question: string, answer: string) {
    if (titleRequestsRef.current.has(conversationId)) {
      return;
    }

    titleRequestsRef.current.add(conversationId);

    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), TITLE_REQUEST_TIMEOUT_MS);

        try {
          const title = await generateConversationTitle(config, question, answer, {
            signal: controller.signal,
          });
          if (title) {
            setConversations((prev) =>
              prev.map((conversation) =>
                conversation.id === conversationId &&
                conversation.title === NEW_CONVERSATION_TITLE
                  ? { ...conversation, title, updatedAt: Date.now() }
                  : conversation,
              ),
            );
            return;
          }
        } catch {
          // Retry once below. Titles are best effort.
        } finally {
          window.clearTimeout(timer);
        }

        if (attempt === 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 1_200));
        }
      }
    } finally {
      titleRequestsRef.current.delete(conversationId);
    }
  }

  async function handleSubmit(
    event?: FormEvent<HTMLFormElement>,
    options?: { prompt?: string; newChat?: boolean },
  ) {
    event?.preventDefault();
    const text = (options?.prompt ?? query).trim();
    if (!text || sending || runningRef.current) {
      return;
    }

    const runToken = runTokenRef.current + 1;
    runTokenRef.current = runToken;
    runningRef.current = true;
    setQuery("");
    setError(null);
    setSending(true);
    setLiveSteps([]);
    setLiveVersion(0);
    settlePendingAction({ approved: false, reason: "cancelled" });

    const startedConversation = options?.newChat ? newConversation() : null;
    const targetConversationId = startedConversation?.id ?? getActiveConversationId();

    const userMessage: AiMessage = {
      id: `local-${Date.now()}-u`,
      conversationId: targetConversationId ?? "local",
      role: "user",
      content: text,
      model: null,
      tokens: null,
      createdAt: Date.now(),
    };
    setMessages((prev) => [...prev, userMessage], userMessage.conversationId);

    const history: ChatTurn[] = options?.newChat
      ? []
      : messages
          .slice(-20)
          .filter((message) => message.role === "user" || message.role === "assistant")
          .map((message) => ({
            role: message.role as ChatTurn["role"],
            content:
              message.role === "assistant"
                ? stripCitationMarkers(message.content)
                : message.content,
          }));

    const requestedModel = activeProvider(config).model;
    const autoApprove = config.autoApprove;
    const targetConversation =
      startedConversation ??
      conversations.find((item) => item.id === targetConversationId);
    const needsTitle =
      targetConversation !== undefined && targetConversation.title === NEW_CONVERSATION_TITLE;
    const firstQuestion = options?.newChat
      ? text
      : (messages.find((message) => message.role === "user")?.content ?? text);

    const controller = new AbortController();
    abortRef.current = controller;
    let steps: AgentStep[] = [];

    try {
      const result = await runAgent({
        config,
        history,
        question: text,
        screen,
        autoApprove,
        signal: controller.signal,
        onStep: (step) => {
          if (
            runTokenRef.current !== runToken ||
            getActiveConversationId() !== targetConversationId
          ) {
            return;
          }
          steps = upsertStep(steps, step);
          setLiveSteps(steps);
          setLiveVersion((value) => value + 1);
        },
        onConfirm: (proposal, options) =>
          requestConfirmation(proposal, autoApprove, options),
      });

      if (runTokenRef.current !== runToken) {
        return;
      }

      const assistantMessage: AiMessage = {
        id: `local-${Date.now()}-a`,
        conversationId: targetConversationId ?? "local",
        role: "assistant",
        content: result.content || "(no response)",
        model: requestedModel,
        tokens: result.usage.totalTokens,
        createdAt: Date.now(),
        steps: result.steps,
        usage: result.usage,
        partial: result.partial,
        notice: result.notice,
      };
      // The answer belongs to the conversation that asked. Switching tabs
      // stops the live trace; it must not drop the completed answer.
      setMessages((prev) => [...prev, assistantMessage], targetConversationId);
      if (getActiveConversationId() === targetConversationId) {
        setLiveSteps([]);
      }

      if (needsTitle && targetConversationId) {
        void generateTitle(targetConversationId, firstQuestion, result.content);
      }
    } catch (err) {
      if (runTokenRef.current !== runToken) {
        return;
      }

      const stillActive = getActiveConversationId() === targetConversationId;
      const messageText = errorMessage(err);

      if (err instanceof ChatCancelledError) {
        const stoppedSteps = steps.map((step) =>
          step.status === "running"
            ? {
                ...step,
                status: "failed" as const,
                endedAt: Date.now(),
                summary: null,
                error: "Stopped",
              }
            : step,
        );

        setMessages(
          (prev) => [
            ...prev,
            {
              id: `local-${Date.now()}-stopped`,
              conversationId: targetConversationId ?? "local",
              role: "assistant",
              content:
                stoppedSteps.length > 0
                  ? "Stopped before a summary. The completed steps are above."
                  : "Stopped before the investigation started.",
              model: requestedModel,
              tokens: null,
              createdAt: Date.now(),
              steps: stoppedSteps,
              partial: true,
              notice: "Stopped by the technician.",
            },
          ],
          targetConversationId,
        );
        if (stillActive) {
          setLiveSteps([]);
        }
        return;
      }

      if (stillActive) {
        setLiveSteps([]);
        setError(messageText);
        setQuery(text);
        setMessages((prev) => prev.filter((message) => message.id !== userMessage.id));
      } else {
        // Keep the question and the failure with the conversation that asked.
        setMessages(
          (prev) => [
            ...prev,
            {
              id: `local-${Date.now()}-error`,
              conversationId: targetConversationId ?? "local",
              role: "assistant",
              content: "The investigation failed before an answer.",
              model: requestedModel,
              tokens: null,
              createdAt: Date.now(),
              partial: true,
              notice: messageText,
            },
          ],
          targetConversationId,
        );
      }
    } finally {
      if (runTokenRef.current === runToken) {
        settlePendingAction({ approved: false, reason: "cancelled" });
        runningRef.current = false;
        abortRef.current = null;
        setSending(false);
      }
    }
  }

  return {
    query,
    setQuery,
    handleSubmit,
    liveSteps,
    liveVersion,
    pendingAction,
    approveAction,
    denyAction,
    stop,
    clearLiveSteps,
  };
}

function useEscapeDismiss({
  active,
  modelOpen,
  tokenOpen,
  sessionsOpen,
  deleteOpen,
  onClose,
  onCloseModels,
  onCloseTokens,
  onCloseSessions,
  onCloseDelete,
}: {
  active: boolean;
  modelOpen: boolean;
  tokenOpen: boolean;
  sessionsOpen: boolean;
  deleteOpen: boolean;
  onClose: () => void;
  onCloseModels: () => void;
  onCloseTokens: () => void;
  onCloseSessions: () => void;
  onCloseDelete: () => void;
}) {
  useEffect(() => {
    if (!active) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      if (deleteOpen) {
        onCloseDelete();
        return;
      }
      if (tokenOpen) {
        onCloseTokens();
        return;
      }
      if (modelOpen) {
        onCloseModels();
        return;
      }
      if (sessionsOpen) {
        onCloseSessions();
        return;
      }
      onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    active,
    modelOpen,
    tokenOpen,
    sessionsOpen,
    deleteOpen,
    onClose,
    onCloseModels,
    onCloseTokens,
    onCloseSessions,
    onCloseDelete,
  ]);
}

function useAutoScroll(
  listRef: RefObject<HTMLDivElement | null>,
  messages: AiMessage[],
  sending: boolean,
  tick: number,
) {
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) {
        return;
      }
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 120;
      if (nearBottom) {
        list.scrollTop = list.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [listRef, messages, sending, tick]);
}

function SessionTabs({
  conversations,
  activeId,
  hiddenCount,
  onSelect,
  onDelete,
  onShowAll,
  onNew,
}: {
  conversations: AiConversation[];
  activeId: string | null;
  hiddenCount: number;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onShowAll: () => void;
  onNew: () => void;
}) {
  return (
    <div className="relative z-10 flex min-w-0 flex-1 items-end gap-1 overflow-x-auto">
      {conversations.map((conversation) => {
        const isActive = conversation.id === activeId;
        return (
          <div
            key={conversation.id}
            className={cn(
              "group relative flex h-8 shrink-0 items-center border font-mono text-[10px] transition-colors duration-[120ms] ease-soft",
              isActive
                ? "border-border border-b-0 bg-surface text-foreground"
                : "border-transparent text-muted-foreground hover:bg-surface/60 hover:text-foreground",
            )}
          >
            {isActive ? (
              <span aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-primary" />
            ) : null}
            <button
              type="button"
              onClick={() => onSelect(conversation.id)}
              aria-current={isActive ? "page" : undefined}
              className="flex h-full min-w-0 items-center gap-1.5 pr-1 pl-3"
            >
              <ChatCircleTextIcon size={11} className="shrink-0" aria-hidden="true" />
              <span className="max-w-[160px] truncate">{conversation.title}</span>
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onDelete(conversation.id);
              }}
              aria-label={`Delete ${conversation.title}`}
              title="Delete chat"
              className="flex h-full w-6 shrink-0 items-center justify-center text-muted-foreground opacity-0 transition-[opacity,color] duration-[120ms] ease-soft hover:text-critical focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <TrashIcon size={11} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {hiddenCount > 0 ? (
        <button
          type="button"
          onClick={onShowAll}
          aria-label={`Show ${hiddenCount} more sessions`}
          className="flex h-8 shrink-0 items-center gap-1.5 border border-transparent px-2 font-mono text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface/60 hover:text-foreground"
        >
          <SquaresFourIcon size={11} aria-hidden="true" />+{hiddenCount}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onNew}
        aria-label="New conversation"
        title="New conversation"
        className="flex size-8 shrink-0 items-center justify-center border border-transparent text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface/60 hover:text-foreground"
      >
        <PlusIcon size={12} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}

function DeleteChatDialog({
  conversation,
  onCancel,
  onConfirm,
}: {
  conversation: AiConversation;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = `delete-chat-${conversation.id}`;

  useEffect(() => {
    // Focus the safe choice, never the delete button.
    cancelRef.current?.focus();
  }, [conversation.id]);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-background/45 p-4 backdrop-blur-[2px]"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-sm border border-border bg-surface p-4 shadow-card"
      >
        <h2 id={titleId} className="text-[13px] leading-5 font-medium text-foreground">
          Delete chat?
        </h2>
        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
          This chat will be deleted permanently. This cannot be undone.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            ref={cancelRef}
            type="button"
            variant="ghost"
            className="h-8"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button type="button" variant="danger" className="h-8" onClick={onConfirm}>
            Yes, delete chat
          </Button>
        </div>
      </div>
    </div>
  );
}

function PanelActions({
  canSave,
  onSave,
  onClose,
}: {
  canSave: boolean;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <div className="relative z-10 flex h-8 shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={onSave}
        aria-label="Save conversation as Markdown"
        title="Save as Markdown"
        disabled={!canSave}
        className="flex size-8 items-center justify-center text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-45"
      >
        <DownloadSimpleIcon size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close Ask AI"
        className="flex size-8 items-center justify-center text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface/60 hover:text-foreground"
      >
        <XIcon size={14} weight="fill" aria-hidden="true" />
      </button>
    </div>
  );
}

function formatExactTokens(value: number | null): string {
  return value === null ? "—" : Math.max(0, Math.round(value)).toLocaleString();
}

function summarizeTokenUsage(messages: AiMessage[]) {
  let total = 0;
  let input = 0;
  let output = 0;
  let cost = 0;
  let context: number | null = null;
  let hasBreakdown = false;
  let hasCost = false;

  for (const message of messages) {
    total += message.usage?.totalTokens ?? message.tokens ?? 0;
    input += message.usage?.promptTokens ?? 0;
    output += message.usage?.completionTokens ?? 0;
    if (message.usage?.promptTokens != null || message.usage?.completionTokens != null) {
      hasBreakdown = true;
    }
    if (message.usage?.costUsd != null) {
      cost += message.usage.costUsd;
      hasCost = true;
    }
    if (message.usage?.contextTokens !== null && message.usage?.contextTokens !== undefined) {
      context = message.usage.contextTokens;
    }
  }

  return { total, input, output, context, hasBreakdown, cost, hasCost };
}

function TokenUsage({
  messages,
  open,
  setOpen,
}: {
  messages: AiMessage[];
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const summary = useMemo(() => summarizeTokenUsage(messages), [messages]);
  const context = summary.context;
  const percent =
    context === null ? 0 : Math.min(100, Math.max(0, (context / MAX_INPUT_TOKENS) * 100));
  const totalLabel = formatTokenCount(summary.total);
  const costLabel = summary.hasCost ? formatUsd(summary.cost) : "not reported";
  const details = `${formatExactTokens(summary.total)} tokens in this chat · cost ${costLabel} · last request ${formatExactTokens(
    context,
  )} of ${formatExactTokens(MAX_INPUT_TOKENS)}`;

  useEffect(() => {
    if (!open) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, setOpen]);

  return (
    <div ref={containerRef} className="relative z-10 mb-1 shrink-0">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Token usage: ${details}`}
        title={details}
        onClick={() => setOpen((value) => !value)}
        className="flex h-6 items-center gap-1.5 border border-border-subtle bg-surface/50 px-1.5 font-mono text-[9px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="tabular-nums">{totalLabel}</span>
        <span aria-hidden="true" className="h-1 w-9 overflow-hidden bg-border-subtle">
          <span
            className="block h-full bg-primary transition-[width] duration-500 ease-soft"
            style={{ width: `${percent}%` }}
          />
        </span>
        <span className="text-[8px] leading-none text-muted-foreground/70">ctx</span>
        {summary.hasCost ? (
          <span className="tabular-nums text-[8px] leading-none text-muted-foreground">
            {formatUsd(summary.cost)}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Token usage details"
          className="absolute top-[calc(100%_+_6px)] right-0 z-20 w-64 border border-border bg-surface-raised p-2.5 shadow-soft"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground">Token usage</span>
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {totalLabel}
            </span>
          </div>

          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
            <div>
              <p className="text-[9px] leading-4 text-muted-foreground">Conversation</p>
              <p className="font-mono text-[11px] tabular-nums text-foreground">
                {formatExactTokens(summary.total)}
              </p>
            </div>
            <div>
              <p className="text-[9px] leading-4 text-muted-foreground">Messages</p>
              <p className="font-mono text-[11px] tabular-nums text-foreground">
                {messages.length.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-[9px] leading-4 text-muted-foreground">Input</p>
              <p className="font-mono text-[11px] tabular-nums text-foreground">
                {formatExactTokens(summary.hasBreakdown ? summary.input : null)}
              </p>
            </div>
            <div>
              <p className="text-[9px] leading-4 text-muted-foreground">Output</p>
              <p className="font-mono text-[11px] tabular-nums text-foreground">
                {formatExactTokens(summary.hasBreakdown ? summary.output : null)}
              </p>
            </div>
          </div>

          <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-border-subtle pt-2">
            <span className="text-[9px] leading-4 text-muted-foreground">Provider cost</span>
            <span className="font-mono text-[11px] tabular-nums text-foreground">
              {summary.hasCost ? formatUsd(summary.cost) : "Not reported"}
            </span>
          </div>

          <div className="mt-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[9px] leading-4 text-muted-foreground">Context</span>
              <span className="font-mono text-[9px] tabular-nums text-foreground">
                {formatExactTokens(context)} / {formatExactTokens(MAX_INPUT_TOKENS)}
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden bg-border-subtle" aria-hidden="true">
              <div
                className="h-full bg-primary transition-[width] duration-500 ease-soft"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>

          <p className="mt-2 text-[9px] leading-4 text-muted-foreground">
            Conversation tokens are summed across provider turns. The bar is the last request
            against the app's {formatExactTokens(MAX_INPUT_TOKENS)}-token input cap. Provider
            cost is the reported USD amount across turns; missing values are not estimated, and
            billing may differ.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function AskAiHeader({
  conversations,
  activeId,
  hiddenCount,
  canSave,
  autoApprove,
  messages,
  tokenOpen,
  setTokenOpen,
  onSelect,
  onDelete,
  onShowAll,
  onSave,
  onNew,
  onClose,
}: {
  conversations: AiConversation[];
  activeId: string | null;
  hiddenCount: number;
  canSave: boolean;
  autoApprove: boolean;
  messages: AiMessage[];
  tokenOpen: boolean;
  setTokenOpen: Dispatch<SetStateAction<boolean>>;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onShowAll: () => void;
  onSave: () => void;
  onNew: () => void;
  onClose: () => void;
}) {
  return (
    <div className="relative flex items-end gap-2 bg-surface-muted px-2 pt-2">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-border"
      />
      <SessionTabs
        conversations={conversations}
        activeId={activeId}
        hiddenCount={hiddenCount}
        onSelect={onSelect}
        onDelete={onDelete}
        onShowAll={onShowAll}
        onNew={onNew}
      />
      <TokenUsage messages={messages} open={tokenOpen} setOpen={setTokenOpen} />
      {autoApprove ? (
        <span
          title="Auto mode: validated actions and reviewed commands run without approval. Blocked commands are still refused."
          className="relative z-10 mb-1 inline-flex h-6 shrink-0 items-center gap-1 border border-warning/40 bg-warning/10 px-1.5 font-mono text-[9px] tracking-wide text-warning uppercase"
        >
          <LightningIcon size={10} weight="fill" aria-hidden="true" />
          Auto
        </span>
      ) : null}
      <PanelActions canSave={canSave} onSave={onSave} onClose={onClose} />
    </div>
  );
}

function SuggestionGrid({ onPick }: { onPick: (suggestion: string) => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-8 text-center">
      <ChatCircleDotsIcon size={24} className="text-muted-foreground" aria-hidden="true" />
      <p className="text-[13px] font-medium text-foreground">New chat</p>
      <div className="grid w-full max-w-lg gap-2 sm:grid-cols-2">
        {SUGGESTIONS.map((suggestion, index) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => onPick(suggestion)}
            className="group flex items-center gap-2 border border-border bg-surface/50 px-2.5 py-2 font-mono text-[10px] leading-4 text-muted-foreground transition-colors duration-[120ms] ease-soft hover:border-primary/40 hover:bg-primary/10 hover:text-foreground"
          >
            <span className="text-[9px] text-primary/80">{String(index + 1).padStart(2, "0")}</span>
            <span className="min-w-0 flex-1 text-left">{suggestion}</span>
            <ArrowRightIcon
              size={11}
              className="shrink-0 opacity-0 transition-opacity duration-[120ms] ease-soft group-hover:opacity-100"
              aria-hidden="true"
            />
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageListFooter({
  error,
  saveStatus,
}: {
  error: string | null;
  saveStatus: string | null;
}) {
  if (!error && !saveStatus) {
    return null;
  }

  return (
    <div className="mx-auto mt-3 flex w-full max-w-[1040px] flex-col gap-1">
      {error ? (
        <p className="self-start font-mono text-[10px] break-words text-critical">{error}</p>
      ) : null}
      {saveStatus ? (
        <p className="self-start break-all font-mono text-[10px] text-success">{saveStatus}</p>
      ) : null}
    </div>
  );
}

function MessageThread({
  messages,
  hasEarlier,
  onLoadEarlier,
  sending,
  liveSteps,
  onStop,
}: {
  messages: AiMessage[];
  hasEarlier: boolean;
  onLoadEarlier: () => void;
  sending: boolean;
  liveSteps: AgentStep[];
  onStop: () => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-3">
      {hasEarlier ? (
        <button
          type="button"
          onClick={onLoadEarlier}
          className="mx-auto min-h-8 font-mono text-[9px] tracking-wide text-muted-foreground uppercase transition-colors duration-[120ms] ease-soft hover:text-foreground"
        >
          Load earlier messages
        </button>
      ) : null}
      {messages.map((m) => (
        <ChatMessageRow key={m.id} message={m} />
      ))}
      {sending || liveSteps.length > 0 ? (
        <StepTrace
          key={sending ? "live" : "done"}
          steps={liveSteps}
          running={sending}
          onStop={onStop}
        />
      ) : null}
    </div>
  );
}

function MessageList({
  listRef,
  messages,
  hasEarlier,
  onLoadEarlier,
  sending,
  liveSteps,
  error,
  saveStatus,
  onPickSuggestion,
  onStop,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  messages: AiMessage[];
  hasEarlier: boolean;
  onLoadEarlier: () => void;
  sending: boolean;
  liveSteps: AgentStep[];
  error: string | null;
  saveStatus: string | null;
  onPickSuggestion: (suggestion: string) => void;
  onStop: () => void;
}) {
  return (
    <div ref={listRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      {messages.length === 0 && !sending ? (
        <SuggestionGrid onPick={onPickSuggestion} />
      ) : (
        <MessageThread
          messages={messages}
          hasEarlier={hasEarlier}
          onLoadEarlier={onLoadEarlier}
          sending={sending}
          liveSteps={liveSteps}
          onStop={onStop}
        />
      )}
      <MessageListFooter error={error} saveStatus={saveStatus} />
    </div>
  );
}

function ModelListbox({
  config,
  setConfig,
  modelFilter,
  setModelFilter,
  filteredModels,
  inputRef,
  onClose,
  onOpenSettings,
}: {
  config: AiConfig;
  setConfig: (next: AiConfig) => void;
  modelFilter: string;
  setModelFilter: Dispatch<SetStateAction<string>>;
  filteredModels: AiModel[];
  inputRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const settings = activeProvider(config);
  const provider = AI_PROVIDERS[config.provider];

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  return (
    <div
      role="listbox"
      aria-label="AI model"
      className="absolute bottom-[calc(100%_+_6px)] left-0 z-10 w-56 bg-surface-raised p-1 shadow-soft"
    >
      <div className="flex items-center gap-1.5 px-1.5 pb-1">
        <MagnifyingGlassIcon
          size={11}
          className="shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          ref={searchRef}
          type="text"
          value={modelFilter}
          onChange={(event) => setModelFilter(event.target.value)}
          placeholder="Search models…"
          aria-label="Search models"
          className="min-w-0 flex-1 bg-transparent py-1 font-mono text-[10px] text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
      </div>

      <div className="max-h-56 overflow-y-auto overscroll-contain">
        {filteredModels.length === 0 ? (
          <p className="px-2 py-2 font-mono text-[10px] text-muted-foreground">No models found.</p>
        ) : (
          filteredModels.map((model) => (
            <button
              key={model.id}
              type="button"
              role="option"
              aria-selected={model.id === settings.model}
              onClick={() => {
                setConfig(updateActiveProvider(config, { model: model.id }));
                onClose();
                inputRef.current?.focus();
              }}
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left font-mono text-[10px] text-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface-muted"
            >
              <span className={cn("min-w-0 flex-1 truncate", model.free && "text-success")}>
                {model.name}
              </span>
              {model.supportsTools ? null : (
                <span className="shrink-0 font-mono text-[8px] text-warning">NO TOOLS</span>
              )}
              {model.free ? (
                <span className="shrink-0 font-mono text-[8px] text-success">FREE</span>
              ) : null}
              {model.id === settings.model ? (
                <CheckIcon size={11} className="shrink-0 text-primary" aria-hidden="true" />
              ) : null}
            </button>
          ))
        )}
      </div>
      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenSettings();
        }}
        className="mt-1 flex w-full items-center gap-2 px-2 py-1.5 text-left font-mono text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:bg-surface-muted hover:text-foreground"
      >
        <GearIcon size={11} className="shrink-0" aria-hidden="true" />
        Configure {provider.label}…
      </button>
    </div>
  );
}

function ModelPicker({
  config,
  setConfig,
  inputRef,
  modelOpen,
  setModelOpen,
  onOpenSettings,
  disabled = false,
}: {
  config: AiConfig;
  setConfig: (next: AiConfig) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  modelOpen: boolean;
  setModelOpen: Dispatch<SetStateAction<boolean>>;
  onOpenSettings: () => void;
  disabled?: boolean;
}) {
  const modelRef = useRef<HTMLDivElement>(null);
  const [modelFilter, setModelFilter] = useState("");
  const settings = activeProvider(config);

  const activeModel: AiModel = settings.models.find((model) => model.id === settings.model) ?? {
    id: settings.model,
    name: settings.model,
    free: settings.model.toLowerCase().includes(":free"),
    temperature: true,
    supportsTools: true,
  };
  const modelOptions = settings.models.some((model) => model.id === settings.model)
    ? settings.models
    : [...settings.models, activeModel];
  const filteredModels = modelOptions.filter((model) =>
    `${model.name} ${model.id}`.toLowerCase().includes(modelFilter.trim().toLowerCase()),
  );

  useEffect(() => {
    if (!modelOpen) {
      return;
    }
    function handlePointerDown(event: PointerEvent) {
      if (!modelRef.current?.contains(event.target as Node)) {
        setModelOpen(false);
      }
    }
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [modelOpen, setModelOpen]);

  return (
    <div ref={modelRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={modelOpen}
        disabled={disabled}
        onClick={() => {
          setModelFilter("");
          setModelOpen((value) => !value);
        }}
        className="flex items-center gap-2 bg-surface/50 px-2.5 py-1.5 font-mono text-[10px] text-foreground transition-colors duration-[120ms] ease-soft hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-45"
      >
        <span className={cn("max-w-[180px] truncate", activeModel.free && "text-success")}>
          {activeModel.name}
        </span>
        {activeModel.supportsTools ? null : (
          <span className="text-warning">NO TOOLS</span>
        )}
        <CaretDownIcon
          size={10}
          weight="bold"
          aria-hidden="true"
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-[120ms] ease-soft",
            modelOpen && "rotate-180",
          )}
        />
      </button>

      {modelOpen ? (
        <ModelListbox
          config={config}
          setConfig={setConfig}
          modelFilter={modelFilter}
          setModelFilter={setModelFilter}
          filteredModels={filteredModels}
          inputRef={inputRef}
          onClose={() => setModelOpen(false)}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
    </div>
  );
}

function ComposerForm({
  query,
  setQuery,
  sending,
  inputRef,
  modelPicker,
  onSubmit,
}: {
  query: string;
  setQuery: Dispatch<SetStateAction<string>>;
  sending: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  modelPicker: ReactNode;
  onSubmit: (event?: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="px-4 py-3">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-2">
        <div className="flex w-full items-center">{modelPicker}</div>

        <p className="font-mono text-[9px] leading-4 text-muted-foreground">
          Ask any question regarding your Windows machine.
        </p>

        <div className="flex w-full items-center gap-2">
          <BorderGlow
            backgroundColor="#120F17"
            borderRadius={0}
            glowRadius={16}
            glowIntensity={0.8}
            className="min-w-0 flex-1"
          >
            <div className="flex min-w-0 items-center gap-2 px-3">
              <MagnifyingGlassIcon
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                type="text"
                aria-label="Ask AI"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Ask about this PC, its hardware, services, or logs…"
                className="min-w-0 flex-1 bg-transparent py-2 font-mono text-[12px] text-white/90 placeholder:text-white/50 focus:outline-none"
                disabled={sending}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    onSubmit();
                  }
                }}
              />
            </div>
          </BorderGlow>

          <Button
            type="button"
            variant="primary"
            className="h-9 gap-2 px-3 font-mono text-[10px] font-semibold tracking-wide uppercase"
            disabled={sending || query.trim().length === 0}
            onClick={() => onSubmit()}
          >
            <PaperPlaneTiltIcon size={12} weight="fill" aria-hidden="true" />
            Send
          </Button>
        </div>
      </div>
    </form>
  );
}

export function AskAiDrawer({
  open,
  screen,
  onClose,
  onOpenSettings,
  keyboardActive = true,
  pendingPrompt = null,
  onPromptHandled,
  onSendingChange,
}: {
  open: boolean;
  screen: string;
  onClose: () => void;
  onOpenSettings: () => void;
  keyboardActive?: boolean;
  pendingPrompt?: { id: number; text: string | null } | null;
  onPromptHandled?: () => void;
  onSendingChange?: (sending: boolean) => void;
}) {
  const { config, setConfig } = useAiConfig();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const conversation = useConversationState();
  const loadEarlierRef = useRef(false);
  const chat = useAgentRun({
    config,
    conversations: conversation.conversations,
    messages: conversation.messages,
    sending: conversation.sending,
    screen,
    getActiveConversationId: conversation.getActiveConversationId,
    setConversations: conversation.setConversations,
    setMessages: conversation.setMessages,
    setError: conversation.setError,
    setSending: conversation.setSending,
    newConversation: conversation.newConversation,
  });
  const stopRun = chat.stop;
  const setSessionsOpen = conversation.setSessionsOpen;
  const [pagination, setPagination] = useState(() => ({
    conversationId: conversation.conversationId,
    open,
    count: MESSAGE_PAGE_EXCHANGES,
  }));

  if (!open && pagination.open) {
    // A closed panel always starts again at the latest page.
    setPagination({
      conversationId: conversation.conversationId,
      open: false,
      count: MESSAGE_PAGE_EXCHANGES,
    });
  }

  const visibleExchanges =
    pagination.conversationId === conversation.conversationId && pagination.open === open
      ? pagination.count
      : MESSAGE_PAGE_EXCHANGES;

  useEffect(() => {
    if (!open) {
      stopRun();
      setTokenOpen(false);
      setPendingDeleteId(null);
    }
  }, [open, stopRun]);

  useEffect(() => {
    onSendingChange?.(conversation.sending);
  }, [conversation.sending, onSendingChange]);

  useEffect(() => {
    return () => onSendingChange?.(false);
  }, [onSendingChange]);

  const handledPromptRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || !pendingPrompt || handledPromptRef.current === pendingPrompt.id) {
      return;
    }
    handledPromptRef.current = pendingPrompt.id;
    if (pendingPrompt.text) {
      void chat.handleSubmit(undefined, { prompt: pendingPrompt.text, newChat: true });
    } else {
      conversation.newConversation();
    }
    onPromptHandled?.();
  }, [open, pendingPrompt, onPromptHandled, chat.handleSubmit, conversation.newConversation]);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }

    const list = listRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [open, conversation.conversationId]);

  useLayoutEffect(() => {
    if (!loadEarlierRef.current) {
      return;
    }

    loadEarlierRef.current = false;
    const list = listRef.current;
    if (list) {
      list.scrollTop = 0;
    }
  }, [visibleExchanges]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  const closePanel = useCallback(() => {
    stopRun();
    setPendingDeleteId(null);
    onClose();
  }, [stopRun, onClose]);

  const closeModels = useCallback(() => setModelOpen(false), []);
  const closeSessions = useCallback(() => setSessionsOpen(false), [setSessionsOpen]);
  const closeTokens = useCallback(() => setTokenOpen(false), []);
  const closeDelete = useCallback(() => setPendingDeleteId(null), []);

  useEscapeDismiss({
    active: open && keyboardActive,
    modelOpen,
    tokenOpen,
    sessionsOpen: conversation.sessionsOpen,
    deleteOpen: pendingDeleteId !== null,
    onClose: closePanel,
    onCloseModels: closeModels,
    onCloseTokens: closeTokens,
    onCloseSessions: closeSessions,
    onCloseDelete: closeDelete,
  });
  useAutoScroll(listRef, conversation.messages, conversation.sending, chat.liveVersion);

  function pickSuggestion(suggestion: string) {
    chat.setQuery(suggestion);
    inputRef.current?.focus();
  }

  function loadEarlierMessages() {
    loadEarlierRef.current = true;
    setPagination({
      conversationId: conversation.conversationId,
      open,
      count: visibleExchanges + MESSAGE_PAGE_EXCHANGES,
    });
  }

  function confirmDeleteConversation(id: string) {
    if (id === conversation.conversationId) {
      chat.stop();
      chat.clearLiveSteps();
    }
    conversation.deleteConversation(id);
    setPendingDeleteId(null);
  }

  const visibleMessages = sliceLastExchanges(conversation.messages, visibleExchanges);
  const hasEarlierMessages = visibleMessages.length < conversation.messages.length;
  const pendingDeleteConversation = pendingDeleteId
    ? (conversation.conversations.find((item) => item.id === pendingDeleteId) ?? null)
    : null;

  if (!open) {
    return null;
  }

  const activeIndex = conversation.conversations.findIndex(
    (c) => c.id === conversation.conversationId,
  );
  let visibleConversations = conversation.conversations.slice(0, MAX_VISIBLE_TABS);
  if (activeIndex >= MAX_VISIBLE_TABS) {
    visibleConversations = [
      ...conversation.conversations.slice(0, MAX_VISIBLE_TABS - 1),
      conversation.conversations[activeIndex],
    ];
  }
  const hiddenCount = conversation.conversations.length - visibleConversations.length;

  return (
    <>
      <dialog
        id="ask-ai-panel"
        aria-label="Ask AI"
        open
        className="ask-ai-panel fixed inset-y-0 right-0 left-[var(--sidebar-width)] z-20 m-0 flex h-auto max-h-none w-auto max-w-none flex-col bg-surface p-0 text-foreground shadow-card"
      >
        <AskAiHeader
          conversations={visibleConversations}
          activeId={conversation.conversationId}
          hiddenCount={hiddenCount}
          canSave={conversation.messages.length > 0}
          autoApprove={config.autoApprove}
          messages={conversation.messages}
          tokenOpen={tokenOpen}
          setTokenOpen={setTokenOpen}
          onSelect={(id) => {
            if (id === conversation.conversationId) {
              return;
            }
            setTokenOpen(false);
            chat.stop();
            chat.clearLiveSteps();
            void conversation.activateConversation(id);
          }}
          onDelete={(id) => {
            setTokenOpen(false);
            setPendingDeleteId(id);
          }}
          onShowAll={() => {
            setTokenOpen(false);
            conversation.setSessionsOpen(true);
          }}
          onSave={() => void conversation.saveMarkdown()}
          onNew={() => {
            setTokenOpen(false);
            chat.stop();
            chat.clearLiveSteps();
            void conversation.newConversation();
          }}
          onClose={closePanel}
        />

        <MessageList
          listRef={listRef}
          messages={visibleMessages}
          hasEarlier={hasEarlierMessages}
          onLoadEarlier={loadEarlierMessages}
          sending={conversation.sending}
          liveSteps={chat.liveSteps}
          error={conversation.error}
          saveStatus={conversation.saveStatus}
          onPickSuggestion={pickSuggestion}
          onStop={chat.stop}
        />

        {chat.pendingAction ? (
          <ActionConfirmation
            proposal={chat.pendingAction}
            onApprove={chat.approveAction}
            onDeny={chat.denyAction}
          />
        ) : null}

        <ComposerForm
          query={chat.query}
          setQuery={chat.setQuery}
          sending={conversation.sending}
          inputRef={inputRef}
          modelPicker={
            <ModelPicker
              config={config}
              setConfig={setConfig}
              inputRef={inputRef}
              modelOpen={modelOpen}
              setModelOpen={setModelOpen}
              onOpenSettings={onOpenSettings}
              disabled={conversation.sending}
            />
          }
          onSubmit={chat.handleSubmit}
        />
      </dialog>

      {pendingDeleteConversation ? (
        <DeleteChatDialog
          conversation={pendingDeleteConversation}
          onCancel={closeDelete}
          onConfirm={() => confirmDeleteConversation(pendingDeleteConversation.id)}
        />
      ) : null}

      <SessionDrawer
        open={conversation.sessionsOpen}
        onClose={() => conversation.setSessionsOpen(false)}
        conversations={conversation.conversations}
        activeId={conversation.conversationId}
        onSelect={(id) => {
          if (id === conversation.conversationId) {
            return;
          }
          chat.stop();
          chat.clearLiveSteps();
          void conversation.activateConversation(id);
        }}
        onDelete={(id) => {
          if (id === conversation.conversationId) {
            chat.stop();
            chat.clearLiveSteps();
          }
          void conversation.deleteConversation(id);
        }}
      />
    </>
  );
}
