import { describe, expect, it } from 'vitest';
import {
  MAX_PCT,
  MIN_PCT,
  PAR_SCORE,
  RESOURCES,
  chaseSigma,
  expectedRemainingRuns,
  findTurningPoints,
  logistic,
  projectedTotal,
  resourcesRemaining,
  winProbability,
  type WinProbabilityPoint,
} from '../src/core/winProbability.js';

const T20 = 20;

function chase(runs: number, wickets: number, legalBalls: number, target: number) {
  return winProbability({ innings: 2, runs, wickets, legalBalls, oversPerInnings: T20, target });
}

function firstInnings(runs: number, wickets: number, legalBalls: number) {
  return winProbability({ innings: 1, runs, wickets, legalBalls, oversPerInnings: T20, target: null });
}

describe('resource table', () => {
  it('is 100 at the start of an innings and 0 at the end', () => {
    expect(RESOURCES[20]?.[0]).toBe(100);
    expect(RESOURCES[0]?.[0]).toBe(0);
    expect(resourcesRemaining(120, 0)).toBe(100);
    expect(resourcesRemaining(0, 0)).toBe(0);
    expect(resourcesRemaining(0, 9)).toBe(0);
  });

  it('never rises when a wicket falls', () => {
    for (let overs = 0; overs <= 20; overs += 1) {
      for (let wickets = 0; wickets < 9; wickets += 1) {
        const row = RESOURCES[overs];
        expect(row?.[wickets + 1]).toBeLessThanOrEqual(row?.[wickets] as number);
      }
    }
  });

  it('never rises as overs are used up', () => {
    for (let wickets = 0; wickets <= 9; wickets += 1) {
      for (let overs = 0; overs < 20; overs += 1) {
        expect(RESOURCES[overs]?.[wickets]).toBeLessThanOrEqual(
          RESOURCES[overs + 1]?.[wickets] as number,
        );
      }
    }
  });

  it('interpolates between whole overs, so it moves on every ball', () => {
    const tenOvers = resourcesRemaining(60, 0);
    const tenOversAndThreeBalls = resourcesRemaining(63, 0);
    const elevenOvers = resourcesRemaining(66, 0);
    expect(tenOvers).toBeLessThan(tenOversAndThreeBalls);
    expect(tenOversAndThreeBalls).toBeLessThan(elevenOvers);
    expect(tenOvers).toBeCloseTo(RESOURCES[10]?.[0] as number, 5);
  });

  it('treats more than nine wickets as nine', () => {
    expect(resourcesRemaining(60, 12)).toBe(resourcesRemaining(60, 9));
  });
});

describe('supporting maths', () => {
  it('has a logistic curve centred on a half', () => {
    expect(logistic(0)).toBe(0.5);
    expect(logistic(5)).toBeGreaterThan(0.99);
    expect(logistic(-5)).toBeLessThan(0.01);
  });

  it('narrows the chase curve as the innings runs out', () => {
    expect(chaseSigma(120)).toBeGreaterThan(chaseSigma(12));
    expect(chaseSigma(0)).toBe(4);
  });

  it('values a full set of resources at about a par score', () => {
    expect(expectedRemainingRuns(120, 0)).toBeCloseTo(PAR_SCORE, 5);
    expect(expectedRemainingRuns(0, 0)).toBe(0);
  });

  it('projects a first-innings total from the score plus the resources left', () => {
    const halfway = projectedTotal({ runs: 80, wickets: 2, legalBalls: 60, oversPerInnings: T20 });
    expect(halfway).toBeGreaterThan(80);
    expect(halfway).toBeLessThan(250);
    // With no balls left, the projection is just the score.
    expect(projectedTotal({ runs: 150, wickets: 4, legalBalls: 120, oversPerInnings: T20 })).toBe(150);
  });
});

