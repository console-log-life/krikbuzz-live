/** Pure prediction rules: bucket maths and scoring. No database access here. */

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export function isBucket(value: unknown): value is Bucket {
  return typeof value === 'string' && (BUCKETS as readonly string[]).includes(value);
}

/** The bucket a given number of runs in an over falls into. */
export function bucketForRuns(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/**
 * Buckets that sit next to each other on the scale:
 * 0-5 neighbours 6-10, and 6-10 neighbours both 0-5 and 11+.
 */
const NEIGHBOURS: Record<Bucket, readonly Bucket[]> = {
  '0-5': ['6-10'],
  '6-10': ['0-5', '11+'],
  '11+': ['6-10'],
};

export function isAdjacent(a: Bucket, b: Bucket): boolean {
  return NEIGHBOURS[a].includes(b);
}

export const EXACT_POINTS = 10;
export const ADJACENT_POINTS = 3;

/** 10 for the right bucket, 3 for a neighbour, 0 otherwise. */
export function pointsFor(predicted: Bucket, actual: Bucket): number {
  if (predicted === actual) return EXACT_POINTS;
  if (isAdjacent(predicted, actual)) return ADJACENT_POINTS;
  return 0;
}

export interface OverRunsBall {
  runsBat: number;
  extras: { type: string | null; runs: number };
}

/** Every run scored in an over, extras included. */
export function runsInOver(balls: readonly OverRunsBall[]): number {
  return balls.reduce((total, ball) => total + (ball.runsBat ?? 0) + (ball.extras?.runs ?? 0), 0);
}

export interface LeaderboardInput {
  userId: string;
  userName: string;
  points: number;
  /** Timestamp of this fan's earliest prediction, for tie-breaking. */
  firstPredictionAt: number;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  predictions: number;
}

/** Highest points first; ties go to whoever predicted earliest. */
export function buildLeaderboard(
  rows: readonly (LeaderboardInput & { predictions: number })[],
): LeaderboardRow[] {
  return [...rows]
    .sort((a, b) => b.points - a.points || a.firstPredictionAt - b.firstPredictionAt)
    .map((row, index) => ({
      rank: index + 1,
      userId: row.userId,
      userName: row.userName,
      points: row.points,
      predictions: row.predictions,
    }));
}
