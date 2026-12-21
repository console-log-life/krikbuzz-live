import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedMatch } from './helpers/match.js';
import { PushSubscription } from '../src/models/pushSubscription.js';
import { Ball, toBallPayload } from '../src/models/ball.js';
import { pushService, type PushSender, type WebPushSubscription } from '../src/services/pushService.js';
import { env } from '../src/config/env.js';
import { Simulator } from '../src/sim/simulator.js';

let app: Express;

/** An endpoint that looks like a real one, so the URL validation is exercised. */
const endpointFor = (id: string): string => `https://push.example.com/send/${id}`;

const subscriptionBody = (id: string) => ({
  matchId: TEST_MATCH_ID,
  subscription: {
    endpoint: endpointFor(id),
    keys: { p256dh: `p256dh-${id}`, auth: `auth-${id}` },
  },
});

interface Recorded {
  subscription: WebPushSubscription;
  payload: string;
}

/** A sender that records what it was asked to send, and can be told to fail. */
function recordingSender(
  failures: Record<string, number> = {},
): { sender: PushSender; sent: Recorded[] } {
  const sent: Recorded[] = [];
  const sender: PushSender = async (subscription, payload) => {
    const statusCode = failures[subscription.endpoint];
    if (statusCode) {
      const error = new Error(`push failed with ${statusCode}`) as Error & { statusCode: number };
      error.statusCode = statusCode;
      throw error;
    }
    sent.push({ subscription, payload });
    return { statusCode: 201 };
  };
  return { sender, sent };
}

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  pushService.setSender(null);
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  await seedMatch();
});

afterEach(() => {
  pushService.setSender(null);
});

describe('when no VAPID keys are configured', () => {
  it('reports the feature as off, with a reason', async () => {
    const response = await request(app).get('/api/push/key');
    expect(response.status).toBe(200);
    expect(response.body.enabled).toBe(false);
    expect(response.body.publicKey).toBeNull();
    expect(response.body.reason).toMatch(/VAPID/);
  });

  it('refuses a subscription with 503 rather than failing later', async () => {
    const fan = await makeUser();
    const response = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send(subscriptionBody('a'));

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('push_disabled');
  });

  it('sends nothing on a wicket', async () => {
    const ball = {
      seq: 1,
      wicket: { kind: 'bowled', playerOut: 'A. Sethi' },
      score: { runs: 10, wickets: 1, overs: '1.2', runRate: 7.5 },
    };
    const outcome = await pushService.notifyWicket(TEST_MATCH_ID, ball as never);
    expect(outcome).toEqual({ sent: 0, removed: 0, failed: 0 });
  });
});

describe('subscribing', () => {
  beforeEach(() => {
    pushService.setSender(recordingSender().sender);
  });

  it('needs a token', async () => {
    const response = await request(app).post('/api/push/subscribe').send(subscriptionBody('a'));
    expect(response.status).toBe(401);
  });

  it('stores one row per browser, not one per attempt', async () => {
    const fan = await makeUser();
    const first = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send(subscriptionBody('a'));
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ subscribed: true, matchId: TEST_MATCH_ID });

    // The same browser subscribing again is the same subscription.
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send(subscriptionBody('a'));

    expect(await PushSubscription.countDocuments({})).toBe(1);
    expect(await pushService.countFor(fan.id, TEST_MATCH_ID)).toBe(1);
  });

  it('rejects a payload that is not a subscription', async () => {
    const fan = await makeUser();
    const response = await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send({ subscription: { endpoint: 'not-a-url', keys: {} } });
    expect(response.status).toBe(400);
  });

  it('lets a fan unsubscribe, and only their own endpoint', async () => {
    const fan = await makeUser();
    const other = await makeUser();
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send(subscriptionBody('a'));
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(other.token))
      .send(subscriptionBody('b'));

    // One fan cannot remove another fan's browser.
    const crossed = await request(app)
      .delete('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send({ endpoint: endpointFor('b') });
    expect(crossed.body).toEqual({ removed: 0 });

    const own = await request(app)
      .delete('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send({ endpoint: endpointFor('a') });
    expect(own.body).toEqual({ removed: 1 });
    expect(await PushSubscription.countDocuments({})).toBe(1);
  });
});

