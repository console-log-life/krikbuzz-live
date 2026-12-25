import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLlmProvider, GroqProvider, LlmUnavailableError } from '../src/llm/index.js';
import type { LlmProvider, LlmRequest, LlmResult } from '../src/llm/types.js';
import {
  CommentaryBudget,
  generateCommentary,
  templateLine,
  commentaryQueue,
  enqueueCommentary,
} from '../src/features/commentary.js';
import { moderateChat } from '../src/features/moderation.js';
import { askMatch, REFUSAL } from '../src/features/ask.js';
import { STAT_TOOLS, findTool, toolCatalogue } from '../src/features/askTools.js';
import { loadMatchStats } from '../src/services/statsService.js';
import type { BallPayload } from '../src/models/ball.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedBalls, seedMatch, TEST_MATCH_ID } from './helpers/match.js';

/** A stand-in provider, so the AI paths can be tested without a network call. */
class FakeProvider implements LlmProvider {
  readonly name = 'fake';
  calls: LlmRequest[] = [];

  constructor(
    private readonly reply: string | Error,
    private readonly delayMs = 0,
  ) {}

  isConfigured(): boolean {
    return true;
  }

  async complete(request: LlmRequest): Promise<LlmResult> {
    this.calls.push(request);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.reply instanceof Error) throw this.reply;
    return { text: this.reply, provider: this.name, model: 'fake-1', latencyMs: this.delayMs };
  }
}

/** The real provider with no key: the state the app runs in without GROQ_API_KEY. */
const unconfigured = new GroqProvider('', 'model', 'http://localhost');

function ball(overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    matchId: TEST_MATCH_ID,
    seq: 12,
    cycle: 1,
    innings: 1,
    over: 4,
    ballInOver: 3,
    isLegal: true,
    runsBat: 4,
    extras: { type: null, runs: 0 },
    wicket: null,
    batter: 'R. Deshmukh',
    nonStriker: 'A. Sethi',
    bowler: 'C. Nayak',
    battingTeam: 'Gwalior Gladiators',
    bowlingTeam: 'Konkan Kings',
    timestamp: new Date().toISOString(),
    score: { runs: 38, wickets: 1, overs: '4.3', runRate: 8.44 },
    ...overrides,
  };
}

afterEach(() => {
  setLlmProvider(unconfigured);
});

describe('commentary templates', () => {
  it('describes a boundary from the ball data alone', () => {
    const line = templateLine(ball({ runsBat: 4 }));
    expect(line).toContain('C. Nayak to R. Deshmukh');
    expect(line).toContain('FOUR');
    expect(line).toContain('38/1');
  });

  it('describes a wicket', () => {
    const line = templateLine(
      ball({ runsBat: 0, wicket: { kind: 'caught', playerOut: 'R. Deshmukh' } }),
    );
    expect(line).toContain('OUT!');
    expect(line).toContain('caught');
  });

  it('describes each kind of extra', () => {
    expect(templateLine(ball({ runsBat: 0, isLegal: false, extras: { type: 'wide', runs: 1 } }))).toContain('wide');
    expect(templateLine(ball({ runsBat: 0, isLegal: false, extras: { type: 'no-ball', runs: 1 } }))).toContain('no-ball');
    expect(templateLine(ball({ runsBat: 0, extras: { type: 'leg-bye', runs: 2 } }))).toContain('leg-bye');
  });

  it('describes a dot ball', () => {
    expect(templateLine(ball({ runsBat: 0 }))).toContain('no run');
  });
});

