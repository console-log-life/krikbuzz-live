import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bowlerForOver,
  isInningsOver,
  newInnings,
  nextDelivery,
  restoreInnings,
} from '../src/sim/engine.js';
import { shapeDelivery, pickOutcome } from '../src/sim/outcomes.js';
import { AWAY_TEAM, HOME_TEAM, bowlersOf } from '../src/sim/teams.js';
import { completedOvers, formatOvers } from '../src/core/scoreboard.js';
import { Simulator } from '../src/sim/simulator.js';
import { Ball } from '../src/models/ball.js';
import { Match } from '../src/models/match.js';
import { Prediction } from '../src/models/prediction.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';

/** A small seeded generator, so a test run is reproducible. */
function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('delivery shapes', () => {
  it('makes wides and no-balls illegal deliveries', () => {
    const rng = seededRng(7);
    expect(shapeDelivery('wide', rng).isLegal).toBe(false);
    expect(shapeDelivery('no-ball', rng).isLegal).toBe(false);
  });

  it('makes byes and leg-byes legal deliveries with no batter runs', () => {
    const rng = seededRng(7);
    const bye = shapeDelivery('bye', rng);
    expect(bye.isLegal).toBe(true);
    expect(bye.runsBat).toBe(0);
    expect(bye.extras.type).toBe('bye');

    const legBye = shapeDelivery('leg-bye', rng);
    expect(legBye.isLegal).toBe(true);
    expect(legBye.extras.runs).toBeGreaterThan(0);
  });

  it('produces every documented outcome over many deliveries', () => {
    const rng = seededRng(99);
    const seen = new Set<string>();
    for (let i = 0; i < 4_000; i += 1) seen.add(pickOutcome(rng));
    expect([...seen].sort()).toEqual(
      ['bye', 'dot', 'four', 'leg-bye', 'no-ball', 'one', 'six', 'three', 'two', 'wicket', 'wide'].sort(),
    );
  });
});

describe('bowler rotation', () => {
  it('uses the back six of the bowling side', () => {
    expect(bowlersOf(AWAY_TEAM)).toHaveLength(6);
    expect(bowlerForOver(AWAY_TEAM, 0)).toBe(AWAY_TEAM.players[5]);
  });

  it('changes the bowler every over and never twice in a row', () => {
    for (let over = 0; over < 20; over += 1) {
      expect(bowlerForOver(AWAY_TEAM, over)).not.toBe(bowlerForOver(AWAY_TEAM, over + 1));
    }
  });

  it('keeps every bowler inside the four over limit of a 20 over innings', () => {
    const counts = new Map<string, number>();
    for (let over = 0; over < 20; over += 1) {
      const bowler = bowlerForOver(AWAY_TEAM, over);
      counts.set(bowler, (counts.get(bowler) ?? 0) + 1);
    }
    for (const count of counts.values()) expect(count).toBeLessThanOrEqual(4);
  });
});

describe('nextDelivery', () => {
  it('is deterministic for a given seed', () => {
    const runA = nextDelivery(newInnings(1, HOME_TEAM, AWAY_TEAM, 20), seededRng(42));
    const runB = nextDelivery(newInnings(1, HOME_TEAM, AWAY_TEAM, 20), seededRng(42));
    expect(runA.ball).toEqual(runB.ball);
    expect(runA.score).toEqual(runB.score);
  });

  it('opens with the top two batters and the first bowler', () => {
    const result = nextDelivery(newInnings(1, HOME_TEAM, AWAY_TEAM, 20), seededRng(1));
    expect(result.ball.batter).toBe(HOME_TEAM.players[0]);
    expect(result.ball.nonStriker).toBe(HOME_TEAM.players[1]);
    expect(result.ball.bowler).toBe(AWAY_TEAM.players[5]);
    expect(result.ball.over).toBe(0);
    expect(result.ball.innings).toBe(1);
  });

  it('bowls exactly six legal balls per over however many extras there are', () => {
    const rng = seededRng(2024);
    let runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, 20);
    let overEnds = 0;
    let deliveries = 0;

    while (completedOvers(runtime.state.legalBalls) < 3 && deliveries < 200) {
      const result = nextDelivery(runtime, rng);
      deliveries += 1;
      // An extra keeps the over number it was bowled in.
      expect(result.ball.over).toBe(completedOvers(runtime.state.legalBalls));
      if (!result.ball.isLegal) {
        expect(result.runtime.state.legalBalls).toBe(runtime.state.legalBalls);
      }
      if (result.overComplete) overEnds += 1;
      runtime = result.runtime;
      if (result.inningsComplete) break;
    }

    expect(runtime.state.legalBalls % 6).toBe(0);
    expect(overEnds).toBeGreaterThanOrEqual(1);
  });

  it('brings in a new batter after a wicket', () => {
    const runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, 20);
    // Force a wicket by driving the engine until one falls.
    const rng = seededRng(5);
    let current = runtime;
    for (let i = 0; i < 300; i += 1) {
      const result = nextDelivery(current, rng);
      if (result.ball.wicket) {
        const batters = [result.runtime.striker, result.runtime.nonStriker];
        expect(batters).not.toContain(result.ball.wicket.playerOut);
        expect(result.runtime.nextBatterIndex).toBe(current.nextBatterIndex + 1);
        return;
      }
      current = result.runtime;
      if (result.inningsComplete) break;
    }
    throw new Error('no wicket fell in 300 deliveries');
  });

  it('ends the innings after the allotted overs', () => {
    const rng = seededRng(11);
    let runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, 2);
    let result = nextDelivery(runtime, rng);
    let guard = 0;
    while (!result.inningsComplete && guard < 200) {
      runtime = result.runtime;
      result = nextDelivery(runtime, rng);
      guard += 1;
    }
    expect(result.inningsComplete).toBe(true);
    expect(['overs', 'all-out']).toContain(result.inningsEndReason);
    if (result.inningsEndReason === 'overs') {
      expect(formatOvers(result.runtime.state.legalBalls)).toBe('2.0');
    }
  });

  it('ends the innings when the target is passed', () => {
    const runtime = newInnings(2, AWAY_TEAM, HOME_TEAM, 20, 2);
    const rng = seededRng(3);
    let current = runtime;
    for (let i = 0; i < 100; i += 1) {
      const result = nextDelivery(current, rng);
      if (result.inningsComplete) {
        expect(result.inningsEndReason).toBe('target-chased');
        expect(result.runtime.state.runs).toBeGreaterThanOrEqual(2);
        return;
      }
      current = result.runtime;
    }
    throw new Error('target was never chased down');
  });

  it('treats ten wickets as all out', () => {
    const runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, 20);
    expect(isInningsOver({ ...runtime, state: { ...runtime.state, wickets: 10 } })).toBe(true);
    expect(isInningsOver({ ...runtime, state: { ...runtime.state, wickets: 9 } })).toBe(false);
  });
});

