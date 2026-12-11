import { invoke } from "@tauri-apps/api/core";

import { activeProvider, AI_PROVIDERS, joinProviderUrl, type AiConfig } from "@/lib/aiConfig";

export type ChatTurn = {
  role: "user" | "assistant";
  content: string;
};

const REQUEST_TIMEOUT_MS = 120_000;

/**
 * One turn in, one complete reply out.
 *
 * OpenRouter is called with browser fetch because its API allows the WebView
 * origin. OpenCode inference has no CORS headers (and rejects the preflight),
 * so those providers go through the Rust HTTP command instead.
 */
export async function requestChatReply(
  config: AiConfig,
  messages: ChatTurn[],
  sessionId?: string,
): Promise<string> {
  const provider = AI_PROVIDERS[config.provider];
  const settings = activeProvider(config);
  const apiKey = settings.apiKey.trim();

  if (!apiKey) {
    throw new Error(`Add your ${provider.label} API key in AI settings first.`);
  }

  const model = settings.models.find((item) => item.id === settings.model);
  const sendTemperature = model?.temperature !== false;

  if (provider.transport === "native") {
    return invoke<string>("ai_chat", {
      url: joinProviderUrl(settings.baseUrl, provider.chatPath),
      apiKey,
      model: settings.model,
      messages,
      temperature: sendTemperature ? config.temperature : null,
      maxTokens: config.maxTokens,
      sessionId: provider.needsSession
        ? `wit-rcs-${sessionId ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`
        : null,
      provider: provider.label,
    });
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(joinProviderUrl(settings.baseUrl, provider.chatPath), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "WIT-RCS",
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        ...(sendTemperature ? { temperature: config.temperature } : {}),
        max_tokens: config.maxTokens,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `${provider.label} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new Error(`${provider.label} returned an empty reply.`);
    }

    return content.trim();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("AI request timed out.");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
