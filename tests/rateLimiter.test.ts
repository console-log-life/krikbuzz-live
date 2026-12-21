import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '../src/services/rateLimiter.js';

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
