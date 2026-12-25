import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CommentaryBatcher } from '../src/features/commentaryBatch.js';
import { commentaryQueue, enqueueCommentary, templateLine } from '../src/features/commentary.js';
import { Commentary } from '../src/models/commentary.js';
import { setLlmProvider, GroqProvider, LlmUnavailableError } from '../src/llm/index.js';
import type { LlmProvider, LlmRequest, LlmResult } from '../src/llm/types.js';
import type { BallPayload } from '../src/models/ball.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';

/**
 * One line of model commentary for every ball, without the feed waiting for it.
 *
 * The template goes out with the ball; the batch replaces it afterwards. These
 * tests cover the replacing: what one call is asked for, what happens to a line
 * the guardrail refuses, and that nothing is ever lost when the call fails.
 */

/** Answers with whatever it is told to, and keeps the requests for inspection. */
class FakeProvider implements LlmProvider {
  readonly name = 'fake';
  calls: LlmRequest[] = [];

  constructor(private reply: string | Error) {}

  isConfigured(): boolean {
    return true;
  }

  say(reply: string | Error): void {
    this.reply = reply;
  }

  async complete(request: LlmRequest): Promise<LlmResult> {
    this.calls.push(request);
    if (this.reply instanceof Error) throw this.reply;
    return { text: this.reply, provider: this.name, model: 'fake-1', latencyMs: 5 };
  }
}

const unconfigured = new GroqProvider('', 'model', 'http://localhost');

function ball(overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    matchId: TEST_MATCH_ID,
    seq: 41,
    cycle: 1,
    innings: 1,
    over: 6,
    ballInOver: 5,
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
    score: { runs: 52, wickets: 1, overs: '6.5', runRate: 7.6 },
    ...overrides,
  };
}

