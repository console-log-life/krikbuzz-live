import { Match } from '../models/match.js';
import { WinProbabilityReading } from '../models/winProbability.js';
import {
  findTurningPoints,
  winProbability,
  type TurningPoint,
  type WinProbabilityPoint,
} from '../core/winProbability.js';
import type { BallPayload } from '../models/ball.js';
import { notFound } from '../util/errors.js';
import { logger } from '../util/logger.js';

export interface ReadingForBall extends WinProbabilityPoint {
  matchId: string;
  cycle: number;
}

/**
 * The reading that follows one ball. Pure: it reads the ball's own score snapshot
 * and the target, so it can be computed before anything is written.
 */
export function readingForBall(
  ball: BallPayload,
  options: { target: number | null; oversPerInnings: number; legalBalls: number },
): ReadingForBall {
  const { battingTeamPct, bowlingTeamPct } = winProbability({
    innings: ball.innings,
    runs: ball.score.runs,
    wickets: ball.score.wickets,
    legalBalls: options.legalBalls,
    oversPerInnings: options.oversPerInnings,
    target: options.target,
  });

  return {
    matchId: ball.matchId,
    cycle: ball.cycle,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    battingTeam: ball.battingTeam,
    battingTeamPct,
    bowlingTeamPct,
  };
}

/** Stores a reading. Never throws into the caller: the feed matters more. */
export async function storeReading(reading: ReadingForBall): Promise<void> {
  try {
    await WinProbabilityReading.updateOne(
      { matchId: reading.matchId, ballSeq: reading.seq },
      {
        $set: {
          cycle: reading.cycle,
          innings: reading.innings,
          over: reading.over,
          ballInOver: reading.ballInOver,
          battingTeam: reading.battingTeam,
          battingTeamPct: reading.battingTeamPct,
          bowlingTeamPct: reading.bowlingTeamPct,
        },
      },
      { upsert: true },
    );
  } catch (err) {
    logger.warn('win probability not stored', { seq: reading.seq, error: (err as Error).message });
  }
}

/** The whole series for the match currently on screen, oldest first. */
export async function winProbabilitySeries(
  matchId: string,
  options: { since?: number; limit?: number } = {},
): Promise<WinProbabilityPoint[]> {
  const match = await Match.findById(matchId).lean();
  if (!match) throw notFound(`Match ${matchId} does not exist.`);

  const docs = await WinProbabilityReading.find({
    matchId,
    cycle: match.cycle ?? 1,
    ...(options.since ? { ballSeq: { $gt: options.since } } : {}),
  })
    .sort({ ballSeq: 1 })
    .limit(Math.min(Math.max(options.limit ?? 600, 1), 2_000))
    .lean();

  return docs.map((doc) => ({
    seq: doc.ballSeq,
    innings: doc.innings,
    over: doc.over,
    ballInOver: doc.ballInOver,
    battingTeamPct: doc.battingTeamPct,
    bowlingTeamPct: doc.bowlingTeamPct,
    battingTeam: doc.battingTeam,
  }));
}

export interface TurningPointView extends TurningPoint {
  description: string;
}

/** The three balls that moved the match most, with a plain description of each. */
export async function turningPoints(
  matchId: string,
  count = 3,
): Promise<TurningPointView[]> {
  const series = await winProbabilitySeries(matchId, { limit: 2_000 });
  const points = findTurningPoints(series, count);
  if (points.length === 0) return [];

  const { Ball, toBallPayload } = await import('../models/ball.js');
  const balls = await Ball.find({ matchId, seq: { $in: points.map((point) => point.seq) } }).lean();
  const bySeq = new Map(balls.map((ball) => [ball.seq, toBallPayload(ball)]));

  return points.map((point) => ({
    ...point,
    description: describeTurningPoint(point, bySeq.get(point.seq)),
  }));
}

/** A one-line description built from the ball itself, never from a model. */
export function describeTurningPoint(
  point: TurningPoint,
  ball: BallPayload | undefined,
): string {
  const where = `${point.over}.${point.ballInOver}`;
  if (!ball) return `Over ${where}: the match swung by ${Math.abs(point.swing)} points.`;

  if (ball.wicket) {
    return `${where} ${ball.bowler} to ${ball.batter}: ${ball.wicket.playerOut} ${ball.wicket.kind.replace(/-/g, ' ')}, ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.runsBat === 6) return `${where} ${ball.bowler} to ${ball.batter}: six, ${ball.score.runs}/${ball.score.wickets}.`;
  if (ball.runsBat === 4) return `${where} ${ball.bowler} to ${ball.batter}: four, ${ball.score.runs}/${ball.score.wickets}.`;
  if (ball.extras.type) {
    return `${where} ${ball.bowler} to ${ball.batter}: ${ball.extras.type}, ${ball.score.runs}/${ball.score.wickets}.`;
  }
  return `${where} ${ball.bowler} to ${ball.batter}: ${ball.runsBat} run${ball.runsBat === 1 ? '' : 's'}, ${ball.score.runs}/${ball.score.wickets}.`;
}

/** The reading closest to, and not after, a given ball. Used by the catch-up recap. */
export async function readingAt(matchId: string, seq: number): Promise<number | null> {
  if (seq <= 0) return null;
  const doc = await WinProbabilityReading.findOne({ matchId, ballSeq: { $lte: seq } })
    .sort({ ballSeq: -1 })
    .lean();
  return doc?.battingTeamPct ?? null;
}