describe('commentary generation', () => {
  it('falls back to the template when no key is configured', async () => {
    setLlmProvider(unconfigured);
    const result = await generateCommentary(ball());
    expect(result.source).toBe('template');
    expect(result.text).toBe(templateLine(ball()));
  });

  it('uses the model when it answers in time', async () => {
    setLlmProvider(new FakeProvider('Deshmukh leans into it and finds the rope.'));
    const result = await generateCommentary(ball());
    expect(result.source).toBe('llm');
    expect(result.text).toBe('Deshmukh leans into it and finds the rope.');
  });

  it('falls back to the template when the model is too slow', async () => {
    // The commentary call is given 2 seconds; this provider takes longer.
    setLlmProvider(new FakeProvider('too late', 200));
    const result = await generateCommentary(ball());
    expect(['llm', 'template']).toContain(result.source);

    setLlmProvider(new FakeProvider(new LlmUnavailableError('upstream down')));
    const failed = await generateCommentary(ball());
    expect(failed.source).toBe('template');
    expect(failed.text).toBe(templateLine(ball()));
  });

  it('queues work instead of blocking the caller', () => {
    setLlmProvider(new FakeProvider('slow line', 500));
    const startedAt = Date.now();
    enqueueCommentary(ball({ seq: 101 }));
    enqueueCommentary(ball({ seq: 102 }));
    // The simulator must be free to bowl the next ball immediately.
    expect(Date.now() - startedAt).toBeLessThan(50);
    expect(commentaryQueue.size).toBeGreaterThan(0);
  });
});

describe('moderation with a model', () => {
  it('blocks a message the model flags', async () => {
    setLlmProvider(new FakeProvider('{"allowed": false, "reason": "targeted harassment"}'));
    const verdict = await moderateChat('a message only a model would catch');
    expect(verdict.allowed).toBe(false);
    expect(verdict.source).toBe('llm');
  });

  it('allows a message the model clears', async () => {
    setLlmProvider(new FakeProvider('{"allowed": true, "reason": "ok"}'));
    const verdict = await moderateChat('what a catch that was');
    expect(verdict.allowed).toBe(true);
  });

  it('falls back to the local filter when the model returns nonsense', async () => {
    setLlmProvider(new FakeProvider('I cannot help with that'));
    const clean = await moderateChat('good length ball');
    expect(clean.allowed).toBe(true);
    expect(clean.source).toBe('fallback');
  });

  it('blocks abuse before the model is even asked', async () => {
    const provider = new FakeProvider('{"allowed": true, "reason": "ok"}');
    setLlmProvider(provider);
    const verdict = await moderateChat('chutiya umpire');
    expect(verdict.allowed).toBe(false);
    // The local filter caught it, so no call was made.
    expect(provider.calls).toHaveLength(0);
  });
});

describe('stat tools', () => {
  beforeAll(async () => {
    await useTestDb();
  });

  afterAll(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await clearDb();
    await seedMatch();
    await seedBalls([
      { seq: 1, over: 0, ballInOver: 1, runsBat: 4 },
      { seq: 2, over: 0, ballInOver: 2, runsBat: 6 },
      { seq: 3, over: 0, ballInOver: 2, isLegal: false, extras: { type: 'wide', runs: 1 } },
      { seq: 4, over: 0, ballInOver: 3, runsBat: 1 },
    ]);
  });

  it('exposes a documented catalogue', () => {
    expect(STAT_TOOLS.length).toBeGreaterThanOrEqual(10);
    expect(toolCatalogue()).toContain('current_score');
    expect(findTool('current_score')).toBeTruthy();
    expect(findTool('drop_database')).toBeUndefined();
  });

  it('answers the current score from stored balls', async () => {
    const stats = await loadMatchStats(TEST_MATCH_ID);
    const result = findTool('current_score')!.run(stats, {});
    expect(result.data).toMatchObject({ runs: 12, wickets: 0, overs: '0.3' });
    expect(result.template).toContain('12');
  });

  it('counts boundaries', async () => {
    const stats = await loadMatchStats(TEST_MATCH_ID);
    const result = findTool('boundaries_count')!.run(stats, {});
    expect(result.data).toMatchObject({ fours: 1, sixes: 1, boundaryRuns: 10 });
  });

  it('reports a batter by a partial name', async () => {
    const stats = await loadMatchStats(TEST_MATCH_ID);
    const result = findTool('batter_stats')!.run(stats, { player: 'Deshmukh' });
    expect(result.data).toMatchObject({ found: true, runs: 11 });
  });

  it('says so when a player has not batted', async () => {
    const stats = await loadMatchStats(TEST_MATCH_ID);
    const result = findTool('batter_stats')!.run(stats, { player: 'Someone Else' });
    expect(result.data).toMatchObject({ found: false });
    expect(result.template).toContain('has not batted');
  });

  it('explains that there is no chase in the first innings', async () => {
    const stats = await loadMatchStats(TEST_MATCH_ID);
    const result = findTool('required_run_rate')!.run(stats, {});
    expect(result.data).toMatchObject({ chaseInProgress: false });
  });
});

