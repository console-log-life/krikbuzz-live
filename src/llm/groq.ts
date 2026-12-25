import { env } from '../config/env.js';
import { LlmUnavailableError, type LlmProvider, type LlmRequest, type LlmResult } from './types.js';

/**
 * Extra token budget handed to a reasoning model.
 *
 * Groq's gpt-oss models spend tokens thinking before they answer, and the
 * thinking comes out of the same `max_tokens` the answer does. Asked for the
 * 110 tokens a commentary line needs, the model spent all 110 reasoning and
 * returned an empty `content` with `finish_reason: "length"` — the
 * "Groq returned an empty completion" every commentary call used to hit. The
 * headroom is only ever spent on reasoning, so a model that does not think
 * costs no more than before. 250 was not enough: a line came back cut off
 * mid-sentence when the thinking ran long, so there is room for both.
 */
const REASONING_HEADROOM_TOKENS = 400;

/**
 * An OpenAI-compatible `/chat/completions` endpoint: Groq, Gemini (through its
 * OpenAI-compatible endpoint) or OpenRouter, chosen with `LLM_PROVIDER`. The
 * wire format is identical; only the base URL, key and model name differ.
 */
export class GroqProvider implements LlmProvider {
  readonly name = env.llmProvider;

  constructor(
    private readonly apiKey: string = env.llmApiKey,
    private readonly model: string = env.llmModel,
    private readonly baseUrl: string = env.llmBaseUrl,
  ) {}

  isConfigured(): boolean {
    return this.apiKey.trim().length > 0;
  }

  /**
   * True for a model that reasons before it answers. Such a model needs the
   * token headroom above and the smallest reasoning setting it offers: this app
   * wants one short grounded sentence within two seconds, not deliberation.
   */
  private get reasons(): boolean {
    return /gpt-oss/i.test(this.model);
  }

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!this.isConfigured()) {
      throw new LlmUnavailableError(`No API key for provider ${this.name}.`);
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs ?? env.llmTimeoutMs);

    const maxTokens = request.maxTokens ?? 220;

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.4,
          max_tokens: this.reasons ? maxTokens + REASONING_HEADROOM_TOKENS : maxTokens,
          ...(this.reasons ? { reasoning_effort: 'low' } : {}),
          ...(request.json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new LlmUnavailableError(`${this.name} responded ${response.status}: ${body.slice(0, 200)}`);
      }

      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      if (!text.trim()) throw new LlmUnavailableError(`${this.name} returned an empty completion.`);

      return { text, provider: this.name, model: this.model, latencyMs: Date.now() - startedAt };
    } catch (err) {
      if (err instanceof LlmUnavailableError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new LlmUnavailableError(`${this.name} call timed out.`);
      }
      throw new LlmUnavailableError(`${this.name} call failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timeout);
    }
  }
}
