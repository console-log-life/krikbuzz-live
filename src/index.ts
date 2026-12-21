import http from 'node:http';
import { env } from './config/env.js';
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
import { initRateLimiters } from './services/rateLimiter.js';
import { closeSharedRedis } from './bus/redisClient.js';
import { simulatorLock } from './bus/lock.js';
import { simulator } from './sim/simulator.js';

async function main(): Promise<void> {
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

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('shutting down', { signal });
    simulator.stop();
    hub.closeAll();
    wss.close();
    server.close();
    await simulatorLock.release();
    await pulseService.close();
    await eventBus.close();
    await closeSharedRedis();
    await disconnectMongo();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: Error) => {
  logger.error('failed to start', { error: err.message, stack: err.stack });
  process.exit(1);
});