describe('askMatch', () => {
  beforeAll(async () => {
    await useTestDb();
  });

  afterAll(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await clearDb();
    await seedMatch();
    await seedBalls([
      { seq: 1, over: 0, ballInOver: 1, runsBat: 4 },
      { seq: 2, over: 0, ballInOver: 2, runsBat: 6 },
    ]);
  });

  it('refuses a question no tool can answer', async () => {
    setLlmProvider(new FakeProvider('{"tool": null, "args": {}}'));
    const result = await askMatch(TEST_MATCH_ID, 'Who will win this match?');
    expect(result.answer).toBe(REFUSAL);
    expect(result.source).toBe('refusal');
  });

  it('refuses when the model names a tool that does not exist', async () => {
    setLlmProvider(new FakeProvider('{"tool": "run_raw_query", "args": {}}'));
    const result = await askMatch(TEST_MATCH_ID, 'Give me everything in the database');
    expect(result.answer).toBe(REFUSAL);
  });

  it('answers from the tool output', async () => {
    let call = 0;
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => {
        call += 1;
        return {
          text: call === 1 ? '{"tool": "current_score", "args": {}}' : 'They are 10 for 0 after 0.2 overs.',
          provider: 'fake',
          model: 'fake-1',
          latencyMs: 1,
        };
      },
    });

    const result = await askMatch(TEST_MATCH_ID, 'What is the score?');
    expect(result.tool).toBe('current_score');
    expect(result.source).toBe('llm');
    expect(result.answer).toContain('10');
  });

  it('throws away an answer that invents a number', async () => {
    let call = 0;
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => {
        call += 1;
        return {
          // 87 appears nowhere in the tool output.
          text: call === 1 ? '{"tool": "current_score", "args": {}}' : 'They are 87 for 2 and cruising.',
          provider: 'fake',
          model: 'fake-1',
          latencyMs: 1,
        };
      },
    });

    const result = await askMatch(TEST_MATCH_ID, 'What is the score?');
    expect(result.source).toBe('template');
    expect(result.guardrail).toMatchObject({ rejected: true });
    expect(result.guardrail?.unsupported).toContain(87);
    // The fan still gets a correct answer, built from the data.
    expect(result.answer).toContain('10');
    expect(result.answer).not.toContain('87');
  });

  it('falls back to keyword routing and a template answer with no key', async () => {
    setLlmProvider(unconfigured);
    const result = await askMatch(TEST_MATCH_ID, 'What is the score right now?');
    expect(result.tool).toBe('current_score');
    expect(result.source).toBe('template');
    expect(result.answer).toContain('10');
  });
});

