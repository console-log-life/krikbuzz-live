import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';

const KEY = 'krikbuzz:simulator:leader';
const TTL_MS = 15_000;
const RENEW_MS = 5_000;

/**
 * Picks one instance to run the ball simulator.
 *
 * Without Redis there is only one instance, so it always leads. With Redis the
 * instances race for a key with SET NX PX; the winner renews it while it lives,
 * and if it dies the key expires and another instance takes over. Without this,
 * two instances behind a load balancer would each generate balls for the same
 * match.
 */
export class SimulatorLock {
  private client: Redis | null = null;
  private renewTimer: NodeJS.Timeout | null = null;
  private held = false;

  get isLeader(): boolean {
    return this.held;
  }

  get mode(): 'single-instance' | 'redis-lock' {
    return this.client ? 'redis-lock' : 'single-instance';
  }

  async acquire(): Promise<boolean> {
    if (!env.redisUrl) {
      this.held = true;
      return true;
    }
    try {
      const { Redis: RedisClient } = await import('ioredis');
      this.client = new RedisClient(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
      await this.client.connect();
      const result = await this.client.set(KEY, env.instanceId, 'PX', TTL_MS, 'NX');
      this.held = result === 'OK';
      if (this.held) {
        this.startRenewal();
        logger.info('simulator lock acquired', { instanceId: env.instanceId });
      } else {
        logger.info('simulator lock held elsewhere; this instance only fans out', {
          instanceId: env.instanceId,
        });
        this.watchForVacancy();
      }
      return this.held;
    } catch (err) {
      logger.warn('simulator lock: redis unavailable, assuming single instance', {
        error: (err as Error).message,
      });
      this.held = true;
      return true;
    }
  }

  private startRenewal(): void {
    this.renewTimer = setInterval(() => {
      void this.renew();
    }, RENEW_MS);
    this.renewTimer.unref?.();
  }

  private async renew(): Promise<void> {
    if (!this.client) return;
    try {
      const owner = await this.client.get(KEY);
      if (owner === env.instanceId) {
        await this.client.pexpire(KEY, TTL_MS);
      } else {
        this.held = false;
        logger.warn('simulator lock lost', { owner });
      }
    } catch (err) {
      logger.warn('simulator lock renew failed', { error: (err as Error).message });
    }
  }

  /** Polls so a standby instance can take over if the leader disappears. */
  private watchForVacancy(): void {
    const timer = setInterval(() => {
      void (async () => {
        if (!this.client || this.held) return;
        try {
          const result = await this.client.set(KEY, env.instanceId, 'PX', TTL_MS, 'NX');
          if (result === 'OK') {
            this.held = true;
            this.startRenewal();
            logger.info('simulator lock taken over', { instanceId: env.instanceId });
            clearInterval(timer);
          }
        } catch {
          /* retried on the next tick */
        }
      })();
    }, RENEW_MS);
    timer.unref?.();
  }

  async release(): Promise<void> {
    if (this.renewTimer) clearInterval(this.renewTimer);
    this.renewTimer = null;
    if (this.client) {
      try {
        const owner = await this.client.get(KEY);
        if (owner === env.instanceId) await this.client.del(KEY);
      } catch {
        /* the key expires on its own */
      }
      await this.client.quit().catch(() => undefined);
      this.client = null;
    }
    this.held = false;
  }
}

export const simulatorLock = new SimulatorLock();
