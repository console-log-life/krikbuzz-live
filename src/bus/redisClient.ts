import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';

/**
 * One shared Redis connection for ordinary commands.
 *
 * Pub/sub needs its own sockets (a subscribed connection cannot run commands),
 * so `eventBus` keeps those. Everything else — reaction counts, shared rate
 * limit windows — goes through this one, so an instance opens three Redis
 * connections rather than one per feature.
 *
 * Without `REDIS_URL` this returns null and every caller keeps its in-process
 * behaviour, which is the single-instance path and is always correct there.
 */
let client: Redis | null = null;
let attempted = false;

export async function getSharedRedis(): Promise<Redis | null> {
  if (client) return client;
  if (attempted || !env.redisUrl) return null;
  attempted = true;

  try {
    const { Redis: RedisClient } = await import('ioredis');
    const connection = new RedisClient(env.redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    await connection.connect();
    connection.on('error', (err: Error) => logger.warn('redis error', { error: err.message }));
    client = connection;
    logger.info('redis: shared connection ready');
    return client;
  } catch (err) {
    logger.warn('redis: shared connection unavailable', { error: (err as Error).message });
    return null;
  }
}

export async function closeSharedRedis(): Promise<void> {
  const connection = client;
  client = null;
  attempted = false;
  if (connection) await connection.quit().catch(() => undefined);
}

/** Test seam: run the shared-connection paths against a Redis of the test's choosing. */
export function setSharedRedis(connection: Redis | null): void {
  client = connection;
  attempted = connection !== null;
}