describe('sending on a wicket', () => {
  async function subscribeFans(count: number): Promise<void> {
    const fan = await makeUser();
    for (let i = 0; i < count; i += 1) {
      await request(app)
        .post('/api/push/subscribe')
        .set('Authorization', bearer(fan.token))
        .send(subscriptionBody(`fan-${i}`));
    }
  }

  const wicketBall = {
    seq: 7,
    wicket: { kind: 'caught', playerOut: 'A. Sethi' },
    score: { runs: 42, wickets: 2, overs: '5.3', runRate: 7.63 },
  };

  it('alerts every subscribed browser once', async () => {
    const { sender, sent } = recordingSender();
    pushService.setSender(sender);
    await subscribeFans(3);

    const outcome = await pushService.notifyWicket(TEST_MATCH_ID, wicketBall as never);

    expect(outcome.sent).toBe(3);
    expect(sent).toHaveLength(3);
    const payload = JSON.parse(sent[0]!.payload) as Record<string, unknown>;
    expect(payload['title']).toBe('Wicket!');
    expect(payload['body']).toContain('A. Sethi caught');
    expect(payload['body']).toContain('42/2');
    expect(payload['seq']).toBe(7);
  });

  it('sends nothing for a ball that is not a wicket', async () => {
    const { sender, sent } = recordingSender();
    pushService.setSender(sender);
    await subscribeFans(2);

    const dot = { seq: 8, wicket: null, score: { runs: 42, wickets: 2, overs: '5.4', runRate: 7.4 } };
    const outcome = await pushService.notifyWicket(TEST_MATCH_ID, dot as never);

    expect(outcome.sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('sends nothing to another match', async () => {
    const { sender, sent } = recordingSender();
    pushService.setSender(sender);
    await subscribeFans(2);

    await pushService.notifyWicket('other-match', wicketBall as never);
    expect(sent).toHaveLength(0);
  });

  it('removes a subscription the push service has retired', async () => {
    pushService.setSender(recordingSender().sender);
    await subscribeFans(3);
    const { sender } = recordingSender({
      [endpointFor('fan-0')]: 410,
      [endpointFor('fan-1')]: 404,
      [endpointFor('fan-2')]: 500,
    });
    pushService.setSender(sender);

    const outcome = await pushService.notifyWicket(TEST_MATCH_ID, wicketBall as never);

    // Gone endpoints are deleted; a temporary failure keeps its subscription.
    expect(outcome).toEqual({ sent: 0, removed: 2, failed: 1 });
    const left = await PushSubscription.find().lean();
    expect(left.map((row) => row.endpoint)).toEqual([endpointFor('fan-2')]);
  });

  it('works through more subscriptions than it sends at once', async () => {
    const { sender, sent } = recordingSender();
    pushService.setSender(sender);
    await subscribeFans(25);

    const outcome = await pushService.notifyWicket(TEST_MATCH_ID, wicketBall as never);
    expect(outcome.sent).toBe(25);
    expect(new Set(sent.map((entry) => entry.subscription.endpoint)).size).toBe(25);
  });
});

describe('the ball path', () => {
  it('is not delayed by a push service that never answers', async () => {
    const fan = await makeUser();
    // A sender that hangs for far longer than a ball interval.
    let release = (): void => undefined;
    const hung = new Promise<void>((resolve) => {
      release = resolve;
    });
    pushService.setSender(async () => {
      await hung;
      return { statusCode: 201 };
    });
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', bearer(fan.token))
      .send(subscriptionBody('slow'));

    // An rng of 0.86 lands on a wicket every delivery.
    const simulator = new Simulator(TEST_MATCH_ID, 20, () => 0.86);
    await simulator.init();

    let slowest = 0;
    for (let i = 0; i < 5; i += 1) {
      const start = Date.now();
      await simulator.bowlOne();
      slowest = Math.max(slowest, Date.now() - start);
    }

    const balls = await Ball.find({ matchId: TEST_MATCH_ID }).sort({ seq: 1 }).lean();
    expect(balls.length).toBeGreaterThanOrEqual(5);
    // Every one of those deliveries was a wicket, so every one queued a push.
    expect(toBallPayload(balls[0]!).wicket).not.toBeNull();
    // And the balls were still stored and broadcast immediately.
    expect(slowest).toBeLessThan(500);

    release();
  });
});

describe('arming the real library', () => {
  it('turns itself on with VAPID keys and off without them', async () => {
    // The only test that touches web-push itself. Generating keys and setting
    // the VAPID details is local cryptography, so nothing leaves the machine,
    // and it proves the module is imported the way the library exports it.
    const webPush = await import('web-push');
    const keys = webPush.generateVAPIDKeys();

    // The env object is read-only by design; a test may bend that for a moment.
    const settings = env as unknown as { vapidPublicKey: string; vapidPrivateKey: string };
    const original = {
      publicKey: settings.vapidPublicKey,
      privateKey: settings.vapidPrivateKey,
    };
    try {
      settings.vapidPublicKey = '';
      settings.vapidPrivateKey = '';
      await pushService.init();
      expect(pushService.isConfigured).toBe(false);
      expect(pushService.status.reason).toContain('VAPID');

      settings.vapidPublicKey = keys.publicKey;
      settings.vapidPrivateKey = keys.privateKey;
      await pushService.init();
      expect(pushService.isConfigured).toBe(true);
      expect(pushService.status.publicKey).toBe(keys.publicKey);
    } finally {
      settings.vapidPublicKey = original.publicKey;
      settings.vapidPrivateKey = original.privateKey;
      pushService.setSender(null);
    }
  });
});
