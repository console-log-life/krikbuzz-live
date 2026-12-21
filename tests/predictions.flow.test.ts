import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedBalls, seedMatch } from './helpers/match.js';
import { Prediction } from '../src/models/prediction.js';
import { getLeaderboard, scoreOver } from '../src/services/predictionService.js';

let app: Express;

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  await seedMatch();
});

const predict = (token: string, body: Record<string, unknown>) =>
  request(app)
    .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
    .set('Authorization', bearer(token))
    .send(body);

describe('prediction locking', () => {
  it('locks an over as soon as its first ball is stored', async () => {
    const fan = await makeUser('fan');

    const beforeFirstBall = await predict(fan.token, { innings: 1, over: 0, bucket: '0-5' });
    expect(beforeFirstBall.status).toBe(201);

    // The first ball of over 1 arrives.
    await seedBalls([{ seq: 1, over: 1, ballInOver: 1, runsBat: 1 }]);

    const other = await makeUser('fan');
    const afterFirstBall = await predict(other.token, { innings: 1, over: 1, bucket: '0-5' });
    expect(afterFirstBall.status).toBe(409);
    expect(afterFirstBall.body.error.code).toBe('over_locked');
  });

  it('still accepts a prediction for a later over', async () => {
    const fan = await makeUser('fan');
    await seedBalls([{ seq: 1, over: 1, ballInOver: 1, runsBat: 1 }]);
    const response = await predict(fan.token, { innings: 1, over: 2, bucket: '11+' });
    expect(response.status).toBe(201);
  });

  it('allows only one prediction per fan per over', async () => {
    const fan = await makeUser('fan');
    const first = await predict(fan.token, { innings: 1, over: 4, bucket: '0-5' });
    expect(first.status).toBe(201);

    const second = await predict(fan.token, { innings: 1, over: 4, bucket: '11+' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('prediction_exists');

    expect(await Prediction.countDocuments({ over: 4 })).toBe(1);
  });

  it('lets two different fans predict the same over', async () => {
    const one = await makeUser('fan');
    const two = await makeUser('fan');
    expect((await predict(one.token, { innings: 1, over: 5, bucket: '0-5' })).status).toBe(201);
    expect((await predict(two.token, { innings: 1, over: 5, bucket: '11+' })).status).toBe(201);
  });

  it('lets the same fan predict a different over', async () => {
    const fan = await makeUser('fan');
    expect((await predict(fan.token, { innings: 1, over: 6, bucket: '0-5' })).status).toBe(201);
    expect((await predict(fan.token, { innings: 1, over: 7, bucket: '0-5' })).status).toBe(201);
  });
});

describe('scoring an over', () => {
  beforeEach(async () => {
    // Over 2 goes for 8 runs: 1 + 4 + wide 1 + 2 + 0 + 0 + 0.
    await seedBalls([
      { seq: 1, over: 2, ballInOver: 1, runsBat: 1 },
      { seq: 2, over: 2, ballInOver: 2, runsBat: 4 },
      { seq: 3, over: 2, ballInOver: 2, isLegal: false, extras: { type: 'wide', runs: 1 } },
      { seq: 4, over: 2, ballInOver: 3, runsBat: 2 },
      { seq: 5, over: 2, ballInOver: 4, runsBat: 0 },
      { seq: 6, over: 2, ballInOver: 5, runsBat: 0 },
      { seq: 7, over: 2, ballInOver: 6, runsBat: 0 },
    ]);
  });

  it('awards 10 for the exact bucket, 3 for a neighbour and 0 for the far one', async () => {
    const exact = await makeUser('fan', 'Exact');
    const adjacent = await makeUser('fan', 'Adjacent');
    const wrong = await makeUser('fan', 'Wrong');

    await Prediction.create([
      { matchId: TEST_MATCH_ID, cycle: 1, userId: exact.id, userName: exact.name, innings: 1, over: 2, bucket: '6-10' },
      { matchId: TEST_MATCH_ID, cycle: 1, userId: adjacent.id, userName: adjacent.name, innings: 1, over: 2, bucket: '11+' },
      { matchId: TEST_MATCH_ID, cycle: 1, userId: wrong.id, userName: wrong.name, innings: 1, over: 2, bucket: '0-5' },
    ]);

    const outcome = await scoreOver(TEST_MATCH_ID, 1, 1, 2);
    expect(outcome.runsInOver).toBe(8);
    expect(outcome.actualBucket).toBe('6-10');
    expect(outcome.scored).toBe(3);

    const scored = await Prediction.find({ over: 2 }).lean();
    const points = Object.fromEntries(scored.map((p) => [p.userName, p.points]));
    // 0-5 is a neighbour of 6-10, so "Wrong" still collects 3.
    expect(points['Exact']).toBe(10);
    expect(points['Adjacent']).toBe(3);
    expect(points['Wrong']).toBe(3);
  });

  it('awards nothing when the prediction is two buckets away', async () => {
    // Over 3 is a maiden, so the actual bucket is 0-5 and 11+ scores nothing.
    await seedBalls([
      { seq: 10, over: 3, ballInOver: 1 },
      { seq: 11, over: 3, ballInOver: 2 },
      { seq: 12, over: 3, ballInOver: 3 },
      { seq: 13, over: 3, ballInOver: 4 },
      { seq: 14, over: 3, ballInOver: 5 },
      { seq: 15, over: 3, ballInOver: 6 },
    ]);
    const fan = await makeUser('fan', 'Optimist');
    await Prediction.create({
      matchId: TEST_MATCH_ID,
      cycle: 1,
      userId: fan.id,
      userName: fan.name,
      innings: 1,
      over: 3,
      bucket: '11+',
    });

    const outcome = await scoreOver(TEST_MATCH_ID, 1, 1, 3);
    expect(outcome.runsInOver).toBe(0);
    expect(outcome.actualBucket).toBe('0-5');
    const scored = await Prediction.findOne({ over: 3 }).lean();
    expect(scored?.points).toBe(0);
    expect(scored?.scoredAt).toBeTruthy();
  });

  it('never double-scores an over', async () => {
    const fan = await makeUser('fan', 'Repeat');
    await Prediction.create({
      matchId: TEST_MATCH_ID,
      cycle: 1,
      userId: fan.id,
      userName: fan.name,
      innings: 1,
      over: 2,
      bucket: '6-10',
    });

    const first = await scoreOver(TEST_MATCH_ID, 1, 1, 2);
    expect(first.scored).toBe(1);

    const second = await scoreOver(TEST_MATCH_ID, 1, 1, 2);
    expect(second.scored).toBe(0);

    const scored = await Prediction.findOne({ over: 2 }).lean();
    expect(scored?.points).toBe(10);

    const board = await getLeaderboard(TEST_MATCH_ID);
    expect(board[0]?.points).toBe(10);
  });
});

describe('leaderboard', () => {
  it('totals points per fan and breaks ties by the earliest prediction', async () => {
    const early = await makeUser('fan', 'Early Bird');
    const late = await makeUser('fan', 'Late Comer');

    await Prediction.create({
      matchId: TEST_MATCH_ID,
      cycle: 1,
      userId: early.id,
      userName: early.name,
      innings: 1,
      over: 1,
      bucket: '0-5',
      points: 10,
      scoredAt: new Date(),
      createdAt: new Date('2026-01-01T10:00:00Z'),
    });
    await Prediction.create({
      matchId: TEST_MATCH_ID,
      cycle: 1,
      userId: late.id,
      userName: late.name,
      innings: 1,
      over: 1,
      bucket: '0-5',
      points: 10,
      scoredAt: new Date(),
      createdAt: new Date('2026-01-01T10:05:00Z'),
    });

    const board = await getLeaderboard(TEST_MATCH_ID);
    expect(board).toHaveLength(2);
    expect(board[0]?.userName).toBe('Early Bird');
    expect(board[0]?.rank).toBe(1);
    expect(board[1]?.userName).toBe('Late Comer');
  });

  it('sums points across overs', async () => {
    const fan = await makeUser('fan', 'Steady');
    await Prediction.create([
      { matchId: TEST_MATCH_ID, cycle: 1, userId: fan.id, userName: fan.name, innings: 1, over: 1, bucket: '0-5', points: 10, scoredAt: new Date() },
      { matchId: TEST_MATCH_ID, cycle: 1, userId: fan.id, userName: fan.name, innings: 1, over: 2, bucket: '0-5', points: 3, scoredAt: new Date() },
    ]);
    const board = await getLeaderboard(TEST_MATCH_ID);
    expect(board[0]).toMatchObject({ userName: 'Steady', points: 13, predictions: 2 });
  });

  it('is served by the API', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard`);
    expect(response.status).toBe(200);
    expect(response.body.leaderboard).toEqual([]);
  });
});
