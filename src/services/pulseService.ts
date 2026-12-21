import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { ReactionTally } from '../models/reaction.js';
import { latestSeq } from './ballService.js';
import {
  PULSE_INTERVAL_MS,
  PULSE_WINDOW_MS,
  REACTION_WINDOW_BALLS,
  decayPeak,
  intensityFrom,
  isWithinWindow,
  openWindow,
  ratePerSecond,
  reactionDelta,
  topReactions,
  totalReactions,
  type Reaction,
  type ReactionCounts,
} from '../core/pulse.js';
import { conflict } from '../util/errors.js';
import { hub } from '../ws/hub.js';
import type { PulseMessage } from '../ws/messages.js';

/** How long a ball's live counters stay in Redis before expiring. */
const REDIS_TTL_SECONDS = 600;

export interface ReactInput {
  matchId: string;
  seq: number;
  userId: string;
  emoji: Reaction;
}

export interface PulseView {
  seq: number;
  counts: ReactionCounts;
  top: { emoji: Reaction; count: number }[];
  total: number;
  intensity: number;
}

/**
 * Where live reaction counts are kept.
 *
 * One instance keeps them in memory. With `REDIS_URL` set they live in Redis
 * instead, so every instance counts the same crowd: `HINCRBY` for the tallies,
 * a hash of fan to emoji so a changed vote moves rather than doubles, and a
 * per-second counter so the noise meter is measured across all instances.
 */
interface PulseStore {
  /** Applies one fan's tap. Returns false when nothing changed. */
  apply(matchId: string, seq: number, userId: string, emoji: Reaction): Promise<boolean>;
  counts(matchId: string, seq: number): Promise<ReactionCounts>;
  /** Reactions a second over the smoothing window. */
  rate(matchId: string, now: number): Promise<number>;
  drop(matchId: string, seq: number): Promise<void>;
  clear(): void;
}

class MemoryPulseStore implements PulseStore {
  private readonly tallies = new Map<string, Map<Reaction, number>>();
  private readonly votes = new Map<string, Map<string, Reaction>>();
  private readonly times = new Map<string, number[]>();

  private key(matchId: string, seq: number): string {
    return `${matchId}:${seq}`;
  }

  async apply(matchId: string, seq: number, userId: string, emoji: Reaction): Promise<boolean> {
    const key = this.key(matchId, seq);
    const votes = this.votes.get(key) ?? new Map<string, Reaction>();
    const delta = reactionDelta(votes.get(userId) ?? null, emoji);
    if (!delta.changed) return false;

    const tally = this.tallies.get(key) ?? new Map<Reaction, number>();
    if (delta.decrement) {
      tally.set(delta.decrement, Math.max(0, (tally.get(delta.decrement) ?? 0) - 1));
    }
    if (delta.increment) tally.set(delta.increment, (tally.get(delta.increment) ?? 0) + 1);
    votes.set(userId, emoji);

    this.tallies.set(key, tally);
    this.votes.set(key, votes);

    const now = Date.now();
    const times = (this.times.get(matchId) ?? []).filter((at) => at > now - PULSE_WINDOW_MS);
    times.push(now);
    this.times.set(matchId, times);
    return true;
  }

  async counts(matchId: string, seq: number): Promise<ReactionCounts> {
    const tally = this.tallies.get(this.key(matchId, seq));
    if (!tally) return {};
    const counts: ReactionCounts = {};
    for (const [emoji, count] of tally) if (count > 0) counts[emoji] = count;
    return counts;
  }

  async rate(matchId: string, now: number): Promise<number> {
    return ratePerSecond(this.times.get(matchId) ?? [], now);
  }

  async drop(matchId: string, seq: number): Promise<void> {
    const key = this.key(matchId, seq);
    this.tallies.delete(key);
    this.votes.delete(key);
  }

  clear(): void {
    this.tallies.clear();
    this.votes.clear();
    this.times.clear();
  }
}

class RedisPulseStore implements PulseStore {
  constructor(private readonly redis: Redis) {}

  private countsKey(matchId: string, seq: number): string {
    return `krikbuzz:pulse:c:${matchId}:${seq}`;
  }

  private votesKey(matchId: string, seq: number): string {
    return `krikbuzz:pulse:u:${matchId}:${seq}`;
  }

  private rateKey(matchId: string, second: number): string {
    return `krikbuzz:pulse:r:${matchId}:${second}`;
  }

