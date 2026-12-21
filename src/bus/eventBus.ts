import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { hub } from '../ws/hub.js';
import { pulseService } from '../services/pulseService.js';
import type { BallMessage, ServerMessage } from '../ws/messages.js';

const CHANNEL = 'krikbuzz:events';

interface Envelope {
  matchId: string;
  origin: string;
  payload: ServerMessage;
  /** When set, only the sockets of these fans receive the payload. */
  recipients?: string[];
}

/**
 * Delivers events to the sockets of this process and, when REDIS_URL is set, to
 * every other instance as well.
 *
 * With Redis on, the publishing instance does not fan out locally first: it
 * publishes, and the fan-out happens in the subscription handler on every
 * instance including itself. That keeps one code path, so a ball cannot be
 * delivered twice on the instance that produced it.
 */
class EventBus {
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private ready = false;

  get usingRedis(): boolean {
    return this.ready;
  }

  async init(): Promise<void> {
    if (!env.redisUrl) {
      logger.info('event bus: in-process only (REDIS_URL not set)');
      return;
    }
    try {
      const { Redis: RedisClient } = await import('ioredis');
      this.publisher = new RedisClient(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
      this.subscriber = new RedisClient(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
      await this.publisher.connect();
      await this.subscriber.connect();

      this.subscriber.on('message', (_channel: string, raw: string) => {
        try {
          const envelope = JSON.parse(raw) as Envelope;
          this.deliverLocally(envelope.matchId, envelope.payload, envelope.recipients);
        } catch (err) {
          logger.warn('bus: bad message', { error: (err as Error).message });
        }
      });
      await this.subscriber.subscribe(CHANNEL);

      this.publisher.on('error', (err: Error) => logger.warn('redis publisher error', { error: err.message }));
      this.subscriber.on('error', (err: Error) => logger.warn('redis subscriber error', { error: err.message }));

      this.ready = true;
      logger.info('event bus: redis pub/sub active', { instanceId: env.instanceId });
    } catch (err) {
      logger.warn('event bus: redis unavailable, staying in-process', {
        error: (err as Error).message,
      });
      this.ready = false;
    }
  }

  /** Publishes one ball to every instance (or just this one, without Redis). */
  publishBall(message: BallMessage): void {
    this.publish(message.matchId, message);
  }

  publishEvent(matchId: string, message: ServerMessage): void {
    this.publish(matchId, message);
  }

  /**
   * Publishes a message meant for particular fans only.
   *
   * The addressing travels in the envelope rather than in the payload, so a
   * client is never told who else is in its league, and an instance that holds
   * none of those fans simply drops it.
   */
  publishToUsers(matchId: string, userIds: readonly string[], message: ServerMessage): void {
    if (userIds.length === 0) return;
    this.publish(matchId, message, [...userIds]);
  }

  private publish(matchId: string, payload: ServerMessage, recipients?: string[]): void {
    if (this.ready && this.publisher) {
      const envelope: Envelope = { matchId, origin: env.instanceId, payload, ...(recipients ? { recipients } : {}) };
      // Fire and forget: the broadcast path must never wait on the network.
      this.publisher.publish(CHANNEL, JSON.stringify(envelope)).catch((err: Error) => {
        logger.warn('bus: publish failed, delivering locally', { error: err.message });
        this.deliverLocally(matchId, payload, recipients);
      });
      return;
    }
    this.deliverLocally(matchId, payload, recipients);
  }

  private deliverLocally(matchId: string, payload: ServerMessage, recipients?: string[]): void {
    if (recipients) {
      hub.sendToUsers(matchId, recipients, payload);
      return;
    }
    if (payload.type === 'ball') {
      hub.broadcastBall(payload);
      // Every instance sees every ball, so every instance knows which balls are
      // still open for reactions. A map write, after the broadcast.
      pulseService.noteBall(matchId, payload.seq);
      return;
    }
    if (payload.type === 'commentary') {
      // Each fan only receives the language they chose.
      hub.broadcastCommentary(payload);
      return;
    }
    hub.broadcastEvent(matchId, payload);
  }

  async close(): Promise<void> {
    this.ready = false;
    await Promise.allSettled([
      this.subscriber?.quit(),
      this.publisher?.quit(),
    ]);
    this.subscriber = null;
    this.publisher = null;
  }
}

export const eventBus = new EventBus();
