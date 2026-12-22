import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { seedBalls, seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import {
  PEAK_DECAY_PER_SECOND,
  PEAK_FLOOR_PER_SECOND,
  PULSE_WINDOW_MS,
  REACTIONS,
  decayPeak,
  intensityFrom,
  isReaction,
  isWithinWindow,
  openWindow,
  ratePerSecond,
  reactionDelta,
  topReactions,
  totalReactions,
} from '../src/core/pulse.js';
import { PulseService, pulseService } from '../src/services/pulseService.js';
import { reactionLimiter } from '../src/services/rateLimiter.js';
import { ReactionTally } from '../src/models/reaction.js';
import { Hub, LITE_THROTTLE_MS } from '../src/ws/hub.js';
import type { BallMessage, PulseMessage } from '../src/ws/messages.js';

const [FIRE, SHOCK, CLAP, LAUGH, BROKEN] = REACTIONS;

const app = createApp();

/** Just enough of a socket for the hub: an OPEN readyState and a send buffer. */
function fakeHubSocket() {
  const sent: string[] = [];
  return { readyState: 1, send: (data: unknown) => sent.push(String(data)), close: () => undefined, sent };
}

beforeAll(async () => {
  await useTestDb();
});

afterAll(async () => {
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  pulseService.reset();
  reactionLimiter.reset();
  await seedMatch();
});

/** Ten balls, so there is a window to react inside. */
async function seedTenBalls(): Promise<void> {
  await seedBalls(
    Array.from({ length: 10 }, (_, i) => ({
      seq: i + 1,
      over: Math.floor(i / 6),
      ballInOver: (i % 6) + 1,
      runsBat: 1,
    })),
  );
}

describe('the pulse maths', () => {
  it('accepts only the five listed reactions', () => {
    for (const emoji of REACTIONS) expect(isReaction(emoji)).toBe(true);
    expect(isReaction('\u{1F4A9}')).toBe(false);
    expect(isReaction('fire')).toBe(false);
    expect(isReaction(42)).toBe(false);
    expect(REACTIONS).toHaveLength(5);
  });

  it('moves a fan\u2019s vote rather than doubling it', () => {
    expect(reactionDelta(null, FIRE!)).toEqual({ changed: true, increment: FIRE, decrement: null });
    expect(reactionDelta(FIRE!, CLAP!)).toEqual({
      changed: true,
      increment: CLAP,
      decrement: FIRE,
    });
    // Tapping the same emoji twice is not a second vote.
    expect(reactionDelta(FIRE!, FIRE!).changed).toBe(false);
  });

  it('counts reactions a second over the smoothing window', () => {
    const now = 100_000;
    const times = [now - 1_000, now - 2_000, now - 9_000, now - PULSE_WINDOW_MS - 1];
    // The fourth is outside the window, so three over ten seconds.
    expect(ratePerSecond(times, now)).toBeCloseTo(0.3, 5);
    expect(ratePerSecond([], now)).toBe(0);
  });

  it('scales intensity against the running peak and stays inside 0-100', () => {
    expect(intensityFrom(0, 10)).toBe(0);
    expect(intensityFrom(10, 10)).toBe(100);
    expect(intensityFrom(5, 10)).toBe(50);
    // A quiet crowd cannot pin the meter: the peak never drops below the floor.
    expect(intensityFrom(0.1, 0.1)).toBe(Math.round((0.1 / PEAK_FLOOR_PER_SECOND) * 100));
    expect(intensityFrom(50, 1)).toBe(100);
  });

  it('ranks the loudest reaction first and totals them', () => {
    const counts = { [FIRE!]: 3, [CLAP!]: 9, [LAUGH!]: 1 };
    expect(topReactions(counts).map((entry) => entry.emoji)).toEqual([CLAP, FIRE, LAUGH]);
    expect(topReactions(counts, 2)).toHaveLength(2);
    expect(totalReactions(counts)).toBe(13);
    expect(topReactions({})).toEqual([]);
  });

  it('decays the peak towards the current rate', () => {
    // No time has passed: the peak is untouched.
    expect(decayPeak(20, 2, 0)).toBe(20);

    // One second of decay moves 3% of the way from the peak to the rate.
    expect(decayPeak(20, 0, 1_000)).toBeCloseTo(20 * PEAK_DECAY_PER_SECOND, 6);
    expect(decayPeak(20, 10, 1_000)).toBeCloseTo(10 + 10 * PEAK_DECAY_PER_SECOND, 6);

    // About 23 seconds is the half-life.
    expect(decayPeak(20, 0, 22_800) / 20).toBeCloseTo(0.5, 2);

    // A new high is taken at once rather than approached.
    expect(decayPeak(5, 40, 1_000)).toBe(40);
    // And it never goes negative.
    expect(decayPeak(0, 0, 60_000)).toBe(0);
  });

  it('lets a quiet over recover after a roar', () => {
    // A big spike, then the crowd settles to a tenth of it.
    const roar = 40;
    const settled = 4;
    const immediately = intensityFrom(settled, decayPeak(roar, settled, 0));
    const aMinuteLater = intensityFrom(settled, decayPeak(roar, settled, 60_000));

    expect(immediately).toBe(10);
    // Still a long way below the roar, but no longer reading near nothing.
    expect(aMinuteLater).toBeGreaterThan(immediately * 2);
    expect(aMinuteLater).toBeLessThan(100);
  });

  it('lists the balls still open, oldest first', () => {
    expect(openWindow(10)).toEqual([8, 9, 10]);
    expect(openWindow(2)).toEqual([1, 2]);
    expect(openWindow(1)).toEqual([1]);
    expect(openWindow(0)).toEqual([]);
  });

  it('opens only the last three balls', () => {
    expect(isWithinWindow(10, 10)).toBe(true);
    expect(isWithinWindow(9, 10)).toBe(true);
    expect(isWithinWindow(8, 10)).toBe(true);
    expect(isWithinWindow(7, 10)).toBe(false);
    // A ball that has not been bowled is not open either.
    expect(isWithinWindow(11, 10)).toBe(false);
    expect(isWithinWindow(0, 10)).toBe(false);
    expect(isWithinWindow(1.5, 10)).toBe(false);
  });
});

describe('POST /api/matches/:id/react', () => {
  it('needs a token', async () => {
    await seedTenBalls();
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/react`)
      .send({ seq: 10, emoji: FIRE });
    expect(response.status).toBe(401);
  });

  it('counts a reaction and returns the pulse', async () => {
    await seedTenBalls();
    const fan = await makeUser();

    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/react`)
      .set('Authorization', bearer(fan.token))
      .send({ seq: 10, emoji: FIRE });

    expect(response.status).toBe(201);
    expect(response.body.yours).toBe(FIRE);
    expect(response.body.pulse.counts[FIRE!]).toBe(1);
    expect(response.body.pulse.total).toBe(1);
    expect(response.body.pulse.intensity).toBeGreaterThan(0);
  });

  it('keeps one reaction per fan per ball and replaces it on a change', async () => {
    await seedTenBalls();
    const fan = await makeUser();
    const react = (emoji: string) =>
      request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/react`)
        .set('Authorization', bearer(fan.token))
        .send({ seq: 10, emoji });

    await react(FIRE!);
    await react(FIRE!);
    const third = await react(CLAP!);

    expect(third.body.pulse.total).toBe(1);
    expect(third.body.pulse.counts[CLAP!]).toBe(1);
    expect(third.body.pulse.counts[FIRE!]).toBeUndefined();
  });

  it('adds up different fans on the same ball', async () => {
    await seedTenBalls();
    const fans = await Promise.all([makeUser(), makeUser(), makeUser()]);
    for (const fan of fans) {
      await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/react`)
        .set('Authorization', bearer(fan.token))
        .send({ seq: 10, emoji: SHOCK });
    }
    const pulse = await request(app).get(`/api/matches/${TEST_MATCH_ID}/pulse?seq=10`);
    expect(pulse.body.pulse.counts[SHOCK!]).toBe(3);
    expect(pulse.body.pulse.top[0]).toEqual({ emoji: SHOCK, count: 3 });
  });

  it('rejects an emoji that is not on the list', async () => {
    await seedTenBalls();
    const fan = await makeUser();
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/react`)
      .set('Authorization', bearer(fan.token))
      .send({ seq: 10, emoji: '\u{1F4A9}' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_error');
  });

  it('refuses a ball that has left the three-ball window', async () => {
    await seedTenBalls();
    const fan = await makeUser();
    const response = await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/react`)
      .set('Authorization', bearer(fan.token))
      .send({ seq: 6, emoji: FIRE });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('reaction_window_closed');
  });

  it('rate limits a fan at ten taps per ten seconds', async () => {
    await seedTenBalls();
    const fan = await makeUser();
    const emojis = [FIRE, SHOCK, CLAP, LAUGH, BROKEN] as string[];

    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const response = await request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/react`)
        .set('Authorization', bearer(fan.token))
        .send({ seq: 8 + (i % 3), emoji: emojis[i % emojis.length] });
      statuses.push(response.status);
    }

    expect(statuses.filter((status) => status === 201)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(2);
  });

  it('serves an empty pulse before a ball has been bowled', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/pulse`);
    expect(response.status).toBe(200);
    expect(response.body.pulse).toEqual({ seq: 0, counts: {}, top: [], total: 0, intensity: 0 });
  });
});