describe('restoreInnings', () => {
  it('rebuilds the same state from stored balls', () => {
    const rng = seededRng(77);
    let runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, 20);
    const balls = [];
    for (let i = 0; i < 30; i += 1) {
      const result = nextDelivery(runtime, rng);
      balls.push(result.ball);
      runtime = result.runtime;
      if (result.inningsComplete) break;
    }

    const restored = restoreInnings(newInnings(1, HOME_TEAM, AWAY_TEAM, 20), balls);
    expect(restored.state).toEqual(runtime.state);
    expect(restored.striker).toBe(runtime.striker);
    expect(restored.nonStriker).toBe(runtime.nonStriker);
  });
});

describe('simulator against the database', () => {
  beforeAll(async () => {
    await useTestDb();
  });

  afterAll(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await clearDb();
    await seedMatch({ oversPerInnings: 1 });
  });

  it('assigns a strictly increasing seq and stores a score snapshot', async () => {
    const simulator = new Simulator(TEST_MATCH_ID, 20, seededRng(8));
    await simulator.init();

    for (let i = 0; i < 12; i += 1) await simulator.bowlOne();

    const balls = await Ball.find({ matchId: TEST_MATCH_ID }).sort({ seq: 1 }).lean();
    expect(balls.map((ball) => ball.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    const last = balls[balls.length - 1];
    expect(last?.score).toBeTruthy();
    expect(typeof last?.score?.overs).toBe('string');
    expect(last?.score?.runs).toBeGreaterThanOrEqual(0);
  });

  it('keeps seq increasing across a new match cycle', async () => {
    // One over per innings, so a whole match finishes in a handful of deliveries.
    const simulator = new Simulator(TEST_MATCH_ID, 1, seededRng(21));
    await simulator.init();

    let guard = 0;
    while (simulator.currentCycle === 1 && guard < 120) {
      await simulator.bowlOne();
      guard += 1;
    }

    expect(simulator.currentCycle).toBe(2);

    const match = await Match.findById(TEST_MATCH_ID).lean();
    expect(match?.cycle).toBe(2);
    expect(match?.status).toBe('live');
    expect(match?.currentInnings).toBe(1);

    // The new cycle continues the same counter.
    const before = await Ball.countDocuments({ matchId: TEST_MATCH_ID });
    const nextSeqValue = await simulator.bowlOne();
    expect(nextSeqValue).toBe(before + 1);

    const seqs = (await Ball.find({ matchId: TEST_MATCH_ID }).sort({ seq: 1 }).lean()).map(
      (ball) => ball.seq,
    );
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]).toBeGreaterThan(seqs[i - 1] as number);
    }
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('sets a target for the second innings', async () => {
    const simulator = new Simulator(TEST_MATCH_ID, 1, seededRng(33));
    await simulator.init();

    let guard = 0;
    while (simulator.innings.innings === 1 && guard < 60) {
      await simulator.bowlOne();
      guard += 1;
    }

    expect(simulator.innings.innings).toBe(2);
    expect(simulator.innings.target).toBeGreaterThan(0);
    const match = await Match.findById(TEST_MATCH_ID).lean();
    expect(match?.currentInnings).toBe(2);
    expect(match?.target).toBe(simulator.innings.target);
  });

  it('clears the previous game\'s predictions when a new cycle starts', async () => {
    const simulator = new Simulator(TEST_MATCH_ID, 1, seededRng(44));
    await simulator.init();

    await Prediction.create({
      matchId: TEST_MATCH_ID,
      cycle: 1,
      userId: '507f1f77bcf86cd799439011',
      userName: 'Old Fan',
      innings: 1,
      over: 0,
      bucket: '0-5',
    });

    let guard = 0;
    while (simulator.currentCycle === 1 && guard < 120) {
      await simulator.bowlOne();
      guard += 1;
    }

    expect(await Prediction.countDocuments({ matchId: TEST_MATCH_ID })).toBe(0);
  });

  it('restores its state from the database after a restart', async () => {
    const first = new Simulator(TEST_MATCH_ID, 20, seededRng(55));
    await first.init();
    for (let i = 0; i < 10; i += 1) await first.bowlOne();
    const runsBefore = first.innings.state.runs;
    const strikerBefore = first.innings.striker;

    const second = new Simulator(TEST_MATCH_ID, 20, seededRng(55));
    await second.init();

    expect(second.innings.state.runs).toBe(runsBefore);
    expect(second.innings.striker).toBe(strikerBefore);
    expect(second.innings.state.legalBalls).toBe(first.innings.state.legalBalls);
  });
});
