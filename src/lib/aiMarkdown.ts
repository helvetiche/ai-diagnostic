import { invoke } from "@tauri-apps/api/core";

import { stripCitationMarkers } from "@/lib/format";
import type { AiMessage } from "@/types/aiChat";

export function conversationToMarkdown(messages: AiMessage[]): string {
  const entries = messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => {
      const label = message.role === "user" ? "You" : "Loupe AI";
      const model = message.role === "assistant" && message.model ? ` · ${message.model}` : "";
      const content =
        message.role === "assistant"
          ? stripCitationMarkers(message.content)
          : message.content;
      return `## ${label}${model}\n\n${content.trim()}`;
    });

  return ["# Loupe AI conversation", "", ...entries].join("\n\n");
}

export function saveConversationMarkdown(messages: AiMessage[]): Promise<string> {
  const content = conversationToMarkdown(messages);
  return invoke<string>("save_markdown", { title: "Loupe AI conversation", content });
}
