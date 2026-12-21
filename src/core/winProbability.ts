/**
 * Live win probability.
 *
 * Pure and deterministic: the same match situation always produces the same
 * number, there is no model call and no randomness, so it can be unit tested and
 * explained line by line.
 *
 * The shape of the method follows the idea behind the Duckworth-Lewis-Stern
 * method: a batting side's position is described by the *resources* it has left,
 * which depend on both the overs remaining and the wickets in hand, not on overs
 * alone. The resource table below is hand-built for a 20 over innings rather than
 * taken from the official DLS tables, which are not public domain.
 */

/** Runs a side would still make with unlimited overs and `w` wickets already lost. */
const ASYMPTOTIC_RUNS = [245, 230, 205, 175, 142, 112, 83, 57, 36, 17] as const;

/** Decay per over for each number of wickets lost. */
const DECAY_PER_OVER = [0.048, 0.05, 0.057, 0.065, 0.075, 0.087, 0.1, 0.115, 0.138, 0.172] as const;

/**
 * Percentage of batting resources still available, indexed by
 * `RESOURCES[oversRemaining][wicketsLost]`.
 *
 * Built from `ASYMPTOTIC_RUNS[w] * (1 - exp(-DECAY_PER_OVER[w] * oversRemaining))`,
 * normalised so a full 20 overs with all ten wickets standing is 100, then
 * smoothed so that losing a wicket can never raise the resources left. Worth
 * reading as anchors: 100 at the start, 61.8 at the halfway mark with no wicket
 * down, 34.6 with five overs left and no wicket down, 43.0 with ten overs left
 * and five down, and 6.5 with five overs left and nine down.
 */
