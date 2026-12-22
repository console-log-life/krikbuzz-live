import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedBalls, seedMatch } from './helpers/match.js';
import { chatLimiter, askLimiter } from '../src/services/rateLimiter.js';
import { simulator } from '../src/sim/simulator.js';

let app: Express;

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  simulator.pause();
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  chatLimiter.reset();
  askLimiter.reset();
  await seedMatch();
});

describe('GET /api/health', () => {
  it('returns exactly { status: "ok" }', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});

describe('POST /api/auth/signup', () => {
  const payload = { email: 'fan@example.com', password: 'password123', name: 'Nita Fan' };

  it('creates an account and returns a token and the user', async () => {
    const response = await request(app).post('/api/auth/signup').send(payload);
    expect(response.status).toBe(201);
    expect(typeof response.body.token).toBe('string');
    expect(response.body.token.split('.')).toHaveLength(3);
    expect(response.body.user).toMatchObject({
      email: 'fan@example.com',
      name: 'Nita Fan',
      role: 'fan',
    });
  });

  it('never returns the password hash', async () => {
    const response = await request(app).post('/api/auth/signup').send(payload);
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');
    expect(response.body.user.passwordHash).toBeUndefined();
    expect(response.body.user.password).toBeUndefined();
  });

  it('rejects a duplicate email with 409', async () => {
    await request(app).post('/api/auth/signup').send(payload);
    const response = await request(app).post('/api/auth/signup').send(payload);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('email_taken');
    expect(typeof response.body.error.message).toBe('string');
  });

  it('rejects invalid input with 400', async () => {
    const badEmail = await request(app)
      .post('/api/auth/signup')
      .send({ ...payload, email: 'not-an-email' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error.code).toBe('validation_error');

    const shortPassword = await request(app)
      .post('/api/auth/signup')
      .send({ ...payload, password: 'short' });
    expect(shortPassword.status).toBe(400);

    const missing = await request(app).post('/api/auth/signup').send({});
    expect(missing.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  const payload = { email: 'fan2@example.com', password: 'password123', name: 'Ravi Fan' };

  beforeEach(async () => {
    await request(app).post('/api/auth/signup').send(payload);
  });

  it('returns a token for valid credentials', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: payload.email, password: payload.password });
    expect(response.status).toBe(200);
    expect(typeof response.body.token).toBe('string');
    expect(response.body.user.email).toBe(payload.email);
    expect(response.body.user.passwordHash).toBeUndefined();
  });

  it('rejects a wrong password with 401', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: payload.email, password: 'wrong-password' });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('unauthorized');
  });

  it('rejects an unknown email with 401', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'password123' });
    expect(response.status).toBe(401);
  });
});

describe('GET /api/matches', () => {
  it('lists matches', async () => {
    const response = await request(app).get('/api/matches');
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.matches)).toBe(true);
    expect(response.body.matches[0]).toMatchObject({ id: TEST_MATCH_ID, status: 'live' });
  });
});

describe('GET /api/matches/:id/balls', () => {
  beforeEach(async () => {
    await seedBalls([
      { seq: 1, over: 0, ballInOver: 1, runsBat: 1 },
      { seq: 2, over: 0, ballInOver: 2, runsBat: 4 },
      { seq: 3, over: 0, ballInOver: 3, runsBat: 0 },
      { seq: 4, over: 0, ballInOver: 4, runsBat: 6 },
    ]);
  });

  it('returns every ball after `since`, in ascending seq order', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=2`);
    expect(response.status).toBe(200);
    expect(response.body.balls.map((ball: { seq: number }) => ball.seq)).toEqual([3, 4]);
  });

  it('returns the whole innings when `since` is omitted', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls`);
    expect(response.body.balls.map((ball: { seq: number }) => ball.seq)).toEqual([1, 2, 3, 4]);
  });

  it('returns the most recent balls with `latest`, still in ascending order', async () => {
    // What a page that has just opened asks for: the last two balls, not the
    // first two. `since` is ignored in this mode.
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?latest=1&limit=2`);
    expect(response.status).toBe(200);
    expect(response.body.balls.map((ball: { seq: number }) => ball.seq)).toEqual([3, 4]);
  });

  it('returns an empty list once the client is up to date', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=4`);
    expect(response.body.balls).toEqual([]);
  });

  it('gives each ball a score snapshot and the fields the feed needs', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/balls?since=0`);
    expect(response.body.balls[0]).toMatchObject({
      matchId: TEST_MATCH_ID,
      seq: 1,
      innings: 1,
      over: 0,
      ballInOver: 1,
      isLegal: true,
      runsBat: 1,
    });
    expect(response.body.balls[0].score).toMatchObject({ runs: 1, wickets: 0, overs: '0.1' });
    expect(response.body.balls[0].extras).toEqual({ type: null, runs: 0 });
  });
});

describe('POST /api/matches/:id/predictions', () => {
  it('requires a token', async () => {
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .send({ innings: 1, over: 3, bucket: '6-10' });
    expect(response.status).toBe(401);
  });

  it('accepts a prediction for an over that has not started', async () => {
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', bearer(fan.token))
      .send({ innings: 1, over: 3, bucket: '6-10' });
    expect(response.status).toBe(201);
    expect(response.body.prediction).toMatchObject({ innings: 1, over: 3, bucket: '6-10', points: 0 });
  });

  it('rejects an invalid bucket with 400', async () => {
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
      .set('Authorization', bearer(fan.token))
      .send({ innings: 1, over: 3, bucket: '0-6' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_error');
  });
});

describe('GET /api/matches/:id/leaderboard', () => {
  it('returns a leaderboard array', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard`);
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.leaderboard)).toBe(true);
  });
});

