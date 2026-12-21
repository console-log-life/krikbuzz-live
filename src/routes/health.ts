import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { hub } from '../ws/hub.js';
import { simulator } from '../sim/simulator.js';
import { getSharedRedis } from '../bus/redisClient.js';
import { asyncHandler } from '../util/async.js';

export const healthRouter: Router = Router();

healthRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

/**
 * Readiness, for the platform to poll.
 *
 * `/health` says the process is up and must stay exactly `{ "status": "ok" }`;
 * this one says it can actually serve, which means the database answers and, if
 * Redis is configured, that it answers too. A failing dependency returns 503 so
 * the platform stops sending traffic here rather than serving errors.
 */
healthRouter.get(
  '/ready',
  asyncHandler(async (_req, res) => {
    const checks: Record<string, string> = {};

    try {
      await mongoose.connection.db?.admin().ping();
      checks['mongo'] = 'ok';
    } catch (err) {
      checks['mongo'] = `failed: ${(err as Error).message}`;
    }

    if (env.redisUrl) {
      try {
        const redis = await getSharedRedis();
        checks['redis'] = redis ? ((await redis.ping()) === 'PONG' ? 'ok' : 'unexpected reply') : 'unavailable';
      } catch (err) {
        checks['redis'] = `failed: ${(err as Error).message}`;
      }
    }

    const ready = Object.values(checks).every((value) => value === 'ok');
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      instanceId: env.instanceId,
      checks,
    });
  }),
);

/** Operational detail, kept off /health so that contract stays exactly { status }. */
healthRouter.get('/status', (_req, res) => {
  res.json({
    status: 'ok',
    instanceId: env.instanceId,
    mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    simulator: { running: simulator.isRunning, intervalMs: simulator.ballIntervalMs },
    sockets: hub.totalClients(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});
