import { Ball, toBallPayload, type BallPayload } from '../models/ball.js';

export const REPLAY_BATCH = 500;

/** Balls of a match with seq greater than `since`, in ascending seq order. */
export async function ballsSince(
  matchId: string,
  since: number,
  limit = REPLAY_BATCH,
): Promise<BallPayload[]> {
  const docs = await Ball.find({ matchId, seq: { $gt: since } })
    .sort({ seq: 1 })
    .limit(limit)
    .lean();
  return docs.map(toBallPayload);
}

/**
 * The most recent `limit` balls, in ascending seq order.
 *
 * What a page that has just opened wants: `ballsSince(id, 0, 30)` would give it
 * the *first* thirty balls of the match, which is the one thing nobody is
 * looking at.
 */
export async function latestBalls(matchId: string, limit = 30): Promise<BallPayload[]> {
  const docs = await Ball.find({ matchId })
    .sort({ seq: -1 })
    .limit(limit)
    .lean();
  return docs.reverse().map(toBallPayload);
}

export async function latestSeq(matchId: string): Promise<number> {
  const doc = await Ball.findOne({ matchId }).sort({ seq: -1 }).select({ seq: 1 }).lean();
  return doc?.seq ?? 0;
}

/** Balls of one over, used when an over is scored. */
export async function ballsInOver(
  matchId: string,
  cycle: number,
  innings: number,
  over: number,
): Promise<BallPayload[]> {
  const docs = await Ball.find({ matchId, cycle, innings, over }).sort({ seq: 1 }).lean();
  return docs.map(toBallPayload);
}

export async function lastNBalls(matchId: string, n: number): Promise<BallPayload[]> {
  const docs = await Ball.find({ matchId }).sort({ seq: -1 }).limit(n).lean();
  return docs.map(toBallPayload).reverse();
}