describe('POST /api/matches/:id/chat', () => {
  it('requires a token', async () => {
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .send({ text: 'What a shot' });
    expect(response.status).toBe(401);
  });

  it('stores and returns a message', async () => {
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', bearer(fan.token))
      .send({ text: 'What a shot!' });
    expect(response.status).toBe(201);
    expect(response.body.message).toMatchObject({ text: 'What a shot!', userName: fan.name });
  });

  it('rejects an empty or over-long message with 400', async () => {
    const fan = await makeUser('fan');
    const empty = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', bearer(fan.token))
      .send({ text: '   ' });
    expect(empty.status).toBe(400);

    const long = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', bearer(fan.token))
      .send({ text: 'a'.repeat(281) });
    expect(long.status).toBe(400);
  });
});

describe('POST /api/matches/:id/ask', () => {
  it('answers from match data', async () => {
    await seedBalls([
      { seq: 1, over: 0, ballInOver: 1, runsBat: 4 },
      { seq: 2, over: 0, ballInOver: 2, runsBat: 6 },
    ]);
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .set('Authorization', bearer(fan.token))
      .send({ question: 'What is the score?' });

    expect(response.status).toBe(200);
    expect(typeof response.body.answer).toBe('string');
    expect(response.body.answer.length).toBeGreaterThan(0);
    expect(response.body.answer).toContain('10');
  });

  it('refuses a question the match data cannot answer', async () => {
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .set('Authorization', bearer(fan.token))
      .send({ question: 'Who will win this match?' });

    expect(response.status).toBe(200);
    expect(response.body.answer).toMatch(/only answer from this match/i);
  });

  it('requires a token', async () => {
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/ask`)
      .send({ question: 'What is the score?' });
    expect(response.status).toBe(401);
  });
});

describe('POST /api/matches/:id/simulate', () => {
  it('returns 401 without a token', async () => {
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .send({ action: 'pause' });
    expect(response.status).toBe(401);
  });

  it('returns 403 for a fan', async () => {
    const fan = await makeUser('fan');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', bearer(fan.token))
      .send({ action: 'pause' });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('forbidden');
  });

  it('lets an admin control the simulator', async () => {
    const admin = await makeUser('admin');
    const paused = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', bearer(admin.token))
      .send({ action: 'pause' });
    expect(paused.status).toBe(200);
    expect(paused.body.simulator.running).toBe(false);

    const speed = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', bearer(admin.token))
      .send({ action: 'speed', intervalMs: 3000 });
    expect(speed.status).toBe(200);
    expect(speed.body.simulator.intervalMs).toBe(3000);
  });

  it('rejects an unknown action with 400', async () => {
    const admin = await makeUser('admin');
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/simulate`)
      .set('Authorization', bearer(admin.token))
      .send({ action: 'explode' });
    expect(response.status).toBe(400);
  });
});

describe('errors', () => {
  it('uses one JSON error shape everywhere', async () => {
    const response = await request(app).get('/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'not_found', message: expect.any(String) },
    });
  });

  it('rejects a malformed bearer token with 401', async () => {
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/chat`)
      .set('Authorization', 'Bearer not-a-real-token')
      .send({ text: 'hello' });
    expect(response.status).toBe(401);
  });
});