  async apply(matchId: string, seq: number, userId: string, emoji: Reaction): Promise<boolean> {
    const votesKey = this.votesKey(matchId, seq);
    const countsKey = this.countsKey(matchId, seq);
    const previous = (await this.redis.hget(votesKey, userId)) as Reaction | null;
    const delta = reactionDelta(previous, emoji);
    if (!delta.changed) return false;

    const pipeline = this.redis.multi();
    if (delta.decrement) pipeline.hincrby(countsKey, delta.decrement, -1);
    if (delta.increment) pipeline.hincrby(countsKey, delta.increment, 1);
    pipeline.hset(votesKey, userId, emoji);
    pipeline.expire(countsKey, REDIS_TTL_SECONDS);
    pipeline.expire(votesKey, REDIS_TTL_SECONDS);
    const second = Math.floor(Date.now() / 1_000);
    pipeline.incr(this.rateKey(matchId, second));
    pipeline.expire(this.rateKey(matchId, second), Math.ceil(PULSE_WINDOW_MS / 1_000) + 5);
    await pipeline.exec();
    return true;
  }

  async counts(matchId: string, seq: number): Promise<ReactionCounts> {
    const raw = await this.redis.hgetall(this.countsKey(matchId, seq));
    const counts: ReactionCounts = {};
    for (const [emoji, value] of Object.entries(raw ?? {})) {
      const count = Number(value);
      if (count > 0) counts[emoji as Reaction] = count;
    }
    return counts;
  }

  async rate(matchId: string, now: number): Promise<number> {
    const seconds = Math.ceil(PULSE_WINDOW_MS / 1_000);
    const current = Math.floor(now / 1_000);
    const keys = Array.from({ length: seconds }, (_, i) => this.rateKey(matchId, current - i));
    const values = await this.redis.mget(keys);
    const total = values.reduce((sum, value) => sum + Number(value ?? 0), 0);
    return total / seconds;
  }

  async drop(matchId: string, seq: number): Promise<void> {
    await this.redis.del(this.countsKey(matchId, seq), this.votesKey(matchId, seq));
  }

  clear(): void {
    /* Redis keys expire on their own. */
  }
}

export interface PulseServiceOptions {
  /** Overridden in tests to capture messages instead of writing to sockets. */
  publish?: (matchId: string, message: PulseMessage) => void;
  now?: () => number;
}

/**
 * Crowd Pulse.
 *
 * Reactions are never fanned out one by one. They are counted, and the match
 * gets at most one `pulse` message a second however many thousands of fans are
 * tapping, so the cost of the crowd is bounded by the clock rather than by its
 * size. Nothing here sits on the ball path: reactions arrive over HTTP, and the
 * pulse timer is independent of the simulator.
 */
export class PulseService {
  private store: PulseStore = new MemoryPulseStore();
  private redis: Redis | null = null;
  private readonly peak = new Map<string, number>();
  private readonly peakAt = new Map<string, number>();
  private readonly latest = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly lastPublishedAt = new Map<string, number>();
  private readonly publish: (matchId: string, message: PulseMessage) => void;
  private readonly now: () => number;

