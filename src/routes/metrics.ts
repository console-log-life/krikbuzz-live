import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { hub } from '../ws/hub.js';
import { metrics } from '../services/metrics.js';

export const metricsRouter: Router = Router();

/**
 * The operational view: what this instance has actually done.
 *
 * Admin only, because it names the matches being watched and how many people
 * are on each one. It reads counters that are already in memory, so polling it
 * every few seconds costs nothing.
 */
metricsRouter.get('/metrics', requireAuth, requireAdmin, (_req, res) => {
  res.json(metrics.snapshot(hub.socketCounts()));
});

/**
 * Starts the counters again from zero.
 *
 * Used by the ramp load test to make each step's numbers cover that step only,
 * and by the admin page's "reset" button. Nothing else in the app reads these
 * counters, so clearing them affects no behaviour.
 */
metricsRouter.post('/metrics/reset', requireAuth, requireAdmin, (_req, res) => {
  metrics.reset();
  res.json({ reset: true });
});
