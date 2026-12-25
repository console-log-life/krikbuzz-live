import { beforeAll } from 'vitest';
import { setLlmProvider, GroqProvider } from '../../src/llm/index.js';

/**
 * The suite never leaves the machine.
 *
 * A developer's `.env` usually has a real provider key in it, and `env.ts` reads
 * it, so without this a test that exercises an AI path would make a real call —
 * slow, metered, and different on every run. Every file starts with a provider
 * that has no key, which is the state the fallbacks are written for; a file that
 * wants a model swaps in its own fake.
 */
beforeAll(() => {
  setLlmProvider(new GroqProvider('', 'none', 'http://127.0.0.1:0'));
});
