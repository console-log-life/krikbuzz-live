import type { BallPayload } from '../models/ball.js';
import { MIN_RECAP_BALLS, buildCatchupFacts, writeRecap, type Recap } from '../features/catchup.js';
import { readingAt } from './winProbabilityService.js';
import { ballsSince } from './ballService.js';

/** How many missed balls a recap will summarise. */
export const RECAP_BALL_LIMIT = 400;

/**
 * Builds the recap for a set of missed balls. Returns null when too few were
 * missed to be worth a card.
 */
export async function recapForBalls(
  matchId: string,
  balls: readonly BallPayload[],
): Promise<Recap | null> {
  if (balls.length < MIN_RECAP_BALLS) return null;

  const first = balls[0];
  const last = balls[balls.length - 1];
  if (!first || !last) return null;

  const [from, to] = await Promise.all([
    readingAt(matchId, first.seq - 1),
    readingAt(matchId, last.seq),
  ]);

  const facts = buildCatchupFacts(balls, from, to);
  if (!facts) return null;
  return writeRecap(facts);
}

/** The on-demand version, for a client that asks over HTTP. */
export async function recapSince(matchId: string, since: number): Promise<Recap | null> {
  const balls = await ballsSince(matchId, since, RECAP_BALL_LIMIT);
  return recapForBalls(matchId, balls);
}