describe('aggregation', () => {
  it('publishes at most one pulse a second however many fans tap', async () => {
    const published: PulseMessage[] = [];
    const service = new PulseService({ publish: (_matchId, message) => published.push(message) });
    service.noteBall(TEST_MATCH_ID, 10);

    // 200 taps in a burst.
    for (let i = 0; i < 200; i += 1) {
      await service.react({
        matchId: TEST_MATCH_ID,
        seq: 10,
        userId: `fan-${i}`,
        emoji: REACTIONS[i % REACTIONS.length]!,
      });
    }

    expect(published).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(published).toHaveLength(1);
    expect(published[0]!.total).toBe(200);
    expect(published[0]!.seq).toBe(10);

    // A second burst inside the same second is still one message.
    for (let i = 0; i < 50; i += 1) {
      await service.react({
        matchId: TEST_MATCH_ID,
        seq: 10,
        userId: `late-${i}`,
        emoji: CLAP!,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(published).toHaveLength(2);
    service.reset();
  });

  it('carries every open ball, so a late tap reaches everyone', async () => {
    const published: PulseMessage[] = [];
    const service = new PulseService({ publish: (_matchId, message) => published.push(message) });
    service.noteBall(TEST_MATCH_ID, 10);

    // One fan taps the newest ball, another taps the one before it.
    await service.react({ matchId: TEST_MATCH_ID, seq: 10, userId: 'fan-a', emoji: FIRE! });
    await service.react({ matchId: TEST_MATCH_ID, seq: 9, userId: 'fan-b', emoji: CLAP! });

    const message = await service.flush(TEST_MATCH_ID);
    expect(message?.balls.map((ball) => ball.seq)).toEqual([8, 9, 10]);
    expect(message?.balls.find((ball) => ball.seq === 9)?.counts).toEqual({ [CLAP!]: 1 });
    expect(message?.balls.find((ball) => ball.seq === 10)?.counts).toEqual({ [FIRE!]: 1 });
    expect(message?.balls.find((ball) => ball.seq === 8)?.counts).toEqual({});

    // The top-level fields still describe the newest ball, as they always did.
    expect(message?.seq).toBe(10);
    expect(message?.counts).toEqual({ [FIRE!]: 1 });
    expect(message?.total).toBe(1);
    service.reset();
  });

  it('reports the newest ball, not the one that was tapped', async () => {
    const published: PulseMessage[] = [];
    const service = new PulseService({ publish: (_matchId, message) => published.push(message) });
    service.noteBall(TEST_MATCH_ID, 12);
    await service.react({ matchId: TEST_MATCH_ID, seq: 11, userId: 'fan', emoji: FIRE! });
    const message = await service.flush(TEST_MATCH_ID);
    expect(message?.seq).toBe(12);
    service.reset();
  });
});

describe('persistence', () => {
  it('writes a ball\u2019s counts once it leaves the window', async () => {
    await seedTenBalls();
    const fan = await makeUser();
    await request(app)
      .post(`/api/matches/${TEST_MATCH_ID}/react`)
      .set('Authorization', bearer(fan.token))
      .send({ seq: 10, emoji: BROKEN });

    // Three more balls push seq 10 out of the window.
    for (const seq of [11, 12, 13]) pulseService.noteBall(TEST_MATCH_ID, seq);
    await new Promise((resolve) => setTimeout(resolve, 120));

    const stored = await ReactionTally.findOne({ matchId: TEST_MATCH_ID, ballSeq: 10 }).lean();
    expect(stored?.total).toBe(1);

    // And the endpoint still answers for that ball, from the stored tally.
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/pulse?seq=10`);
    expect(response.body.pulse.counts[BROKEN!]).toBe(1);
  });
});

describe('Data Saver', () => {
  it('sends a Data Saver fan the pulse at most once every five seconds', () => {
    const localHub = new Hub();
    const lite = fakeHubSocket();
    const full = fakeHubSocket();
    const liteClient = localHub.register(lite as never, TEST_MATCH_ID, 0, { mode: 'lite' });
    const fullClient = localHub.register(full as never, TEST_MATCH_ID, 0);
    localHub.goLive(liteClient, []);
    localHub.goLive(fullClient, []);

    const pulse = (total: number): PulseMessage => ({
      type: 'pulse',
      matchId: TEST_MATCH_ID,
      seq: 10,
      counts: { [FIRE!]: total },
      intensity: 40,
      total,
      balls: [{ seq: 10, counts: { [FIRE!]: total } }],
    });

    for (let i = 1; i <= 4; i += 1) localHub.broadcastEvent(TEST_MATCH_ID, pulse(i));

    // A normal fan gets every second; a Data Saver fan gets the first only.
    expect(full.sent).toHaveLength(4);
    expect(lite.sent).toHaveLength(1);

    liteClient.throttledAt['pulse'] = Date.now() - LITE_THROTTLE_MS - 1;
    localHub.broadcastEvent(TEST_MATCH_ID, pulse(5));
    expect(lite.sent).toHaveLength(2);
  });
});

describe('reactions never slow the ball path', () => {
  it('keeps every ball in order while a crowd of 50 is tapping', async () => {
    const localHub = new Hub();
    const sockets = Array.from({ length: 50 }, fakeHubSocket);
    const clients = sockets.map((socket) => localHub.register(socket as never, TEST_MATCH_ID, 0));
    for (const client of clients) localHub.goLive(client, []);

    const published: PulseMessage[] = [];
    const service = new PulseService({ publish: (_matchId, message) => published.push(message) });

    const ball = (seq: number): BallMessage => ({
      type: 'ball',
      seq,
      matchId: TEST_MATCH_ID,
      ball: { seq, matchId: TEST_MATCH_ID } as BallMessage['ball'],
    });

    let slowest = 0;
    for (let seq = 1; seq <= 10; seq += 1) {
      service.noteBall(TEST_MATCH_ID, seq);
      // Every fan reacts to this ball.
      await Promise.all(
        clients.map((_client, index) =>
          service.react({ matchId: TEST_MATCH_ID, seq, userId: `fan-${index}`, emoji: FIRE! }),
        ),
      );
      const start = process.hrtime.bigint();
      localHub.broadcastBall(ball(seq));
      slowest = Math.max(slowest, Number(process.hrtime.bigint() - start) / 1_000_000);
    }

    // Every socket received all ten balls, in order, exactly once.
    for (const socket of sockets) {
      const seqs = socket.sent
        .map((raw) => JSON.parse(raw) as BallMessage)
        .filter((message) => message.type === 'ball')
        .map((message) => message.seq);
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }
    // 500 reactions did not put the fan-out anywhere near the one-second target.
    expect(slowest).toBeLessThan(50);
    // And the crowd was published on the clock, not per reaction.
    expect(published.length).toBeLessThanOrEqual(10);

    // Let the tallies of the balls that left the window finish writing before
    // the suite closes the database.
    await new Promise((resolve) => setTimeout(resolve, 150));
    service.reset();
  });
});
