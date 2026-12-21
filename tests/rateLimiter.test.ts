import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter, SlidingWindowLimiter } from '../src/services/rateLimiter.js';

describe('SlidingWindowLimiter', () => {
  it('allows five messages per ten seconds and blocks the sixth', () => {
    let now = 1_000;
    const limiter = new SlidingWindowLimiter(5, 10_000, () => now);

    for (let i = 0; i < 5; i += 1) {
      const decision = limiter.check('user-1');
      expect(decision.allowed).toBe(true);
      now += 100;
    }

    const blocked = limiter.check('user-1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it('lets the window slide: the sixth message is fine once the first has aged out', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(5, 10_000, () => now);

    for (let i = 0; i < 5; i += 1) {
      limiter.check('user-1');
      now += 1_000;
    }
    expect(limiter.check('user-1').allowed).toBe(false);

    // Past the ten second window of the first message.
    now += 6_000;
    expect(limiter.check('user-1').allowed).toBe(true);
  });

  it('keeps separate windows per key', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(5, 10_000, () => now);
    for (let i = 0; i < 5; i += 1) limiter.check('user-1');
    expect(limiter.check('user-1').allowed).toBe(false);
    expect(limiter.check('user-2').allowed).toBe(true);
  });

  it('forgets a key once its window has expired', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(5, 10_000, () => now);
    for (let i = 0; i < 5; i += 1) limiter.check('user-1');
    now += 11_000;
    limiter.sweep();
    expect(limiter.check('user-1').allowed).toBe(true);
  });
});

/**
 * The shared window, across two instances.
 *
 * Needs a real Redis, so it is skipped when there is none; `docker compose up -d`
 * brings one up, and `TEST_REDIS_URL` points at another if you have one.
 */
const REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:6379';

async function openRedis(): Promise<import('ioredis').Redis | null> {
  try {
    const { Redis } = await import('ioredis');
    const client = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true });
    await client.connect();
    await client.ping();
    return client;
  } catch {
    return null;
  }
}

describe('RateLimiter shared across instances', () => {
  let redis: Awaited<ReturnType<typeof openRedis>> = null;

  beforeAll(async () => {
    redis = await openRedis();
    if (!redis) {
      console.log('[rate limit] no Redis on %s, skipping the shared-window tests', REDIS_URL);
    }
  });

  afterAll(async () => {
    await redis?.quit().catch(() => undefined);
  });

  it('counts a fan once, whichever instance they land on', async () => {
    if (!redis) return;
    const key = `fan-${Math.random().toString(36).slice(2, 8)}`;
    await redis.del(`krikbuzz:rate:chat-test:${key}`);

    // Two instances, two limiter objects, one Redis: exactly the deployed shape.
    const instanceA = new RateLimiter('chat-test', 5, 10_000);
    const instanceB = new RateLimiter('chat-test', 5, 10_000);
    instanceA.useRedis(redis);
    instanceB.useRedis(redis);

    const results: boolean[] = [];
    // Alternating instances: five through, the sixth refused.
    for (let i = 0; i < 6; i += 1) {
      const limiter = i % 2 === 0 ? instanceA : instanceB;
      results.push((await limiter.check(key)).allowed);
    }

    expect(results).toEqual([true, true, true, true, true, false]);

    const refused = await instanceB.check(key);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBeGreaterThan(0);
    expect(refused.retryAfterMs).toBeLessThanOrEqual(10_000);
  });

  it('frees the allowance again once the window has passed', async () => {
    if (!redis) return;
    const key = `fan-${Math.random().toString(36).slice(2, 8)}`;
    // A one-second window, so the test does not sit for ten.
    const instanceA = new RateLimiter('chat-test', 2, 1_000);
    const instanceB = new RateLimiter('chat-test', 2, 1_000);
    instanceA.useRedis(redis);
    instanceB.useRedis(redis);

    expect((await instanceA.check(key)).allowed).toBe(true);
    expect((await instanceB.check(key)).allowed).toBe(true);
    expect((await instanceA.check(key)).allowed).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await instanceB.check(key)).allowed).toBe(true);
  });

  it('falls back to the local window when Redis errors', async () => {
    const broken = {
      eval: async () => {
        throw new Error('connection lost');
      },
    } as unknown as import('ioredis').Redis;

    const limiter = new RateLimiter('chat-test', 2, 10_000);
    limiter.useRedis(broken);

    // The limit is still enforced, from this process's own window.
    expect((await limiter.check('fan')).allowed).toBe(true);
    expect((await limiter.check('fan')).allowed).toBe(true);
    expect((await limiter.check('fan')).allowed).toBe(false);
  });
});
