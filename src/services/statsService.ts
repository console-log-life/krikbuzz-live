import { Ball, toBallPayload, type BallPayload } from '../models/ball.js';
import { Match } from '../models/match.js';
import { buildState, type BallInput, type ScoreState } from '../core/scoreboard.js';
import { notFound } from '../util/errors.js';

export interface MatchStats {
  matchId: string;
  matchName: string;
  venue: string;
  status: string;
  cycle: number;
  oversPerInnings: number;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  result: string | null;
  /** State per innings number, rebuilt from the stored balls of this cycle. */
  states: Record<number, ScoreState>;
  /** Balls of the innings in progress, ascending. */
  currentBalls: BallPayload[];
  allBalls: BallPayload[];
}

function toInput(ball: BallPayload): BallInput {
  return {
    isLegal: ball.isLegal,
    runsBat: ball.runsBat,
    extras: { type: (ball.extras.type as BallInput['extras']['type']) ?? null, runs: ball.extras.runs },
    wicket: ball.wicket ? { kind: ball.wicket.kind as never, playerOut: ball.wicket.playerOut } : null,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
  };
}

/**
 * One read of the current match, turned into scoreboard state. Every "Ask the
 * match" tool works from this snapshot, which is why the model never needs
 * database access of its own.
 */
export async function loadMatchStats(matchId: string): Promise<MatchStats> {
  const match = await Match.findById(matchId).lean();
  if (!match) throw notFound(`Match ${matchId} does not exist.`);

  const cycle = match.cycle ?? 1;
  const docs = await Ball.find({ matchId, cycle }).sort({ seq: 1 }).lean();
  const balls = docs.map(toBallPayload);

  const states: Record<number, ScoreState> = {};
  for (const innings of [1, 2]) {
    const subset = balls.filter((ball) => ball.innings === innings);
    if (subset.length > 0 || innings === 1) {
      states[innings] = buildState(subset.map(toInput));
    }
  }

  const currentInnings = match.currentInnings ?? 1;

  return {
    matchId,
    matchName: match.name,
    venue: match.venue ?? 'Krikbuzz Arena',
    status: match.status,
    cycle,
    oversPerInnings: match.oversPerInnings ?? 20,
    currentInnings,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    target: match.target ?? null,
    result: match.result ?? null,
    states,
    currentBalls: balls.filter((ball) => ball.innings === currentInnings),
    allBalls: balls,
  };
}
