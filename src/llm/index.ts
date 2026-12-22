import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { metrics } from '../services/metrics.js';
import { GroqProvider } from './groq.js';
import { LlmUnavailableError, type LlmProvider, type LlmRequest } from './types.js';

export * from './types.js';
export { GroqProvider } from './groq.js';

let provider: LlmProvider = new GroqProvider();

/** Lets tests (and a future second vendor) swap the provider. */
export function setLlmProvider(next: LlmProvider): void {
  provider = next;
}

export function getLlmProvider(): LlmProvider {
  return provider;
}

export function isLlmConfigured(): boolean {
  return provider.isConfigured();
}

export interface SafeLlmOutcome<T> {
  value: T;
  /** 'llm' when the model answered in time, 'fallback' for anything else. */
  source: 'llm' | 'fallback';
  error?: string;
  latencyMs?: number;
}

/**
 * Runs a prompt and parses it, but never lets the caller fail: a missing key, a
 * slow model, a bad response or invalid JSON all land on `fallback()`.
 */
export async function completeOrFallback<T>(
  request: LlmRequest,
  parse: (text: string) => T,
  fallback: () => T,
): Promise<SafeLlmOutcome<T>> {
  const label = request.label ?? 'llm';

  if (!provider.isConfigured()) {
    logger.debug('llm path', { label, path: 'fallback', reason: 'llm_not_configured' });
    metrics.recordLlm(label, 'fallback', 0);
    return { value: fallback(), source: 'fallback', error: 'llm_not_configured' };
  }

  const startedAt = Date.now();
  try {
    const result = await provider.complete({ timeoutMs: env.llmTimeoutMs, ...request });
    const value = parse(result.text);
    logger.debug('llm path', { label, path: 'llm', latencyMs: result.latencyMs });
    metrics.recordLlm(label, 'llm', result.latencyMs);
    return { value, source: 'llm', latencyMs: result.latencyMs };
  } catch (err) {
    const message = err instanceof LlmUnavailableError ? err.message : (err as Error).message;
    logger.warn('llm fallback', { label, path: 'fallback', reason: message });
    // A timeout is counted apart from a refusal or a bad reply: they call for
    // different fixes (a longer budget, or a different prompt).
    const timedOut = /timed out|timeout|abort/i.test(message);
    metrics.recordLlm(label, timedOut ? 'timeout' : 'fallback', Date.now() - startedAt);
    return { value: fallback(), source: 'fallback', error: message };
  }
}

/** Pulls the first JSON object out of a reply, tolerating code fences. */
export function parseJsonObject<T = Record<string, unknown>>(text: string): T {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON object found in model output.');
  }
  return JSON.parse(trimmed.slice(start, end + 1)) as T;
}
