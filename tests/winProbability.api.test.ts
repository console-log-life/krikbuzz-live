import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Simulator } from '../src/sim/simulator.js';
import { WinProbabilityReading } from '../src/models/winProbability.js';
import { readingAt } from '../src/services/winProbabilityService.js';

let app: Express;
let simulator: Simulator;

/** A seeded generator, so the series is the same on every run. */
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
  simulator = new Simulator(TEST_MATCH_ID, 20, seededRng(31));
  await simulator.init();
});

/** The reading is written without being awaited, so give it a moment to land. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 120));
}

describe('GET /api/matches/:id/win-probability', () => {
  it('returns one reading per ball, in order, each pair adding to 100', async () => {
    for (let i = 0; i < 14; i += 1) await simulator.bowlOne();
    await settle();

    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/win-probability`);
    expect(response.status).toBe(200);
    expect(response.body.series).toHaveLength(14);

    let previousSeq = 0;
    for (const point of response.body.series) {
      expect(point.seq).toBeGreaterThan(previousSeq);
      previousSeq = point.seq;
      expect(point.battingTeamPct + point.bowlingTeamPct).toBe(100);
      expect(point.battingTeamPct).toBeGreaterThanOrEqual(1);
      expect(point.battingTeamPct).toBeLessThanOrEqual(99);
      expect(typeof point.battingTeam).toBe('string');
    }
  });

  it('supports `since` for a client catching up', async () => {
    for (let i = 0; i < 8; i += 1) await simulator.bowlOne();
    await settle();

    const response = await request(app).get(
      `/api/matches/${TEST_MATCH_ID}/win-probability?since=5`,
    );
    expect(response.body.series.map((point: { seq: number }) => point.seq)).toEqual([6, 7, 8]);
  });

  it('is empty before a ball has been bowled', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/win-probability`);
    expect(response.body.series).toEqual([]);
  });

  it('returns 404 for a match that does not exist', async () => {
    const response = await request(app).get('/api/matches/nope/win-probability');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });

  it('stores one reading per ball, keyed by the ball seq', async () => {
    for (let i = 0; i < 6; i += 1) await simulator.bowlOne();
    await settle();

    const readings = await WinProbabilityReading.find({ matchId: TEST_MATCH_ID })
      .sort({ ballSeq: 1 })
      .lean();
    expect(readings.map((r) => r.ballSeq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await readingAt(TEST_MATCH_ID, 3)).toBe(readings[2]?.battingTeamPct);
    expect(await readingAt(TEST_MATCH_ID, 0)).toBeNull();
  });
});

describe('GET /api/matches/:id/turning-points', () => {
  it('returns at most three balls, each with a description and a swing', async () => {
    for (let i = 0; i < 40; i += 1) await simulator.bowlOne();
    await settle();

    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/turning-points`);
    expect(response.status).toBe(200);
    expect(response.body.turningPoints.length).toBeGreaterThan(0);
    expect(response.body.turningPoints.length).toBeLessThanOrEqual(3);

    const swings = response.body.turningPoints.map((point: { swing: number }) =>
      Math.abs(point.swing),
    );
    // Biggest swing first.
    expect([...swings].sort((a: number, b: number) => b - a)).toEqual(swings);

    for (const point of response.body.turningPoints) {
      expect(typeof point.description).toBe('string');
      expect(point.description.length).toBeGreaterThan(5);
      expect(point.seq).toBeGreaterThan(0);
      expect(point.before + point.after).toBeGreaterThan(0);
    }
  });

  it('honours the count parameter', async () => {
    for (let i = 0; i < 20; i += 1) await simulator.bowlOne();
    await settle();

    const response = await request(app).get(
      `/api/matches/${TEST_MATCH_ID}/turning-points?count=1`,
    );
    expect(response.body.turningPoints).toHaveLength(1);
  });

  it('is empty for a match with no balls', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/turning-points`);
    expect(response.body.turningPoints).toEqual([]);
  });
});
