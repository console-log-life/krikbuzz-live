import type { Redis } from 'ioredis';
import { metrics } from './metrics.js';
import { getSharedRedis } from '../bus/redisClient.js';
import { logger } from '../util/logger.js';

/**
 * Sliding-window rate limiting.
 *
 * One instance keeps the windows in memory. With `REDIS_URL` set they live in a
 * Redis sorted set per fan per limit instead, so several instances behind a load
 * balancer enforce one shared window rather than one each — a fan cannot get a
 * fresh allowance by landing on another instance, with or without sticky
 * sessions. If Redis errors or is slow to answer, the in-process window takes
 * over for that call: a rate limit that fails closed would take the chat down
 * with the cache.
 */
export interface RateDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): RateDecision {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((at) => at > cutoff);

    if (recent.length >= this.limit) {
      const oldest = recent[0] ?? current;
      this.hits.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(1, oldest + this.windowMs - current),
      };
    }

    recent.push(current);
    this.hits.set(key, recent);
    return { allowed: true, remaining: this.limit - recent.length, retryAfterMs: 0 };
  }

  reset(key?: string): void {
    if (key) this.hits.delete(key);
    else this.hits.clear();
  }

  /** Drops windows that have fully expired, so the map cannot grow forever. */
  sweep(): void {
    const cutoff = this.now() - this.windowMs;
    for (const [key, times] of this.hits) {
      const recent = times.filter((at) => at > cutoff);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }
}

/**
 * The window, as one Redis round trip.
 *
 * Everything happens inside the script, so two instances cannot both read a
 * count of 4 and both let a fifth message through: expire what has aged out,
 * count what is left, and add the new hit only if there is room. Returns
 * [allowed, remaining, retryAfterMs].
 */
const WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local used = redis.call('ZCARD', key)

if used >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = window
  if oldest[2] then
    retry = (tonumber(oldest[2]) + window) - now
  end
  if retry < 1 then retry = 1 end
  return {0, 0, retry}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, limit - used - 1, 0}
`;

/**
 * A named limit, shared across instances when Redis is available.
 *
 * `check` is async only because of that; the in-process path answers in the
 * same tick.
 */
export class RateLimiter {
  private readonly local: SlidingWindowLimiter;
  private redis: Redis | null = null;
  private counter = 0;

  constructor(
    readonly name: string,
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.local = new SlidingWindowLimiter(limit, windowMs, now);
  }

  /** Points this limit at a Redis connection, or back at process memory. */
  useRedis(redis: Redis | null): void {
    this.redis = redis;
  }

  get sharedAcrossInstances(): boolean {
    return this.redis !== null;
  }

  async check(key: string): Promise<RateDecision> {
    const decision = await this.decide(key);
    if (!decision.allowed) metrics.recordRateLimited(this.name);
    return decision;
  }

  private async decide(key: string): Promise<RateDecision> {
    if (!this.redis) return this.local.check(key);

    const now = this.now();
    // Unique per hit, so two hits in the same millisecond are both counted.
    this.counter = (this.counter + 1) % Number.MAX_SAFE_INTEGER;
    const member = `${now}-${this.counter}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const result = (await this.redis.eval(
        WINDOW_SCRIPT,
        1,
        `krikbuzz:rate:${this.name}:${key}`,
        String(now),
        String(this.windowMs),
        String(this.limit),
        member,
      )) as [number, number, number];

      return {
        allowed: Number(result[0]) === 1,
        remaining: Number(result[1]),
        retryAfterMs: Number(result[2]),
      };
    } catch (err) {
      logger.warn('rate limit: redis unavailable, using the local window', {
        limit: this.name,
        error: (err as Error).message,
      });
      return this.local.check(key);
    }
  }

  /** Clears the in-process window. Redis windows expire on their own. */
  reset(key?: string): void {
    this.local.reset(key);
  }

  sweep(): void {
    this.local.sweep();
  }
}

/** Chat: five messages per ten seconds per user. */
export const chatLimiter = new RateLimiter('chat', 5, 10_000);

/** "Ask the match" is backed by a model, so it gets a tighter window. */
export const askLimiter = new RateLimiter('ask', 10, 60_000);

/** Crowd Pulse: ten taps per ten seconds per fan. */
export const reactionLimiter = new RateLimiter('react', 10, 10_000);

export const limiters = [chatLimiter, askLimiter, reactionLimiter];

/** Moves every limit onto Redis when one is configured. Safe to call twice. */
export async function initRateLimiters(): Promise<void> {
  const redis = await getSharedRedis();
  for (const limiter of limiters) limiter.useRedis(redis);
  if (redis) logger.info('rate limits: shared across instances in redis');
}

const sweeper = setInterval(() => {
  for (const limiter of limiters) limiter.sweep();
}, 60_000);
sweeper.unref?.();
