import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { Commentary } from '../models/commentary.js';
import type { BallPayload } from '../models/ball.js';
import { completeOrFallback } from '../llm/index.js';
import { eventBus } from '../bus/eventBus.js';

/**
 * A line of commentary built only from the ball itself. This is what fans see
 * when the model is slow, missing or wrong, so it has to read well on its own.
 */
export function templateLine(ball: BallPayload): string {
  const over = `${ball.over}.${ball.ballInOver}`;
  const head = `${over} ${ball.bowler} to ${ball.batter},`;
  const score = `${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs}`;

  if (ball.wicket) {
    return `${head} OUT! ${ball.wicket.playerOut} ${ball.wicket.kind.replace(/-/g, ' ')}. ${score}.`;
  }
  if (ball.extras.type === 'wide') {
    return `${head} wide, ${ball.extras.runs} to the total. ${score}.`;
  }
  if (ball.extras.type === 'no-ball') {
    const off = ball.runsBat > 0 ? ` and ${ball.runsBat} off the bat` : '';
    return `${head} no-ball${off}. ${score}.`;
  }
  if (ball.extras.type === 'bye' || ball.extras.type === 'leg-bye') {
    return `${head} ${ball.extras.runs} ${ball.extras.type}${ball.extras.runs > 1 ? 's' : ''}. ${score}.`;
  }
  if (ball.runsBat === 6) return `${head} SIX! That is out of the ground. ${score}.`;
  if (ball.runsBat === 4) return `${head} FOUR, beautifully timed. ${score}.`;
  if (ball.runsBat === 0) return `${head} no run. ${score}.`;
  return `${head} ${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}. ${score}.`;
}

const SYSTEM_PROMPT = [
  'You are a cricket commentator writing one line about a single delivery.',
  'Use ONLY the facts in the JSON you are given. Never mention players, teams,',
  'tournaments, records or history that are not in it. Never invent numbers.',
  'Reply with one sentence, at most 25 words, no quotes, no emoji.',
].join(' ');

function ballFacts(ball: BallPayload): string {
  return JSON.stringify({
    over: `${ball.over}.${ball.ballInOver}`,
    bowler: ball.bowler,
    batter: ball.batter,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    wicket: ball.wicket,
    legalDelivery: ball.isLegal,
    scoreAfterBall: ball.score,
    battingTeam: ball.battingTeam,
  });
}

export async function generateCommentary(
  ball: BallPayload,
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const fallback = () => templateLine(ball);
  const outcome = await completeOrFallback(
    {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: ballFacts(ball) },
      ],
      temperature: 0.7,
      maxTokens: 70,
      timeoutMs: env.llmTimeoutMs,
    },
    (text) => {
      const line = text.trim().replace(/^["']|["']$/g, '').split('\n')[0] ?? '';
      if (line.length < 5) throw new Error('commentary too short');
      return line.slice(0, 240);
    },
    fallback,
  );
  return { text: outcome.value, source: outcome.source === 'llm' ? 'llm' : 'template' };
}

/**
 * A single-file queue that runs after the ball has already gone out. The
 * simulator calls `enqueueCommentary` and returns immediately, so a slow model
 * can never delay the feed; at worst a line arrives a moment after its ball.
 */
class CommentaryQueue {
  private readonly pending: BallPayload[] = [];
  private draining = false;
  private readonly maxPending = 60;

  push(ball: BallPayload): void {
    if (this.pending.length >= this.maxPending) {
      // Under pressure, drop the oldest line rather than grow without bound.
      this.pending.shift();
    }
    this.pending.push(ball);
    if (!this.draining) void this.drain();
  }

  get size(): number {
    return this.pending.length;
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.pending.length > 0) {
        const ball = this.pending.shift();
        if (!ball) break;
        try {
          const { text, source } = await generateCommentary(ball);
          await Commentary.updateOne(
            { matchId: ball.matchId, ballSeq: ball.seq },
            { $set: { text, source } },
            { upsert: true },
          );
          eventBus.publishEvent(ball.matchId, {
            type: 'commentary',
            matchId: ball.matchId,
            ballSeq: ball.seq,
            text,
            source,
          });
        } catch (err) {
          logger.warn('commentary failed', { seq: ball.seq, error: (err as Error).message });
        }
      }
    } finally {
      this.draining = false;
    }
  }
}

export const commentaryQueue = new CommentaryQueue();

export function enqueueCommentary(ball: BallPayload): void {
  commentaryQueue.push(ball);
}
