export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  /** Ask the provider for strict JSON. Used for moderation and tool selection. */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  /** Hard ceiling for this call. The caller always has a fallback ready. */
  timeoutMs?: number;
  /** Names the call in the logs, so which path was taken is always visible. */
  label?: string;
}

export interface LlmResult {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
}

/**
 * Anything that can turn messages into text. Swapping Groq for another vendor
 * means writing one more of these; nothing else in the app changes.
 */
export interface LlmProvider {
  readonly name: string;
  /** False when no key is configured, so callers skip straight to the fallback. */
  isConfigured(): boolean;
  complete(request: LlmRequest): Promise<LlmResult>;
}

export class LlmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}
