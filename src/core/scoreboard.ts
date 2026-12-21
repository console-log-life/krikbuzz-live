/**
 * Pure scoring engine. No database, no clock, no randomness: given a state and a
 * ball, `applyBall` returns the next state. Everything the API and the WebSocket
 * feed show about a score is derived from these functions.
 */

export type ExtraType = 'wide' | 'no-ball' | 'bye' | 'leg-bye';

export type WicketKind =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run-out'
  | 'stumped'
  | 'hit-wicket'
  | 'caught-and-bowled';

/** Dismissals that are credited to the bowler. */
export const BOWLER_CREDITED_WICKETS: readonly WicketKind[] = [
  'bowled',
  'caught',
  'lbw',
  'stumped',
  'hit-wicket',
  'caught-and-bowled',
];

export interface BallExtras {
  type: ExtraType | null;
  runs: number;
}

export interface BallWicket {
  kind: WicketKind;
  playerOut: string;
}

/** The minimum a ball needs to carry for the scoring engine. */
export interface BallInput {
  isLegal: boolean;
  runsBat: number;
  extras: BallExtras;
  wicket: BallWicket | null;
  batter: string;
  nonStriker: string;
  bowler: string;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: WicketKind | null;
}

export interface BowlerStat {
  name: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
  maidens: number;
}

export interface ScoreState {
  runs: number;
  wickets: number;
  /** Legal deliveries bowled in the innings. Wides and no-balls are excluded. */
  legalBalls: number;
  extras: number;
  fours: number;
  sixes: number;
  batters: Record<string, BatterStat>;
  bowlers: Record<string, BowlerStat>;
}

/** The snapshot stored on each ball and shown on the scoreboard. */
export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
}

export function emptyState(): ScoreState {
  return {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    fours: 0,
    sixes: 0,
    batters: {},
    bowlers: {},
  };
}

function batter(state: ScoreState, name: string): BatterStat {
  return (
    state.batters[name] ?? {
      name,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
      dismissal: null,
    }
  );
}

function bowler(state: ScoreState, name: string): BowlerStat {
  return (
    state.bowlers[name] ?? { name, legalBalls: 0, runsConceded: 0, wickets: 0, maidens: 0 }
  );
}

/** Completed overs in the innings so far. */
export function completedOvers(legalBalls: number): number {
  return Math.floor(legalBalls / 6);
}

/** Legal balls bowled inside the over in progress (0-5). */
export function legalBallsInOver(legalBalls: number): number {
  return legalBalls % 6;
}

/** Cricket over notation: completed overs, a dot, then balls into the current over. */
export function formatOvers(legalBalls: number): string {
  return `${completedOvers(legalBalls)}.${legalBallsInOver(legalBalls)}`;
}

/** Runs per over, to two decimals. Zero while no legal ball has been bowled. */
export function runRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return round2(runs / (legalBalls / 6));
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function snapshot(state: ScoreState): ScoreSnapshot {
  return {
    runs: state.runs,
    wickets: state.wickets,
    overs: formatOvers(state.legalBalls),
    runRate: runRate(state.runs, state.legalBalls),
  };
}

/**
 * Applies one delivery and returns a new state. The input state is never mutated.
 *
 * - wides and no-balls are not legal balls, so they do not advance the over
 * - byes and leg-byes are team runs, never batter runs, and are not charged to the bowler
 * - a batter is credited with a ball faced for every delivery except a wide
 */
