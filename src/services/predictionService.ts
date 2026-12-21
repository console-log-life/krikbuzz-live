import { Types } from 'mongoose';
import { Ball } from '../models/ball.js';
import { Match } from '../models/match.js';
import { Prediction } from '../models/prediction.js';
import {
  BUCKETS,
  bucketForRuns,
  buildLeaderboard,
  pointsFor,
  runsInOver,
  type Bucket,
  type LeaderboardRow,
} from '../core/predictions.js';
import { conflict, notFound } from '../util/errors.js';
import { logger } from '../util/logger.js';

export interface CreatePredictionInput {
  matchId: string;
  userId: string;
  userName: string;
  innings: number;
  over: number;
  bucket: Bucket;
}

export interface PredictionView {
  id: string;
  matchId: string;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number;
  scored: boolean;
  actualRuns: number | null;
  actualBucket: string | null;
  createdAt: string;
}

/**
 * Stores a prediction for an over that has not started.
 *
 * The lock is the existence of a ball in that over: once the first delivery of
 * over N is stored, predictions for over N are closed.
 */
export async function createPrediction(input: CreatePredictionInput): Promise<PredictionView> {
  const match = await Match.findById(input.matchId).lean();
  if (!match) throw notFound(`Match ${input.matchId} does not exist.`);

  const cycle = match.cycle ?? 1;

  const started = await Ball.exists({
    matchId: input.matchId,
    cycle,
    innings: input.innings,
    over: input.over,
  });
  if (started) {
    throw conflict('over_locked', `Over ${input.over} of innings ${input.innings} has already started.`);
  }

  // A prediction for an innings already finished can never be scored.
  if (input.innings < (match.currentInnings ?? 1)) {
    throw conflict('over_locked', `Innings ${input.innings} is already complete.`);
  }

  try {
    const created = await Prediction.create({
      matchId: input.matchId,
      cycle,
      userId: new Types.ObjectId(input.userId),
      userName: input.userName,
      innings: input.innings,
      over: input.over,
      bucket: input.bucket,
    });
    return toPredictionView(created.toObject());
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw conflict(
        'prediction_exists',
        `You have already predicted over ${input.over} of innings ${input.innings}.`,
      );
    }
    throw err;
  }
}

export function toPredictionView(doc: Record<string, any>): PredictionView {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    innings: doc.innings,
    over: doc.over,
    bucket: doc.bucket,
    points: doc.points ?? 0,
    scored: Boolean(doc.scoredAt),
    actualRuns: doc.actualRuns ?? null,
    actualBucket: doc.actualBucket ?? null,
    createdAt: new Date(doc.createdAt ?? Date.now()).toISOString(),
  };
}

export interface ScoreOverOutcome {
  runsInOver: number;
  actualBucket: Bucket;
  scored: number;
  leaderboard: LeaderboardRow[];
}

/**
 * Settles every prediction for one over.
 *
 * Idempotent by construction: each update only touches predictions whose
 * `scoredAt` is still null, so running it twice awards nothing the second time.
 */
export async function scoreOver(
  matchId: string,
  cycle: number,
  innings: number,
  over: number,
): Promise<ScoreOverOutcome> {
  const balls = await Ball.find({ matchId, cycle, innings, over })
    .select({ runsBat: 1, extras: 1 })
    .lean();

  const runs = runsInOver(
    balls.map((ball) => ({
      runsBat: ball.runsBat ?? 0,
      extras: { type: ball.extras?.type ?? null, runs: ball.extras?.runs ?? 0 },
    })),
  );
  const actualBucket = bucketForRuns(runs);
  const scoredAt = new Date();

  let scored = 0;
  for (const bucket of BUCKETS) {
    const result = await Prediction.updateMany(
      { matchId, cycle, innings, over, bucket, scoredAt: null },
      {
        $set: {
          points: pointsFor(bucket, actualBucket),
          scoredAt,
          actualRuns: runs,
          actualBucket,
        },
      },
    );
    scored += result.modifiedCount ?? 0;
  }

  if (scored > 0) {
    logger.info('over scored', { matchId, innings, over, runs, actualBucket, scored });
  }

  return { runsInOver: runs, actualBucket, scored, leaderboard: await getLeaderboard(matchId) };
}

export interface LeaderboardEntryInput {
  userId: string;
  userName: string;
  points: number;
  predictions: number;
  firstPredictionAt: number;
}

/**
 * One row per fan who has predicted in this match, before ordering.
 *
 * The main leaderboard and every private league's leaderboard are built from
 * these same rows, so a fan's points can never differ between the two.
 */
export async function leaderboardRows(matchId: string): Promise<LeaderboardEntryInput[]> {
  const rows = await Prediction.aggregate<{
    _id: Types.ObjectId;
    userName: string;
    points: number;
    predictions: number;
    firstPredictionAt: Date;
  }>([
    { $match: { matchId } },
    {
      $group: {
        _id: '$userId',
        userName: { $last: '$userName' },
        points: { $sum: '$points' },
        predictions: { $sum: 1 },
        firstPredictionAt: { $min: '$createdAt' },
      },
    },
  ]);

  return rows.map((row) => ({
    userId: String(row._id),
    userName: row.userName,
    points: row.points,
    predictions: row.predictions,
    firstPredictionAt: new Date(row.firstPredictionAt ?? 0).getTime(),
  }));
}

/** Total points per fan, highest first, ties to whoever predicted earliest. */
export async function getLeaderboard(matchId: string, limit = 50): Promise<LeaderboardRow[]> {
  return buildLeaderboard(await leaderboardRows(matchId)).slice(0, limit);
}

export async function listPredictions(matchId: string, userId: string): Promise<PredictionView[]> {
  const docs = await Prediction.find({ matchId, userId: new Types.ObjectId(userId) })
    .sort({ innings: 1, over: 1 })
    .lean();
  return docs.map(toPredictionView);
}
