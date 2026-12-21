import { describe, expect, it } from 'vitest';
import {
  applyBall,
  batterLines,
  bowlerLines,
  buildState,
  chaseMath,
  completedOvers,
  emptyState,
  formatOvers,
  legalBallsInOver,
  rotateStrike,
  runRate,
  snapshot,
  type BallInput,
} from '../src/core/scoreboard.js';

const STRIKER = 'R. Deshmukh';
const NON_STRIKER = 'A. Sethi';
const BOWLER = 'C. Nayak';

function ball(overrides: Partial<BallInput> = {}): BallInput {
  return {
    isLegal: true,
    runsBat: 0,
    extras: { type: null, runs: 0 },
    wicket: null,
    batter: STRIKER,
    nonStriker: NON_STRIKER,
    bowler: BOWLER,
    ...overrides,
  };
}

describe('over notation', () => {
  it('splits legal balls into completed overs and balls in the over', () => {
    expect(completedOvers(75)).toBe(12);
    expect(legalBallsInOver(75)).toBe(3);
    expect(formatOvers(75)).toBe('12.3');
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(6)).toBe('1.0');
  });
});

describe('run rate', () => {
  it('is runs divided by overs, to two decimals', () => {
    expect(runRate(75, 54)).toBe(8.33);
    expect(runRate(60, 60)).toBe(6);
    expect(runRate(10, 7)).toBe(8.57);
  });

  it('is zero before a legal ball has been bowled', () => {
    expect(runRate(5, 0)).toBe(0);
  });
});

describe('applyBall', () => {
  it('does not mutate the state it is given', () => {
    const start = emptyState();
    const next = applyBall(start, ball({ runsBat: 4 }));
    expect(start.runs).toBe(0);
    expect(start.legalBalls).toBe(0);
    expect(next.runs).toBe(4);
  });

  it('counts runs off the bat for the team and the batter', () => {
    const state = applyBall(emptyState(), ball({ runsBat: 4 }));
    expect(state.runs).toBe(4);
    expect(state.legalBalls).toBe(1);
    expect(state.fours).toBe(1);
    expect(state.batters[STRIKER]?.runs).toBe(4);
    expect(state.batters[STRIKER]?.balls).toBe(1);
    expect(state.batters[STRIKER]?.fours).toBe(1);
    expect(state.bowlers[BOWLER]?.runsConceded).toBe(4);
    expect(state.bowlers[BOWLER]?.legalBalls).toBe(1);
  });

  it('treats a wide as an illegal ball that does not advance the over', () => {
    const state = applyBall(emptyState(), ball({ isLegal: false, extras: { type: 'wide', runs: 1 } }));
    expect(state.runs).toBe(1);
    expect(state.extras).toBe(1);
    expect(state.legalBalls).toBe(0);
    expect(formatOvers(state.legalBalls)).toBe('0.0');
    // A wide is not a ball faced and earns the batter nothing.
    expect(state.batters[STRIKER]?.balls).toBe(0);
    expect(state.batters[STRIKER]?.runs).toBe(0);
    // It is charged to the bowler.
    expect(state.bowlers[BOWLER]?.runsConceded).toBe(1);
    expect(state.bowlers[BOWLER]?.legalBalls).toBe(0);
  });

  it('treats a no-ball as illegal but still credits runs hit off it', () => {
    const state = applyBall(
      emptyState(),
      ball({ isLegal: false, runsBat: 4, extras: { type: 'no-ball', runs: 1 } }),
    );
    expect(state.runs).toBe(5);
    expect(state.extras).toBe(1);
    expect(state.legalBalls).toBe(0);
    expect(state.batters[STRIKER]?.runs).toBe(4);
    expect(state.batters[STRIKER]?.balls).toBe(1);
    expect(state.bowlers[BOWLER]?.runsConceded).toBe(5);
  });

  it('counts byes and leg-byes as team runs but not batter runs', () => {
    const byes = applyBall(emptyState(), ball({ extras: { type: 'bye', runs: 4 } }));
    expect(byes.runs).toBe(4);
    expect(byes.legalBalls).toBe(1);
    expect(byes.batters[STRIKER]?.runs).toBe(0);
    expect(byes.batters[STRIKER]?.balls).toBe(1);
    // Byes are not the bowler's fault.
    expect(byes.bowlers[BOWLER]?.runsConceded).toBe(0);

    const legByes = applyBall(emptyState(), ball({ extras: { type: 'leg-bye', runs: 2 } }));
    expect(legByes.runs).toBe(2);
    expect(legByes.batters[STRIKER]?.runs).toBe(0);
    expect(legByes.bowlers[BOWLER]?.runsConceded).toBe(0);
  });

  it('records a wicket and credits the bowler when the dismissal is theirs', () => {
    const state = applyBall(
      emptyState(),
      ball({ wicket: { kind: 'bowled', playerOut: STRIKER } }),
    );
    expect(state.wickets).toBe(1);
    expect(state.batters[STRIKER]?.out).toBe(true);
    expect(state.batters[STRIKER]?.dismissal).toBe('bowled');
    expect(state.bowlers[BOWLER]?.wickets).toBe(1);
  });

  it('does not credit the bowler with a run-out', () => {
    const state = applyBall(
      emptyState(),
      ball({ wicket: { kind: 'run-out', playerOut: NON_STRIKER } }),
    );
    expect(state.wickets).toBe(1);
    expect(state.batters[NON_STRIKER]?.out).toBe(true);
    expect(state.bowlers[BOWLER]?.wickets).toBe(0);
  });

  it('rolls the over over only after six legal balls', () => {
    let state = emptyState();
    // Two wides and six legal balls: the over completes on the sixth legal ball.
    const deliveries: BallInput[] = [
      ball({ isLegal: false, extras: { type: 'wide', runs: 1 } }),
      ball({ runsBat: 1 }),
      ball({ runsBat: 0 }),
      ball({ isLegal: false, extras: { type: 'no-ball', runs: 1 } }),
      ball({ runsBat: 2 }),
      ball({ runsBat: 0 }),
      ball({ runsBat: 6 }),
      ball({ runsBat: 0 }),
    ];
    for (const delivery of deliveries) state = applyBall(state, delivery);

    expect(state.legalBalls).toBe(6);
    expect(formatOvers(state.legalBalls)).toBe('1.0');
    expect(state.runs).toBe(11);
    expect(state.extras).toBe(2);
    expect(snapshot(state)).toEqual({ runs: 11, wickets: 0, overs: '1.0', runRate: 11 });
  });
});