export function applyBall(state: ScoreState, ball: BallInput): ScoreState {
  const extraType = ball.extras?.type ?? null;
  const extraRuns = ball.extras?.runs ?? 0;
  const runsBat = ball.runsBat ?? 0;

  const next: ScoreState = {
    ...state,
    batters: { ...state.batters },
    bowlers: { ...state.bowlers },
  };

  next.runs = state.runs + runsBat + extraRuns;
  next.extras = state.extras + extraRuns;
  next.legalBalls = state.legalBalls + (ball.isLegal ? 1 : 0);
  if (runsBat === 4) next.fours = state.fours + 1;
  if (runsBat === 6) next.sixes = state.sixes + 1;

  // Batter: a wide is not a ball faced, and nothing off a wide is a batter run.
  const striker = { ...batter(state, ball.batter) };
  if (extraType !== 'wide') {
    striker.balls += 1;
    striker.runs += runsBat;
    if (runsBat === 4) striker.fours += 1;
    if (runsBat === 6) striker.sixes += 1;
  }
  next.batters[ball.batter] = striker;

  // The non-striker is tracked so both batters appear on the scoreboard from ball one.
  if (!next.batters[ball.nonStriker]) {
    next.batters[ball.nonStriker] = batter(state, ball.nonStriker);
  }

  // Bowler: byes and leg-byes are not the bowler's fault, wides and no-balls are.
  const chargedExtras = extraType === 'wide' || extraType === 'no-ball' ? extraRuns : 0;
  const bowlerStat = { ...bowler(state, ball.bowler) };
  bowlerStat.legalBalls += ball.isLegal ? 1 : 0;
  bowlerStat.runsConceded += runsBat + chargedExtras;

  if (ball.wicket) {
    next.wickets = state.wickets + 1;
    const out = { ...batter(next, ball.wicket.playerOut) };
    out.out = true;
    out.dismissal = ball.wicket.kind;
    next.batters[ball.wicket.playerOut] = out;
    if (BOWLER_CREDITED_WICKETS.includes(ball.wicket.kind)) {
      bowlerStat.wickets += 1;
    }
  }

  next.bowlers[ball.bowler] = bowlerStat;
  return next;
}

/** Replays a whole innings from scratch. Used to rebuild state after a restart. */
export function buildState(balls: readonly BallInput[]): ScoreState {
  return balls.reduce<ScoreState>((state, ball) => applyBall(state, ball), emptyState());
}

/**
 * Who is on strike for the next delivery. Odd runs off the bat (and odd runs run
 * on an extra) swap the ends, and the end of an over swaps them again.
 */
export function rotateStrike(
  striker: string,
  nonStriker: string,
  ball: BallInput,
  legalBallsAfter: number,
): { batter: string; nonStriker: string } {
  const extraType = ball.extras?.type ?? null;
  const extraRuns = ball.extras?.runs ?? 0;
  // A wide/no-ball carries a one-run penalty; anything beyond it was physically run.
  const runsRun =
    extraType === 'wide' || extraType === 'no-ball' ? Math.max(0, extraRuns - 1) : extraRuns;
  const crossed = (ball.runsBat + (extraType === 'bye' || extraType === 'leg-bye' ? extraRuns : runsRun)) % 2 === 1;
  const overComplete = ball.isLegal && legalBallsAfter % 6 === 0;

  let [a, b] = [striker, nonStriker];
  if (crossed) [a, b] = [b, a];
  if (overComplete) [a, b] = [b, a];
  return { batter: a as string, nonStriker: b as string };
}

export interface BatterLine extends BatterStat {
  strikeRate: number;
}

export function batterLines(state: ScoreState): BatterLine[] {
  return Object.values(state.batters)
    .map((b) => ({ ...b, strikeRate: b.balls > 0 ? round2((b.runs / b.balls) * 100) : 0 }))
    .sort((x, y) => y.runs - x.runs || y.balls - x.balls || x.name.localeCompare(y.name));
}

export interface BowlerLine extends BowlerStat {
  overs: string;
  economy: number;
}

export function bowlerLines(state: ScoreState): BowlerLine[] {
  return Object.values(state.bowlers)
    .map((b) => ({
      ...b,
      overs: formatOvers(b.legalBalls),
      economy: b.legalBalls > 0 ? round2(b.runsConceded / (b.legalBalls / 6)) : 0,
    }))
    .sort((x, y) => y.wickets - x.wickets || x.runsConceded - y.runsConceded);
}

/** Runs still needed, and the rate they must come at, in a chase. */
export function chaseMath(
  state: ScoreState,
  target: number,
  oversPerInnings: number,
): { runsNeeded: number; ballsRemaining: number; requiredRunRate: number } {
  const runsNeeded = Math.max(0, target - state.runs);
  const ballsRemaining = Math.max(0, oversPerInnings * 6 - state.legalBalls);
  return {
    runsNeeded,
    ballsRemaining,
    requiredRunRate: ballsRemaining > 0 ? round2(runsNeeded / (ballsRemaining / 6)) : 0,
  };
}
