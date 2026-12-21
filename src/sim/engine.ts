import {
  applyBall,
  completedOvers,
  emptyState,
  legalBallsInOver,
  rotateStrike,
  snapshot,
  type BallInput,
  type ScoreSnapshot,
  type ScoreState,
  type WicketKind,
} from '../core/scoreboard.js';
import { bowlersOf, type TeamSeed } from './teams.js';
import { pickOutcome, shapeDelivery, type OutcomeKind, type Rng } from './outcomes.js';

export interface InningsRuntime {
  innings: number;
  battingTeam: TeamSeed;
  bowlingTeam: TeamSeed;
  oversPerInnings: number;
  /** Runs needed to win, in the second innings. */
  target: number | null;
  state: ScoreState;
  striker: string;
  nonStriker: string;
  /** Index of the next batter to walk in. Openers are 0 and 1. */
  nextBatterIndex: number;
}

export interface DeliveryMeta {
  innings: number;
  over: number;
  ballInOver: number;
  battingTeam: string;
  bowlingTeam: string;
}

export interface DeliveryResult {
  ball: BallInput & DeliveryMeta;
  score: ScoreSnapshot;
  runtime: InningsRuntime;
  overComplete: boolean;
  inningsComplete: boolean;
  inningsEndReason: 'overs' | 'all-out' | 'target-chased' | null;
  outcome: OutcomeKind;
}

export function newInnings(
  innings: number,
  battingTeam: TeamSeed,
  bowlingTeam: TeamSeed,
  oversPerInnings: number,
  target: number | null = null,
): InningsRuntime {
  return {
    innings,
    battingTeam,
    bowlingTeam,
    oversPerInnings,
    target,
    state: emptyState(),
    striker: battingTeam.players[0] ?? 'Batter 1',
    nonStriker: battingTeam.players[1] ?? 'Batter 2',
    nextBatterIndex: 2,
  };
}

/** Whoever bowls this over. Rotating by over index means nobody bowls two in a row. */
export function bowlerForOver(team: TeamSeed, over: number): string {
  const options = bowlersOf(team);
  if (options.length === 0) return team.players[0] ?? 'Bowler';
  return options[over % options.length] as string;
}

export function isInningsOver(runtime: InningsRuntime): boolean {
  const { state, oversPerInnings, target } = runtime;
  if (state.wickets >= 10) return true;
  if (completedOvers(state.legalBalls) >= oversPerInnings) return true;
  if (target !== null && state.runs >= target) return true;
  return false;
}

/**
 * Bowls one delivery. Nothing here touches the database or the clock: the same
 * runtime and the same `rng` always produce the same ball, which is what makes
 * the simulator testable.
 */
export function nextDelivery(runtime: InningsRuntime, rng: Rng = Math.random): DeliveryResult {
  const legalBefore = runtime.state.legalBalls;
  const over = completedOvers(legalBefore);
  const inOver = legalBallsInOver(legalBefore);
  const bowler = bowlerForOver(runtime.bowlingTeam, over);

  const outcome = pickOutcome(rng);
  const shape = shapeDelivery(outcome, rng);

  const wicketKind: WicketKind | null = shape.wicketKind;
  // A run-out can take either batter; every other dismissal takes the striker.
  const playerOut =
    wicketKind === 'run-out' && rng() < 0.4 ? runtime.nonStriker : runtime.striker;

  const ball: BallInput & DeliveryMeta = {
    innings: runtime.innings,
    over,
    // An extra does not advance the over, so it keeps the position it was bowled at.
    ballInOver: shape.isLegal ? inOver + 1 : inOver,
    isLegal: shape.isLegal,
    runsBat: shape.runsBat,
    extras: shape.extras,
    wicket: wicketKind ? { kind: wicketKind, playerOut } : null,
    batter: runtime.striker,
    nonStriker: runtime.nonStriker,
    bowler,
    battingTeam: runtime.battingTeam.name,
    bowlingTeam: runtime.bowlingTeam.name,
  };

  const state = applyBall(runtime.state, ball);
  const overComplete = ball.isLegal && state.legalBalls % 6 === 0;

  // Strike first (runs and the end of an over both swap the ends), then replace
  // whoever was dismissed, wherever the rotation left them.
  let { batter: striker, nonStriker } = rotateStrike(
    runtime.striker,
    runtime.nonStriker,
    ball,
    state.legalBalls,
  );
  let nextBatterIndex = runtime.nextBatterIndex;

  if (ball.wicket) {
    const incoming = runtime.battingTeam.players[nextBatterIndex];
    if (incoming) {
      nextBatterIndex += 1;
      if (striker === ball.wicket.playerOut) striker = incoming;
      else if (nonStriker === ball.wicket.playerOut) nonStriker = incoming;
    }
  }

  const nextRuntime: InningsRuntime = {
    ...runtime,
    state,
    striker,
    nonStriker,
    nextBatterIndex,
  };

  const inningsComplete = isInningsOver(nextRuntime);
  let reason: DeliveryResult['inningsEndReason'] = null;
  if (inningsComplete) {
    if (nextRuntime.target !== null && state.runs >= nextRuntime.target) reason = 'target-chased';
    else if (state.wickets >= 10) reason = 'all-out';
    else reason = 'overs';
  }

  return {
    ball,
    score: snapshot(state),
    runtime: nextRuntime,
    overComplete,
    inningsComplete,
    inningsEndReason: reason,
    outcome,
  };
}

/** Rebuilds the runtime from balls already stored, after a restart. */
export function restoreInnings(
  base: InningsRuntime,
  balls: readonly (BallInput & { innings: number })[],
): InningsRuntime {
  let runtime = base;
  for (const ball of balls) {
    const state = applyBall(runtime.state, ball);
    let { batter: striker, nonStriker } = rotateStrike(
      ball.batter,
      ball.nonStriker,
      ball,
      state.legalBalls,
    );
    let nextBatterIndex = runtime.nextBatterIndex;
    if (ball.wicket) {
      const incoming = runtime.battingTeam.players[nextBatterIndex];
      if (incoming) {
        nextBatterIndex += 1;
        if (striker === ball.wicket.playerOut) striker = incoming;
        else if (nonStriker === ball.wicket.playerOut) nonStriker = incoming;
      }
    }
    runtime = { ...runtime, state, striker, nonStriker, nextBatterIndex };
  }
  return runtime;
}

export type { ScoreSnapshot, ScoreState };
