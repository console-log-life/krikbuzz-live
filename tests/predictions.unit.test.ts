import { describe, expect, it } from 'vitest';
import {
  ADJACENT_POINTS,
  EXACT_POINTS,
  bucketForRuns,
  buildLeaderboard,
  isAdjacent,
  isBucket,
  pointsFor,
  runsInOver,
} from '../src/core/predictions.js';

describe('bucketForRuns', () => {
  it('maps runs onto the three buckets', () => {
    expect(bucketForRuns(0)).toBe('0-5');
    expect(bucketForRuns(5)).toBe('0-5');
    expect(bucketForRuns(6)).toBe('6-10');
    expect(bucketForRuns(10)).toBe('6-10');
    expect(bucketForRuns(11)).toBe('11+');
    expect(bucketForRuns(36)).toBe('11+');
  });
});

describe('bucket adjacency', () => {
  it('puts 6-10 next to both other buckets', () => {
    expect(isAdjacent('6-10', '0-5')).toBe(true);
    expect(isAdjacent('6-10', '11+')).toBe(true);
    expect(isAdjacent('0-5', '6-10')).toBe(true);
    expect(isAdjacent('11+', '6-10')).toBe(true);
  });

  it('does not treat the two ends as neighbours', () => {
    expect(isAdjacent('0-5', '11+')).toBe(false);
    expect(isAdjacent('11+', '0-5')).toBe(false);
  });

  it('validates bucket strings', () => {
    expect(isBucket('6-10')).toBe(true);
    expect(isBucket('0-6')).toBe(false);
    expect(isBucket(11)).toBe(false);
  });
});

describe('pointsFor', () => {
  it('awards 10 for the exact bucket', () => {
    expect(pointsFor('0-5', '0-5')).toBe(EXACT_POINTS);
    expect(pointsFor('11+', '11+')).toBe(10);
  });

  it('awards 3 for a neighbouring bucket', () => {
    expect(pointsFor('0-5', '6-10')).toBe(ADJACENT_POINTS);
    expect(pointsFor('6-10', '11+')).toBe(3);
    expect(pointsFor('11+', '6-10')).toBe(3);
  });

  it('awards nothing for the far bucket', () => {
    expect(pointsFor('0-5', '11+')).toBe(0);
    expect(pointsFor('11+', '0-5')).toBe(0);
  });
});

describe('runsInOver', () => {
  it('counts every run in the over, extras included', () => {
    const balls = [
      { runsBat: 1, extras: { type: null, runs: 0 } },
      { runsBat: 0, extras: { type: 'wide', runs: 1 } },
      { runsBat: 4, extras: { type: null, runs: 0 } },
      { runsBat: 0, extras: { type: 'leg-bye', runs: 2 } },
      { runsBat: 6, extras: { type: null, runs: 0 } },
    ];
    expect(runsInOver(balls)).toBe(14);
    expect(bucketForRuns(runsInOver(balls))).toBe('11+');
  });

  it('is zero for a maiden', () => {
    expect(runsInOver([{ runsBat: 0, extras: { type: null, runs: 0 } }])).toBe(0);
  });
});

describe('buildLeaderboard', () => {
  it('sorts by points and breaks ties with the earliest prediction', () => {
    const rows = buildLeaderboard([
      { userId: 'b', userName: 'Bhavna', points: 13, predictions: 2, firstPredictionAt: 2_000 },
      { userId: 'a', userName: 'Arun', points: 13, predictions: 3, firstPredictionAt: 1_000 },
      { userId: 'c', userName: 'Chetan', points: 20, predictions: 2, firstPredictionAt: 5_000 },
    ]);

    expect(rows.map((row) => row.userName)).toEqual(['Chetan', 'Arun', 'Bhavna']);
    expect(rows.map((row) => row.rank)).toEqual([1, 2, 3]);
  });

  it('returns an empty board when nobody has predicted', () => {
    expect(buildLeaderboard([])).toEqual([]);
  });
});