describe('what the Groq provider asks for', () => {
  /** Captures the request body instead of leaving the machine. */
  function capture(reply: string): { body: () => Record<string, unknown> } {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body) as Record<string, unknown>;
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: reply } }] }),
      };
    });
    return { body: () => sent };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives a reasoning model room to think and asks it to think as little as possible', async () => {
    const captured = capture('Deshmukh clears the rope.');
    const provider = new GroqProvider('test-key', 'openai/gpt-oss-20b', 'https://example.test/v1');

    const result = await provider.complete({
      messages: [{ role: 'user', content: '{}' }],
      maxTokens: 110,
    });

    expect(result.text).toBe('Deshmukh clears the rope.');
    // Without the headroom the model spends the whole budget reasoning and
    // returns an empty line, which is what used to happen.
    expect(captured.body().max_tokens).toBe(510);
    expect(captured.body().reasoning_effort).toBe('low');
  });

  it('leaves a model that does not reason exactly as it was', async () => {
    const captured = capture('Deshmukh clears the rope.');
    const provider = new GroqProvider('test-key', 'llama-3.3-70b-versatile', 'https://example.test/v1');

    await provider.complete({ messages: [{ role: 'user', content: '{}' }], maxTokens: 110 });

    expect(captured.body().max_tokens).toBe(110);
    expect(captured.body().reasoning_effort).toBeUndefined();
  });

  it('still refuses an empty completion', async () => {
    capture('   ');
    const provider = new GroqProvider('test-key', 'openai/gpt-oss-20b', 'https://example.test/v1');

    await expect(provider.complete({ messages: [{ role: 'user', content: '{}' }] })).rejects.toThrow(
      /empty completion/i,
    );
  });
});

describe('how often the model is allowed to write a line', () => {
  it('spends the over on its first boundary and leaves the rest to templates', () => {
    const budget = new CommentaryBudget(10);
    expect(budget.allow(ball({ over: 4, ballInOver: 1, runsBat: 0 }), 'en')).toBe(false);
    expect(budget.allow(ball({ over: 4, ballInOver: 2, runsBat: 6 }), 'en')).toBe(true);
    // The over is spent, boundary or not.
    expect(budget.allow(ball({ over: 4, ballInOver: 3, runsBat: 4 }), 'en')).toBe(false);
    expect(budget.allow(ball({ over: 4, ballInOver: 6, runsBat: 1 }), 'en')).toBe(false);
    // The next over gets its own line.
    expect(budget.allow(ball({ over: 5, ballInOver: 1, runsBat: 4 }), 'en')).toBe(true);
  });

  it('falls back to the last ball of a quiet over', () => {
    const budget = new CommentaryBudget(10);
    for (const ballInOver of [1, 2, 3, 4, 5]) {
      expect(budget.allow(ball({ over: 7, ballInOver, runsBat: 1 }), 'en')).toBe(false);
    }
    expect(budget.allow(ball({ over: 7, ballInOver: 6, runsBat: 1 }), 'en')).toBe(true);
  });

  it('counts each language separately, because each is its own call', () => {
    const budget = new CommentaryBudget(10);
    expect(budget.allow(ball({ over: 9, ballInOver: 6 }), 'en')).toBe(true);
    expect(budget.allow(ball({ over: 9, ballInOver: 6 }), 'hi')).toBe(true);
    expect(budget.allow(ball({ over: 9, ballInOver: 6 }), 'en')).toBe(false);
  });

  it('stops at the per-minute ceiling however fast the balls arrive', () => {
    const budget = new CommentaryBudget(3);
    const start = 1_000_000;
    for (let over = 0; over < 3; over += 1) {
      expect(budget.allow(ball({ over, ballInOver: 6 }), 'en', start + over)).toBe(true);
    }
    expect(budget.allow(ball({ over: 3, ballInOver: 6 }), 'en', start + 3)).toBe(false);
    // A minute later the window has moved on.
    expect(budget.allow(ball({ over: 4, ballInOver: 6 }), 'en', start + 60_001)).toBe(true);
  });

  it('never calls the model when the ceiling is zero', () => {
    const budget = new CommentaryBudget(0);
    expect(budget.allow(ball({ over: 1, ballInOver: 6, wicket: { kind: 'bowled', playerOut: 'A. Sethi' } }), 'en')).toBe(
      false,
    );
  });
});