export const RESOURCES: readonly (readonly number[])[] = [
  /*  0 */ [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  /*  1 */ [7.6, 7.4, 7.3, 7.2, 6.8, 6.2, 5.2, 4.1, 3.1, 1.8],
  /*  2 */ [14.8, 14.5, 14.4, 14.1, 13.1, 11.8, 10.0, 7.7, 5.7, 3.3],
  /*  3 */ [21.7, 21.2, 21.1, 20.5, 18.9, 17.0, 14.2, 11.0, 8.1, 4.5],
  /*  4 */ [28.3, 27.6, 27.5, 26.5, 24.3, 21.8, 18.1, 13.9, 10.1, 5.6],
  /*  5 */ [34.6, 33.6, 33.5, 32.1, 29.4, 26.1, 21.6, 16.5, 11.9, 6.5],
  /*  6 */ [40.6, 39.4, 39.3, 37.4, 34.0, 30.1, 24.8, 18.8, 13.4, 7.2],
  /*  7 */ [46.2, 44.9, 44.6, 42.3, 38.4, 33.8, 27.6, 20.8, 14.7, 7.9],
  /*  8 */ [51.7, 50.2, 49.7, 46.9, 42.4, 37.1, 30.2, 22.7, 15.9, 8.4],
  /*  9 */ [56.8, 55.1, 54.4, 51.3, 46.1, 40.2, 32.6, 24.3, 16.9, 8.9],
  /* 10 */ [61.8, 59.9, 58.9, 55.3, 49.6, 43.0, 34.7, 25.8, 17.8, 9.2],
  /* 11 */ [66.5, 64.4, 63.2, 59.1, 52.8, 45.6, 36.6, 27.1, 18.6, 9.5],
  /* 12 */ [71.0, 68.6, 67.2, 62.7, 55.7, 48.0, 38.4, 28.2, 19.3, 9.8],
  /* 13 */ [75.2, 72.7, 71.0, 66.0, 58.5, 50.2, 39.9, 29.2, 19.9, 10.0],
  /* 14 */ [79.3, 76.6, 74.5, 69.2, 61.1, 52.2, 41.4, 30.2, 20.4, 10.2],
  /* 15 */ [83.2, 80.3, 77.9, 72.1, 63.4, 54.0, 42.6, 31.0, 20.8, 10.4],
  /* 16 */ [86.9, 83.8, 81.1, 74.8, 65.6, 55.7, 43.8, 31.7, 21.2, 10.5],
  /* 17 */ [90.4, 87.1, 84.1, 77.4, 67.7, 57.2, 44.9, 32.4, 21.5, 10.6],
  /* 18 */ [93.7, 90.3, 87.0, 79.8, 69.6, 58.6, 45.8, 32.9, 21.8, 10.7],
  /* 19 */ [96.9, 93.3, 89.7, 82.1, 71.3, 59.9, 46.7, 33.5, 22.1, 10.8],
  /* 20 */ [100.0, 96.2, 92.2, 84.2, 73.0, 61.1, 47.5, 33.9, 22.3, 10.9],
];

/**
 * A par first-innings total for this format, in runs. It sets the scale for both
 * innings: in a chase it converts resources left into expected runs, and in the
 * first innings it is the score a projection is compared against.
 */
export const PAR_SCORE = 165;

/** Probabilities are held away from certainty until the result is actually settled. */
export const MIN_PCT = 1;
export const MAX_PCT = 99;

/** Steepness of the first-innings curve: a 25 run surplus over par is about 73%. */
const FIRST_INNINGS_RUN_SIGMA = 25;

export interface WinProbabilityInput {
  innings: number;
  runs: number;
  wickets: number;
  /** Legal balls bowled in the innings in progress. */
  legalBalls: number;
  oversPerInnings: number;
  /** Runs needed to win, in the second innings. Null in the first. */
  target: number | null;
  /** True once the match has a result; the probability then becomes 0 or 100. */
  matchComplete?: boolean;
}

export interface WinProbability {
  /** Chance the side currently batting wins, as a whole percentage. */
  battingTeamPct: number;
  /** Always 100 minus the batting side's chance. */
  bowlingTeamPct: number;
}

/** The logistic curve that turns a run surplus into a probability. */
export function logistic(z: number): number {
  return 1 / (1 + Math.exp(-z));
}

/**
 * Batting resources left, as a percentage, interpolating between whole overs so
 * the number moves on every ball rather than once an over.
 */
export function resourcesRemaining(ballsRemaining: number, wicketsLost: number): number {
  const wickets = clampIndex(wicketsLost, 0, 9);
  if (ballsRemaining <= 0) return 0;

  const overs = ballsRemaining / 6;
  const lower = Math.min(20, Math.floor(overs));
  const upper = Math.min(20, lower + 1);
  const fraction = overs - lower;

  const low = RESOURCES[lower]?.[wickets] ?? 0;
  const high = RESOURCES[upper]?.[wickets] ?? low;
  return low + (high - low) * fraction;
}

function clampIndex(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function clampPct(pct: number): number {
  return Math.min(MAX_PCT, Math.max(MIN_PCT, Math.round(pct)));
}

/**
 * How uncertain a chase is, in runs. Long chases have room to swing, so a surplus
 * of a few runs says little; with two balls left the same surplus is decisive.
 */
export function chaseSigma(ballsRemaining: number): number {
  return 1.6 * Math.sqrt(Math.max(0, ballsRemaining)) + 4;
}

/** Runs the batting side is still expected to make from the resources it holds. */
export function expectedRemainingRuns(ballsRemaining: number, wicketsLost: number): number {
  return (PAR_SCORE * resourcesRemaining(ballsRemaining, wicketsLost)) / 100;
}

/** A first-innings projection: what is on the board plus what the resources are worth. */
export function projectedTotal(input: {
  runs: number;
  wickets: number;
  legalBalls: number;
  oversPerInnings: number;
}): number {
  const ballsRemaining = Math.max(0, input.oversPerInnings * 6 - input.legalBalls);
  return input.runs + expectedRemainingRuns(ballsRemaining, input.wickets);
}

function result(battingPct: number): WinProbability {
  const batting = clampPct(battingPct);
  return { battingTeamPct: batting, bowlingTeamPct: 100 - batting };
}

function settled(battingPct: 0 | 100): WinProbability {
  return { battingTeamPct: battingPct, bowlingTeamPct: 100 - battingPct };
}

/**
 * The chance each side wins, given the state after a ball.
 *
 * Second innings: compare the runs still needed with the runs the remaining
 * resources are worth, and push that surplus through a logistic curve whose width
 * shrinks as the innings runs out.
 *
 * First innings: project a total from the score and the resources left, compare it
 * with par, and use the same curve.
 */
export function winProbability(input: WinProbabilityInput): WinProbability {
  const maxBalls = input.oversPerInnings * 6;
  const ballsRemaining = Math.max(0, maxBalls - input.legalBalls);
  const wicketsLost = clampIndex(input.wickets, 0, 10);
  const allOut = wicketsLost >= 10;

  if (input.innings >= 2 && input.target !== null) {
    // Decided one way or the other.
    if (input.runs >= input.target) return settled(100);
    if (allOut || ballsRemaining === 0) return settled(0);

    const runsNeeded = input.target - input.runs;
    const expected = expectedRemainingRuns(ballsRemaining, wicketsLost);
    const surplus = expected - runsNeeded;
    return result(100 * logistic(surplus / chaseSigma(ballsRemaining)));
  }

  // First innings. Nothing is decided yet, so the match-complete flag does not
  // apply here; what matters is whether the projection beats par.
  const projected = projectedTotal({
    runs: input.runs,
    wickets: wicketsLost,
    legalBalls: input.legalBalls,
    oversPerInnings: input.oversPerInnings,
  });
  const surplus = projected - PAR_SCORE;
  return result(100 * logistic(surplus / FIRST_INNINGS_RUN_SIGMA));
}

export interface WinProbabilityPoint {
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  battingTeamPct: number;
  bowlingTeamPct: number;
  battingTeam: string;
}

export interface TurningPoint {
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  /** Change in the batting side's chance, in percentage points, signed. */
  swing: number;
  before: number;
  after: number;
  battingTeam: string;
}

/**
 * The deliveries that moved the match most: the largest absolute change in the
 * batting side's chance from one ball to the next.
 *
 * The first ball of an innings is skipped, because the jump from the previous
 * innings' final number is a change of context rather than a turning point.
 */
export function findTurningPoints(
  series: readonly WinProbabilityPoint[],
  count = 3,
): TurningPoint[] {
  const swings: TurningPoint[] = [];

  for (let i = 1; i < series.length; i += 1) {
    const previous = series[i - 1];
    const current = series[i];
    if (!previous || !current) continue;
    if (previous.innings !== current.innings) continue;

    swings.push({
      seq: current.seq,
      innings: current.innings,
      over: current.over,
      ballInOver: current.ballInOver,
      swing: Math.round((current.battingTeamPct - previous.battingTeamPct) * 10) / 10,
      before: previous.battingTeamPct,
      after: current.battingTeamPct,
      battingTeam: current.battingTeam,
    });
  }

  return swings
    .filter((point) => point.swing !== 0)
    .sort((a, b) => Math.abs(b.swing) - Math.abs(a.swing) || a.seq - b.seq)
    .slice(0, count);
}
