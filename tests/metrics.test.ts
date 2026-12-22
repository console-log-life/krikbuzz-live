import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedMatch } from './helpers/match.js';
import { metrics } from '../src/services/metrics.js';
import { Hub } from '../src/ws/hub.js';
import type { BallMessage } from '../src/ws/messages.js';
import { moderateChat } from '../src/features/moderation.js';
import { RateLimiter } from '../src/services/rateLimiter.js';

let app: Express;

function fakeSocket() {
  const sent: string[] = [];
  return { readyState: 1, send: (data: unknown) => sent.push(String(data)), close: () => undefined, sent };
}

function ball(seq: number): BallMessage {
  return {
    type: 'ball',
    seq,
    matchId: TEST_MATCH_ID,
    ball: { seq, matchId: TEST_MATCH_ID } as BallMessage['ball'],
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
  metrics.reset();
});

describe('GET /api/metrics', () => {
  it('is admin only', async () => {
    const fan = await makeUser('fan');

    await request(app).get('/api/metrics').expect(401);
    await request(app)
      .get('/api/metrics')
      .set('Authorization', bearer(fan.token))
      .expect(403);
  });

  it('reports the shape the ops page reads', async () => {
    const admin = await makeUser('admin');

    const response = await request(app)
      .get('/api/metrics')
      .set('Authorization', bearer(admin.token))
      .expect(200);

    const body = response.body as Record<string, Record<string, unknown>>;
    expect(Object.keys(body).sort()).toEqual(
      [
        'balls',
        'instanceId',
        'llm',
        'moderation',
        'process',
        'push',
        'rateLimits',
        'replay',
        'sockets',
        'uptimeSeconds',
      ].sort(),
    );
    expect(body['balls']).toMatchObject({
      broadcast: expect.any(Number),
      deliveries: expect.any(Number),
      sendFailures: expect.any(Number),
      backpressureSkips: expect.any(Number),
      slowSocketsClosed: expect.any(Number),
    });
    expect(body['balls']?.['fanoutMs']).toMatchObject({ p50: expect.any(Number), p95: expect.any(Number) });
    // The total is a counter of its own: the ring behind the mean and the
    // largest only keeps the last 500 reconnects.
    expect(body['replay']).toMatchObject({
      connects: expect.any(Number),
      ballsTotal: expect.any(Number),
    });
    expect(body['process']).toMatchObject({
      rssMb: expect.any(Number),
      heapUsedMb: expect.any(Number),
      cpuPercent: expect.any(Number),
    });
    // The timer floor travels with the lag, so the number can be read honestly.
    expect(body['process']?.['eventLoopLagMs']).toMatchObject({ resolutionMs: expect.any(Number) });
  });

  it('counts balls, their fan-out and who received them', async () => {
    const admin = await makeUser('admin');
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, TEST_MATCH_ID, 0);
    hub.goLive(client, []);

    hub.broadcastBall(ball(1));
    hub.broadcastBall(ball(2));

    const response = await request(app)
      .get('/api/metrics')
      .set('Authorization', bearer(admin.token))
      .expect(200);

    const balls = (response.body as { balls: { broadcast: number; deliveries: number; fanoutMs: { count: number } } })
      .balls;
    expect(balls.broadcast).toBe(2);
    expect(balls.deliveries).toBe(2);
    expect(balls.fanoutMs.count).toBe(2);
  });

  it('counts moderation blocks and rate-limit rejections', async () => {
    const admin = await makeUser('admin');
    const limiter = new RateLimiter('test-limit', 1, 10_000);

    await moderateChat('this is a perfectly ordinary comment about the cover drive');
    await moderateChat('this bowler is a complete idiot, what shit a delivery');
    expect((await limiter.check('fan-1')).allowed).toBe(true);
    expect((await limiter.check('fan-1')).allowed).toBe(false);

    const response = await request(app)
      .get('/api/metrics')
      .set('Authorization', bearer(admin.token))
      .expect(200);

    const body = response.body as {
      moderation: { checked: number; blocked: number };
      rateLimits: Record<string, number>;
    };
    expect(body.moderation.checked).toBe(2);
    expect(body.moderation.blocked).toBe(1);
    expect(body.rateLimits['test-limit']).toBe(1);
  });

  it('starts again from zero on reset, admin only', async () => {
    const admin = await makeUser('admin');
    const fan = await makeUser('fan');
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, TEST_MATCH_ID, 0);
    hub.goLive(client, []);
    hub.broadcastBall(ball(1));

    await request(app)
      .post('/api/metrics/reset')
      .set('Authorization', bearer(fan.token))
      .expect(403);

    await request(app)
      .post('/api/metrics/reset')
      .set('Authorization', bearer(admin.token))
      .expect(200, { reset: true });

    const response = await request(app)
      .get('/api/metrics')
      .set('Authorization', bearer(admin.token))
      .expect(200);
    expect((response.body as { balls: { broadcast: number } }).balls.broadcast).toBe(0);
  });
});
