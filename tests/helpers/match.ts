import { Ball } from '../../src/models/ball.js';
import { Match } from '../../src/models/match.js';
import { AWAY_TEAM, HOME_TEAM } from '../../src/sim/teams.js';
import { applyBall, emptyState, snapshot, type ScoreState } from '../../src/core/scoreboard.js';

export const TEST_MATCH_ID = 'demo';

export async function seedMatch(overrides: Record<string, unknown> = {}): Promise<void> {
  await Match.create({
    _id: TEST_MATCH_ID,
    name: `${HOME_TEAM.name} vs ${AWAY_TEAM.name}`,
    oversPerInnings: 20,
    status: 'live',
    cycle: 1,
    teams: { home: HOME_TEAM, away: AWAY_TEAM },
    currentInnings: 1,
    battingTeam: HOME_TEAM.name,
    bowlingTeam: AWAY_TEAM.name,
    ballIntervalMs: 2500,
    ...overrides,
  });
}

export interface SeedBallOptions {
  seq: number;
  innings?: number;
  over?: number;
  ballInOver?: number;
  runsBat?: number;
  extras?: { type: string | null; runs: number };
  wicket?: { kind: string; playerOut: string } | null;
  isLegal?: boolean;
  cycle?: number;
}

/** Inserts balls directly, with a running score snapshot, for route-level tests. */
export async function seedBalls(options: SeedBallOptions[]): Promise<void> {
  let state: ScoreState = emptyState();
  for (const option of options) {
    const input = {
      isLegal: option.isLegal ?? true,
      runsBat: option.runsBat ?? 0,
      extras: option.extras ?? { type: null, runs: 0 },
      wicket: option.wicket ?? null,
      batter: HOME_TEAM.players[0] as string,
      nonStriker: HOME_TEAM.players[1] as string,
      bowler: AWAY_TEAM.players[5] as string,
    };
    state = applyBall(state, input as never);
    await Ball.create({
      matchId: TEST_MATCH_ID,
      seq: option.seq,
      cycle: option.cycle ?? 1,
      innings: option.innings ?? 1,
      over: option.over ?? 0,
      ballInOver: option.ballInOver ?? 1,
      battingTeam: HOME_TEAM.name,
      bowlingTeam: AWAY_TEAM.name,
      timestamp: new Date(),
      score: snapshot(state),
      ...input,
    });
  }
}
