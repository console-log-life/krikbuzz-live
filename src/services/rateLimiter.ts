/**
 * Sliding-window rate limiting, held in this process.
 *
 * Correct for a single instance, and for several instances behind a load
 * balancer with sticky sessions, since a fan's requests then land on one of
 * them. Without sticky sessions the effective limit becomes the window times the
 * number of instances; moving the window into a Redis sorted set
 * (ZREMRANGEBYSCORE then ZCARD then ZADD, under one key per user) would close
 * that gap, and is the one piece of state this server keeps in memory.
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

/** Chat: five messages per ten seconds per user. */
export const chatLimiter = new SlidingWindowLimiter(5, 10_000);

/** "Ask the match" is backed by a model, so it gets a tighter window. */
export const askLimiter = new SlidingWindowLimiter(10, 60_000);

/** Crowd Pulse: ten taps per ten seconds per fan. */
export const reactionLimiter = new SlidingWindowLimiter(10, 10_000);

const sweeper = setInterval(() => {
  chatLimiter.sweep();
  askLimiter.sweep();
  reactionLimiter.sweep();
}, 60_000);
sweeper.unref?.();
