import http from 'node:http';
import { assertProductionConfig, developmentConfigWarnings, env } from './config/env.js';
import { logger } from './util/logger.js';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo } from './db/mongo.js';
import { runMigrations } from './db/migrations.js';
import { seedAdmin } from './services/authService.js';
import { attachWebSocketServer } from './ws/server.js';
import { hub } from './ws/hub.js';
import { eventBus } from './bus/eventBus.js';
import { pulseService } from './services/pulseService.js';
import { pushService } from './services/pushService.js';
import { metrics } from './services/metrics.js';
import { initRateLimiters } from './services/rateLimiter.js';
import { closeSharedRedis } from './bus/redisClient.js';
import { simulatorLock } from './bus/lock.js';
import { simulator } from './sim/simulator.js';
import { commentaryQueue } from './features/commentary.js';
import { commentaryBatcher } from './features/commentaryBatch.js';

/** How long a planned shutdown is allowed to take before the process exits anyway. */
const SHUTDOWN_GRACE_MS = 10_000;

async function main(): Promise<void> {
  // Production refuses to start on development defaults rather than quietly
  // writing to the wrong database or signing tokens with a published secret.
  const problems = assertProductionConfig();
  if (problems.length > 0) {
    logger.error('refusing to start: configuration is incomplete', { problems });
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  // Development keeps its defaults so `npm run dev` needs no setup, but it says
  // which ones are still in place.
  for (const warning of developmentConfigWarnings()) {
    logger.warn('development default in use', { warning });
  }

  // The event-loop histogram starts before anything else, so the numbers cover
  // the whole life of the process.
  metrics.start();

  await connectMongo();
  await runMigrations();
  await seedAdmin();
  await eventBus.init();
  await initRateLimiters();
  await pulseService.init();
  await pushService.init();

  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocketServer(server);

  await simulator.init();

  // Only one instance generates balls. Everyone else just fans out what arrives
  // over Redis, so two instances behind a load balancer do not double the feed.
  const isLeader = await simulatorLock.acquire();
  if (env.simulatorEnabled && isLeader) {
    simulator.start();
    // The instance that bowls the balls is the one that writes their model
    // commentary, so two instances cannot ask for the same lines twice.
    commentaryBatcher.start();
  } else {
    logger.info('simulator not started on this instance', {
      enabled: env.simulatorEnabled,
      leader: isLeader,
      lockMode: simulatorLock.mode,
    });
  }

  server.listen(env.port, () => {
    logger.info('krikbuzz live listening', {
      port: env.port,
      instanceId: env.instanceId,
      ws: `/ws?matchId=${env.demoMatchId}&since=0`,
    });
  });

  /**
   * A planned shutdown, in the order that loses the least.
   *
   * Stop making balls, tell every socket why it is about to close (so it
   * reconnects with its own `since` and replays the gap), stop accepting new
   * work, let the commentary already queued finish writing, then release the
   * simulator lock and close Redis and Mongo. A hard timer makes sure a stuck
   * dependency cannot hold the process open for ever.
   */
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });

    const hardStop = setTimeout(() => {
      logger.warn('shutdown took too long; exiting anyway');
      process.exit(0);
    }, SHUTDOWN_GRACE_MS);
    hardStop.unref?.();

    simulator.stop();
    commentaryBatcher.stop();
    hub.closeAll();
    wss.close();
    server.close();

    const settled = await commentaryQueue.settle(3_000);
    if (!settled) logger.warn('commentary queue did not drain before shutdown');

    await simulatorLock.release();
    await pulseService.close();
    await eventBus.close();
    metrics.stop();
    await closeSharedRedis();
    await disconnectMongo();
    logger.info('shutdown complete', { signal });
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: Error) => {
  logger.error('failed to start', { error: err.message, stack: err.stack });
  process.exit(1);
});