describe('buildState', () => {
  it('replays an innings to the same state one ball at a time', () => {
    const deliveries = [
      ball({ runsBat: 1 }),
      ball({ runsBat: 4 }),
      ball({ isLegal: false, extras: { type: 'wide', runs: 2 } }),
      ball({ wicket: { kind: 'caught', playerOut: STRIKER } }),
    ];
    const replayed = buildState(deliveries);
    const stepwise = deliveries.reduce((state, delivery) => applyBall(state, delivery), emptyState());
    expect(replayed).toEqual(stepwise);
    expect(replayed.runs).toBe(7);
    expect(replayed.wickets).toBe(1);
  });
});

describe('rotateStrike', () => {
  it('swaps the ends on an odd number of runs', () => {
    const result = rotateStrike(STRIKER, NON_STRIKER, ball({ runsBat: 1 }), 1);
    expect(result.batter).toBe(NON_STRIKER);
    expect(result.nonStriker).toBe(STRIKER);
  });

  it('keeps the ends on an even number of runs', () => {
    const result = rotateStrike(STRIKER, NON_STRIKER, ball({ runsBat: 2 }), 1);
    expect(result.batter).toBe(STRIKER);
  });

  it('swaps the ends at the end of an over', () => {
    const result = rotateStrike(STRIKER, NON_STRIKER, ball({ runsBat: 0 }), 6);
    expect(result.batter).toBe(NON_STRIKER);
  });

  it('swaps twice, and so not at all, on a single off the last ball of an over', () => {
    const result = rotateStrike(STRIKER, NON_STRIKER, ball({ runsBat: 1 }), 6);
    expect(result.batter).toBe(STRIKER);
  });

  it('ignores the penalty run on a wide when deciding whether the batters crossed', () => {
    const stayed = rotateStrike(
      STRIKER,
      NON_STRIKER,
      ball({ isLegal: false, extras: { type: 'wide', runs: 1 } }),
      0,
    );
    expect(stayed.batter).toBe(STRIKER);

    const crossed = rotateStrike(
      STRIKER,
      NON_STRIKER,
      ball({ isLegal: false, extras: { type: 'wide', runs: 2 } }),
      0,
    );
    expect(crossed.batter).toBe(NON_STRIKER);
  });
});

describe('scorecard lines', () => {
  it('orders batters by runs and computes a strike rate', () => {
    let state = emptyState();
    state = applyBall(state, ball({ runsBat: 6 }));
    state = applyBall(state, ball({ runsBat: 6 }));
    state = applyBall(state, ball({ batter: NON_STRIKER, nonStriker: STRIKER, runsBat: 1 }));
    const lines = batterLines(state);
    expect(lines[0]?.name).toBe(STRIKER);
    expect(lines[0]?.runs).toBe(12);
    expect(lines[0]?.strikeRate).toBe(600);
  });

  it('computes bowler overs and economy', () => {
    let state = emptyState();
    for (let i = 0; i < 6; i += 1) state = applyBall(state, ball({ runsBat: 1 }));
    const lines = bowlerLines(state);
    expect(lines[0]?.overs).toBe('1.0');
    expect(lines[0]?.economy).toBe(6);
  });
});

describe('chaseMath', () => {
  it('reports runs needed, balls left and the required rate', () => {
    const state = { ...emptyState(), runs: 100, legalBalls: 90 };
    expect(chaseMath(state, 161, 20)).toEqual({
      runsNeeded: 61,
      ballsRemaining: 30,
      requiredRunRate: 12.2,
    });
  });
});
