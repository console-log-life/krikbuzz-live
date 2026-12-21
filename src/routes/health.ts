import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { hub } from '../ws/hub.js';
import { simulator } from '../sim/simulator.js';

export const healthRouter: Router = Router();

healthRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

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
