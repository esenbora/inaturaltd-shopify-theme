import { OpenRouterClient, type ChatMessage, type OpenRouterConfig } from "blog-automation";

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

/**
 * Sonnet 5.5 always reasons (OpenRouter rejects turning it off) and defaults to
 * high effort. Reasoning is billed as output and counts against max_tokens: at
 * high effort the write call spent its 12,000 tokens before the JSON ended, and
 * the draft lost its last fields.
 */
export const REASONING_EFFORT = "low";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

type ChatOptions = NonNullable<Parameters<OpenRouterClient["chat"]>[1]>;
type ChatReply = Awaited<ReturnType<OpenRouterClient["chat"]>>;
type ChatJson = OpenRouterClient["chatJSON"];

interface Completion {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: ChatReply["usage"];
}

export class PatientClient extends OpenRouterClient {
  private promptTokens = 0;
  private completionTokens = 0;
  private readonly settings: OpenRouterConfig;

  constructor(cfg: OpenRouterConfig) {
    super(cfg);
    this.settings = cfg;
  }

  /** Tokens billed since the last call, for the per-article cost line in the log. */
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
      return await super.chatJSON<T>(messages, {
        max_tokens: DEFAULT_MAX_TOKENS,
        ...options,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Upstream's request plus the reasoning effort. A reply cut off at max_tokens
   * fails here: upstream would close the broken JSON and return a draft with
   * fields missing. Every billed reply is counted, retried ones included.
   */
  override async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatReply> {
    const body = {
      model: options.model ?? this.defaultModel,
      messages,
      temperature: options.temperature ?? 0.7,
      max_tokens: options.max_tokens ?? DEFAULT_MAX_TOKENS,
      reasoning: { effort: REASONING_EFFORT },
      ...(options.response_format && { response_format: options.response_format }),
    };
    const retries = this.settings.maxRetries ?? 2;
    let lastError = new Error("OpenRouter failed");
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * attempt));
      let response: Response;
      try {
        response = await fetch(ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.settings.apiKey}`,
            "HTTP-Referer": this.settings.referer ?? "",
            "X-Title": this.settings.appTitle ?? "",
          },
          body: JSON.stringify(body),
          ...(options.signal && { signal: options.signal }),
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      if (!response.ok) {
        lastError = new Error(`OpenRouter ${response.status}: ${(await response.text()).slice(0, 500)}`);
        if (response.status === 429 || response.status >= 500) continue;
        throw lastError;
      }
      const data = (await response.json()) as Completion;
      this.promptTokens += data.usage?.prompt_tokens ?? 0;
      this.completionTokens += data.usage?.completion_tokens ?? 0;
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "length") {
        throw new Error(`OpenRouter reply was cut off at max_tokens (${body.max_tokens})`);
      }
      const content = choice?.message?.content;
      if (content) return { content, usage: data.usage };
      lastError = new Error("OpenRouter returned empty content");
    }
    throw lastError;
  }
}