describe('win probability in a chase', () => {
  it('is even when the runs needed match the resources left', () => {
    // Half the innings gone, no wicket down: resources are worth about 102 runs.
    const needed = Math.round(expectedRemainingRuns(60, 0));
    const even = chase(100, 0, 60, 100 + needed);
    expect(even.battingTeamPct).toBeGreaterThanOrEqual(49);
    expect(even.battingTeamPct).toBeLessThanOrEqual(51);
  });

  it('always has the two sides adding up to 100', () => {
    for (const balls of [0, 1, 37, 60, 119]) {
      for (const wickets of [0, 3, 7, 9]) {
        const result = chase(80, wickets, balls, 150);
        expect(result.battingTeamPct + result.bowlingTeamPct).toBe(100);
      }
    }
  });

  it('falls for the batting side when a wicket goes down', () => {
    const before = chase(100, 3, 72, 160);
    const after = chase(100, 4, 72, 160);
    expect(after.battingTeamPct).toBeLessThan(before.battingTeamPct);
  });

  it('rises for the batting side when a six is hit', () => {
    const before = chase(100, 3, 72, 160);
    const after = chase(106, 3, 73, 160);
    expect(after.battingTeamPct).toBeGreaterThan(before.battingTeamPct);
  });

  it('falls when a dot ball is bowled in a tight chase', () => {
    const before = chase(140, 4, 108, 160);
    const after = chase(140, 4, 109, 160);
    expect(after.battingTeamPct).toBeLessThan(before.battingTeamPct);
  });

  it('is nearly certain when a long way ahead, but never certain', () => {
    const cruising = chase(150, 1, 72, 160);
    expect(cruising.battingTeamPct).toBeGreaterThan(90);
    expect(cruising.battingTeamPct).toBeLessThanOrEqual(MAX_PCT);
  });

  it('is nearly hopeless when far behind, but never zero', () => {
    const hopeless = chase(40, 8, 108, 200);
    expect(hopeless.battingTeamPct).toBeLessThan(10);
    expect(hopeless.battingTeamPct).toBeGreaterThanOrEqual(MIN_PCT);
  });

  it('is 100 the moment the target is passed', () => {
    expect(chase(160, 5, 100, 160)).toEqual({ battingTeamPct: 100, bowlingTeamPct: 0 });
    expect(chase(161, 9, 119, 160).battingTeamPct).toBe(100);
  });

  it('is 0 when the side is all out short of the target', () => {
    expect(chase(120, 10, 100, 160)).toEqual({ battingTeamPct: 0, bowlingTeamPct: 100 });
  });

  it('is 0 when the overs run out short of the target', () => {
    expect(chase(158, 6, 120, 160)).toEqual({ battingTeamPct: 0, bowlingTeamPct: 100 });
  });

  it('gets harder as the required rate climbs', () => {
    const needTen = chase(100, 3, 60, 200);
    const needSix = chase(100, 3, 60, 160);
    expect(needTen.battingTeamPct).toBeLessThan(needSix.battingTeamPct);
  });

  it('values wickets in hand at the same score', () => {
    const twoDown = chase(100, 2, 72, 160);
    const sevenDown = chase(100, 7, 72, 160);
    expect(sevenDown.battingTeamPct).toBeLessThan(twoDown.battingTeamPct);
  });
});

describe('win probability in the first innings', () => {
  it('starts close to even', () => {
    const start = firstInnings(0, 0, 0);
    expect(start.battingTeamPct).toBeGreaterThanOrEqual(49);
    expect(start.battingTeamPct).toBeLessThanOrEqual(51);
  });

  it('rises with a fast start and falls with early wickets', () => {
    const flying = firstInnings(60, 0, 24);
    const struggling = firstInnings(20, 4, 24);
    expect(flying.battingTeamPct).toBeGreaterThan(55);
    expect(struggling.battingTeamPct).toBeLessThan(45);
  });

  it('drops when a wicket falls with nothing else changed', () => {
    const before = firstInnings(90, 2, 72);
    const after = firstInnings(90, 3, 72);
    expect(after.battingTeamPct).toBeLessThan(before.battingTeamPct);
  });

  it('stays inside the clamp at the extremes', () => {
    expect(firstInnings(250, 0, 100).battingTeamPct).toBe(MAX_PCT);
    expect(firstInnings(5, 9, 100).battingTeamPct).toBe(MIN_PCT);
  });

  it('ignores a target it has not been given', () => {
    const withoutTarget = winProbability({
      innings: 1,
      runs: 90,
      wickets: 2,
      legalBalls: 60,
      oversPerInnings: T20,
      target: null,
    });
    expect(withoutTarget.battingTeamPct).toBeGreaterThan(0);
    expect(withoutTarget.battingTeamPct + withoutTarget.bowlingTeamPct).toBe(100);
  });
});

describe('turning points', () => {
  const point = (
    seq: number,
    battingTeamPct: number,
    innings = 1,
  ): WinProbabilityPoint => ({
    seq,
    innings,
    over: Math.floor((seq - 1) / 6),
    ballInOver: ((seq - 1) % 6) + 1,
    battingTeamPct,
    bowlingTeamPct: 100 - battingTeamPct,
    battingTeam: 'Gwalior Gladiators',
  });

  it('picks the three largest swings, biggest first', () => {
    const series = [
      point(1, 50),
      point(2, 52),
      point(3, 38), // -14
      point(4, 40),
      point(5, 62), // +22
      point(6, 60),
      point(7, 42), // -18
    ];
    const turning = findTurningPoints(series);
    expect(turning.map((t) => t.seq)).toEqual([5, 7, 3]);
    expect(turning[0]?.swing).toBe(22);
    expect(turning[1]?.swing).toBe(-18);
    expect(turning[2]).toMatchObject({ swing: -14, before: 52, after: 38 });
  });

  it('ignores the jump between innings', () => {
    const series = [point(1, 60, 1), point(2, 20, 2), point(3, 30, 2)];
    const turning = findTurningPoints(series);
    expect(turning.map((t) => t.seq)).toEqual([3]);
  });

  it('returns nothing for a flat or empty series', () => {
    expect(findTurningPoints([])).toEqual([]);
    expect(findTurningPoints([point(1, 50), point(2, 50)])).toEqual([]);
  });

  it('honours the requested count', () => {
    const series = [point(1, 50), point(2, 60), point(3, 40), point(4, 70)];
    expect(findTurningPoints(series, 1)).toHaveLength(1);
    expect(findTurningPoints(series, 10).length).toBeLessThanOrEqual(3);
  });
});