  constructor(options: PulseServiceOptions = {}) {
    this.publish =
      options.publish ??
      ((matchId, message) => {
        // Local sockets only. Each instance aggregates its own fan-out from
        // counts that Redis already shares, so the crowd is counted once but
        // never published twice.
        hub.broadcastEvent(matchId, message);
      });
    this.now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    if (!env.redisUrl) return;
    try {
      const { Redis: RedisClient } = await import('ioredis');
      this.redis = new RedisClient(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
      await this.redis.connect();
      this.redis.on('error', (err: Error) =>
        logger.warn('pulse redis error', { error: err.message }),
      );
      this.store = new RedisPulseStore(this.redis);
      logger.info('crowd pulse: counting in redis');
    } catch (err) {
      logger.warn('crowd pulse: redis unavailable, counting in memory', {
        error: (err as Error).message,
      });
      this.redis = null;
    }
  }

  /**
   * Called for every ball on every instance. Advances the reaction window and
   * writes the counts of a ball that has just left it.
   */
  noteBall(matchId: string, seq: number): void {
    const previous = this.latest.get(matchId) ?? 0;
    if (seq <= previous) return;
    this.latest.set(matchId, seq);

    // Balls that have just dropped out of the window. Only the last few can hold
    // any counts, so a long jump (a restart, say) stays bounded.
    const newestClosed = seq - REACTION_WINDOW_BALLS;
    const oldestOpen = Math.max(1, previous - (REACTION_WINDOW_BALLS - 1), newestClosed - (REACTION_WINDOW_BALLS - 1));
    for (let closing = oldestOpen; closing <= newestClosed; closing += 1) {
      void this.persist(matchId, closing);
    }
  }

  /** The highest seq this instance knows about, read from the feed or the database. */
  private async latestFor(matchId: string): Promise<number> {
    const known = this.latest.get(matchId);
    if (known !== undefined) return known;
    const fromDb = await latestSeq(matchId);
    this.latest.set(matchId, fromDb);
    return fromDb;
  }

  async react(input: ReactInput): Promise<PulseView> {
    const latest = await this.latestFor(input.matchId);
    if (!isWithinWindow(input.seq, latest)) {
      throw conflict(
        'reaction_window_closed',
        `Ball ${input.seq} is no longer open for reactions; only the last 3 balls are.`,
      );
    }

    const changed = await this.store.apply(input.matchId, input.seq, input.userId, input.emoji);
    if (changed) this.schedule(input.matchId);
    return this.view(input.matchId, input.seq);
  }

  /** The current reading for one ball, for the REST endpoint and the broadcast. */
  async view(matchId: string, seq: number): Promise<PulseView> {
    const counts = await this.countsFor(matchId, seq);
    return {
      seq,
      counts,
      top: topReactions(counts),
      total: totalReactions(counts),
      intensity: await this.intensity(matchId),
    };
  }

  /**
   * The noise reading, against a peak that decays towards the current rate.
   *
   * Reading it advances the decay, which is what makes a quiet over after a
   * roar read as quiet rather than as nothing at all.
   */
  private async intensity(matchId: string): Promise<number> {
    const now = this.now();
    const rate = await this.store.rate(matchId, now);
    const previous = this.peak.get(matchId) ?? 0;
    const peak = decayPeak(previous, rate, now - (this.peakAt.get(matchId) ?? now));
    this.peak.set(matchId, peak);
    this.peakAt.set(matchId, now);
    return intensityFrom(rate, peak);
  }

  /** Counts for every ball still open, oldest first. */
  async windowCounts(matchId: string, latestSeq: number): Promise<
    { seq: number; counts: ReactionCounts }[]
  > {
    const seqs = openWindow(latestSeq);
    const counts = await Promise.all(seqs.map((seq) => this.store.counts(matchId, seq)));
    return seqs.map((seq, index) => ({ seq, counts: counts[index] ?? {} }));
  }

  /** Live counts while a ball is open, the stored tally once it has closed. */
  private async countsFor(matchId: string, seq: number): Promise<ReactionCounts> {
    const live = await this.store.counts(matchId, seq);
    if (totalReactions(live) > 0) return live;

    const stored = await ReactionTally.findOne({ matchId, ballSeq: seq }).lean();
    if (!stored) return {};
    const counts: ReactionCounts = {};
    const entries = stored.counts instanceof Map ? stored.counts.entries() : Object.entries(stored.counts ?? {});
    for (const [emoji, count] of entries) {
      if (Number(count) > 0) counts[emoji as Reaction] = Number(count);
    }
    return counts;
  }

  /**
   * Queues the next pulse. Already-queued matches are left alone and a match
   * that has just been published waits out the rest of its second, so the rate
   * is one message a second no matter how fast the taps arrive.
   */
  private schedule(matchId: string): void {
    if (this.timers.has(matchId)) return;
    const since = this.now() - (this.lastPublishedAt.get(matchId) ?? 0);
    const wait = Math.max(0, PULSE_INTERVAL_MS - since);
    const timer = setTimeout(() => {
      this.timers.delete(matchId);
      void this.flush(matchId);
    }, wait);
    timer.unref?.();
    this.timers.set(matchId, timer);
  }

  /**
   * Publishes the pulse for every ball still open.
   *
   * The newest ball keeps the top-level `seq`, `counts` and `total` it has
   * always had; `balls` carries the whole three-ball window, so a tap on the
   * previous delivery reaches every fan rather than only the one who sent it.
   */
  async flush(matchId: string): Promise<PulseMessage | null> {
    const seq = this.latest.get(matchId) ?? (await this.latestFor(matchId));
    if (seq <= 0) return null;
    this.lastPublishedAt.set(matchId, this.now());

    const balls = await this.windowCounts(matchId, seq);
    const newest = balls[balls.length - 1]?.counts ?? {};
    const message: PulseMessage = {
      type: 'pulse',
      matchId,
      seq,
      counts: newest,
      intensity: await this.intensity(matchId),
      total: totalReactions(newest),
      balls: balls as PulseMessage['balls'],
    };
    this.publish(matchId, message);
    return message;
  }

  /** Writes a closed ball's counts, so they survive a restart. Never throws. */
  private async persist(matchId: string, seq: number): Promise<void> {
    // 1 === connected. Without a database the live counts simply stay where they
    // are; a tally is a convenience, never the source of truth for a live ball.
    if (mongoose.connection.readyState !== 1) return;
    try {
      const counts = await this.store.counts(matchId, seq);
      const total = totalReactions(counts);
      if (total > 0) {
        await ReactionTally.updateOne(
          { matchId, ballSeq: seq },
          { $set: { counts, total } },
          { upsert: true },
        );
      }
      await this.store.drop(matchId, seq);
    } catch (err) {
      logger.warn('reaction tally not stored', { matchId, seq, error: (err as Error).message });
    }
  }

  /** Test seam: forgets every count, window and timer. */
  reset(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.lastPublishedAt.clear();
    this.latest.clear();
    this.peak.clear();
    this.peakAt.clear();
    this.store.clear();
  }

  async close(): Promise<void> {
    this.reset();
    await this.redis?.quit().catch(() => undefined);
    this.redis = null;
  }
}

export const pulseService = new PulseService();
