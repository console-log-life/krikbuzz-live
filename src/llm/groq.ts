import { env } from '../config/env.js';
import { LlmUnavailableError, type LlmProvider, type LlmRequest, type LlmResult } from './types.js';

/** Groq's OpenAI-compatible chat completions endpoint. */
export class GroqProvider implements LlmProvider {
  readonly name = 'groq';

  constructor(
    private readonly apiKey: string = env.groqApiKey,
    private readonly model: string = env.groqModel,
    private readonly baseUrl: string = env.groqBaseUrl,
  ) {}

  isConfigured(): boolean {
    return this.apiKey.trim().length > 0;
  }

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!this.isConfigured()) {
      throw new LlmUnavailableError('GROQ_API_KEY is not set.');
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs ?? env.llmTimeoutMs);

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
          max_tokens: request.maxTokens ?? 220,
          ...(request.json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new LlmUnavailableError(`Groq responded ${response.status}: ${body.slice(0, 200)}`);
      }

      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = data.choices?.[0]?.message?.content ?? '';
      if (!text.trim()) throw new LlmUnavailableError('Groq returned an empty completion.');

      return { text, provider: this.name, model: this.model, latencyMs: Date.now() - startedAt };
    } catch (err) {
      if (err instanceof LlmUnavailableError) throw err;
      if ((err as Error).name === 'AbortError') {
        throw new LlmUnavailableError('Groq call timed out.');
      }
      throw new LlmUnavailableError(`Groq call failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timeout);
    }
  }
}