describe('the commentary batch', () => {
  beforeAll(async () => {
    await useTestDb();
  });
  afterAll(async () => {
    await closeTestDb();
  });
  beforeEach(async () => {
    await clearDb();
    await seedMatch();
  });
  afterEach(() => {
    setLlmProvider(unconfigured);
  });

  it('asks for every waiting ball in one call, keyed by seq', async () => {
    const provider = new FakeProvider(
      JSON.stringify({ 41: 'Deshmukh leans into it and finds the rope.', 42: 'Nayak keeps it tight.' }),
    );
    setLlmProvider(provider);

    const batcher = new CommentaryBatcher(12, 0);
    batcher.add(ball({ seq: 41 }), 'en');
    batcher.add(ball({ seq: 42, runsBat: 0, score: { runs: 52, wickets: 1, overs: '6.6', runRate: 7.58 } }), 'en');

    const result = await batcher.runOnce();

    expect(provider.calls).toHaveLength(1);
    expect(result).toMatchObject({ asked: 2, accepted: 2, rejected: 0, failed: false });

    // Both balls were in the one request, each with its own seq and facts.
    const sent = JSON.parse(provider.calls[0]!.messages[1]!.content) as { seq: number }[];
    expect(sent.map((entry) => entry.seq)).toEqual([41, 42]);
    expect(provider.calls[0]!.json).toBe(true);

    const stored = await Commentary.find({ matchId: TEST_MATCH_ID }).sort({ ballSeq: 1 }).lean();
    expect(stored.map((row) => [row.ballSeq, row.source, row.text])).toEqual([
      [41, 'llm', 'Deshmukh leans into it and finds the rope.'],
      [42, 'llm', 'Nayak keeps it tight.'],
    ]);
    expect(batcher.size).toBe(0);
  });

  it('refuses a line that states a number the ball does not support', async () => {
    // 98 appears nowhere in the ball's facts.
    setLlmProvider(new FakeProvider(JSON.stringify({ 41: 'Deshmukh races to 98 with that boundary.' })));

    const batcher = new CommentaryBatcher(12, 0);
    batcher.add(ball({ seq: 41 }), 'en');

    const result = await batcher.runOnce();

    expect(result).toMatchObject({ asked: 1, accepted: 0, rejected: 1 });
    expect(await Commentary.countDocuments({ matchId: TEST_MATCH_ID, source: 'llm' })).toBe(0);
    // Still queued, so the next cycle can try again.
    expect(batcher.size).toBe(1);
  });

  it('keeps the ball for the next cycle when the call fails, then writes it', async () => {
    const provider = new FakeProvider(new LlmUnavailableError('upstream down'));
    setLlmProvider(provider);

    const batcher = new CommentaryBatcher(12, 0);
    batcher.add(ball({ seq: 41 }), 'en');

    const failed = await batcher.runOnce();
    expect(failed).toMatchObject({ asked: 1, accepted: 0, failed: true });
    expect(batcher.size).toBe(1);

    provider.say(JSON.stringify({ 41: 'Deshmukh leans into it and finds the rope.' }));
    const second = await batcher.runOnce();

    expect(second).toMatchObject({ asked: 1, accepted: 1, failed: false });
    expect(batcher.size).toBe(0);
    const stored = await Commentary.findOne({ matchId: TEST_MATCH_ID, ballSeq: 41 }).lean();
    expect(stored).toMatchObject({ source: 'llm' });
  });

  it('stands down for a minute when the provider says the key is over its rate', async () => {
    setLlmProvider(new FakeProvider(new LlmUnavailableError('provider responded 429: Rate limit reached')));

    const batcher = new CommentaryBatcher(12, 0);
    batcher.add(ball({ seq: 41 }), 'en');

    const now = 1_000_000;
    expect(await batcher.runOnce(now)).toMatchObject({ failed: true });
    // Inside the cooldown nothing is sent at all.
    expect(await batcher.runOnce(now + 30_000)).toMatchObject({ asked: 0, skipped: 'cooling_down' });
    // After it, the ball is still there to be written.
    const after = await batcher.runOnce(now + 61_000);
    expect(after.asked).toBe(1);
  });

  it('takes the oldest balls first and never more than one batch at a time', async () => {
    setLlmProvider(new FakeProvider(JSON.stringify({ 41: 'Driven for four.', 42: 'Tight again.' })));

    const batcher = new CommentaryBatcher(2, 0);
    for (const seq of [41, 42, 43, 44]) batcher.add(ball({ seq }), 'en', 1_000 + seq);

    const result = await batcher.runOnce();

    expect(result.asked).toBe(2);
    // The two it could not write this time are still waiting.
    expect(batcher.size).toBe(2);
  });

  it('writes one language per call, because a line is written in one language', async () => {
    const provider = new FakeProvider(JSON.stringify({ 41: 'Deshmukh finds the rope.' }));
    setLlmProvider(provider);

    const batcher = new CommentaryBatcher(12, 0);
    batcher.add(ball({ seq: 41 }), 'en', 1_000);
    batcher.add(ball({ seq: 41 }), 'hi', 2_000);

    await batcher.runOnce();

    const sent = provider.calls[0]!.messages[0]!.content;
    expect(sent).toContain('English');
    expect(batcher.size).toBe(1); // the Hindi line waits for the next cycle
  });

  it('does nothing, cheaply, when there is nothing waiting', async () => {
    const provider = new FakeProvider('{}');
    setLlmProvider(provider);

    const result = await new CommentaryBatcher(12, 0).runOnce();

    expect(result).toMatchObject({ asked: 0, skipped: 'nothing_waiting' });
    expect(provider.calls).toHaveLength(0);
  });
});

describe('the ball itself never waits for the model', () => {
  beforeAll(async () => {
    await useTestDb();
  });
  afterAll(async () => {
    await closeTestDb();
  });
  beforeEach(async () => {
    await clearDb();
    await seedMatch();
  });
  afterEach(() => {
    setLlmProvider(unconfigured);
  });

  it('stores and sends the template line for every ball, with no model call', async () => {
    const provider = new FakeProvider('{}');
    setLlmProvider(provider);

    enqueueCommentary(ball({ seq: 61 }));
    enqueueCommentary(ball({ seq: 62, runsBat: 1 }));
    await commentaryQueue.settle(2_000);

    const stored = await Commentary.find({ matchId: TEST_MATCH_ID }).sort({ ballSeq: 1 }).lean();
    expect(stored).toHaveLength(2);
    expect(stored.every((row) => row.source === 'template')).toBe(true);
    expect(stored[0]!.text).toBe(templateLine(ball({ seq: 61 })));

    // Nothing in the ball's own path talks to the provider.
    expect(provider.calls).toHaveLength(0);
  });
});
