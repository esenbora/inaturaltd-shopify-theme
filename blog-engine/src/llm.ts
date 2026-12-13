import { OpenRouterClient } from "blog-automation";

/**
 * A 1200 to 1800 word article takes the model about a minute to write, and
 * upstream aborts the write call at 45 seconds. Every JSON call (write and
 * claims) gets this limit instead.
 */
export const LLM_TIMEOUT_MS = 240_000;

/**
 * Upstream's default reply limit is about 4000 tokens, and a 1500-word draft can
 * hold 40 claims with quotes, so the claims list could be cut off mid-JSON. The
 * write call sets its own limit; every call without one gets this.
 */
export const DEFAULT_MAX_TOKENS = 8_000;

type ChatJson = OpenRouterClient["chatJSON"];

export class PatientClient extends OpenRouterClient {
  private promptTokens = 0;
  private completionTokens = 0;

  /** Tokens used since the last call, for the per-article cost line in the log. */
  takeUsage(): { prompt: number; completion: number } {
    const used = { prompt: this.promptTokens, completion: this.completionTokens };
    this.promptTokens = 0;
    this.completionTokens = 0;
    return used;
  }

  override async chatJSON<T = unknown>(
    messages: Parameters<ChatJson>[0],
    options: Parameters<ChatJson>[1] = {}
  ): Promise<{ data: T; usage?: Awaited<ReturnType<ChatJson>>["usage"] }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
    try {
      const out = await super.chatJSON<T>(messages, {
        max_tokens: DEFAULT_MAX_TOKENS,
        ...options,
        signal: controller.signal,
      });
      this.promptTokens += out.usage?.prompt_tokens ?? 0;
      this.completionTokens += out.usage?.completion_tokens ?? 0;
      return out;
    } finally {
      clearTimeout(timer);
    }
  }
}
