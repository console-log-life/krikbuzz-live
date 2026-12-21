import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../util/async.js';
import { requireAuth } from '../middleware/auth.js';
import { pushService } from '../services/pushService.js';
import { env } from '../config/env.js';

export const pushRouter: Router = Router();

const subscriptionSchema = z.object({
  matchId: z.string().trim().min(1).max(64).optional(),
  subscription: z.object({
    endpoint: z.string().url().max(1_000),
    keys: z.object({
      p256dh: z.string().min(1).max(500),
      auth: z.string().min(1).max(500),
    }),
  }),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().url().max(1_000),
});

/** The public key is public by design; the client needs it to subscribe. */
pushRouter.get(
  '/push/key',
  asyncHandler(async (_req, res) => {
    res.json(pushService.status);
  }),
);

pushRouter.post(
  '/push/subscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = subscriptionSchema.parse(req.body);
    const user = req.user!;
    const matchId = body.matchId ?? env.demoMatchId;
    await pushService.subscribe({
      userId: user.id,
      matchId,
      subscription: body.subscription,
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
    });
    res.status(201).json({ subscribed: true, matchId });
  }),
);

pushRouter.delete(
  '/push/subscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = unsubscribeSchema.parse(req.body);
    res.json(await pushService.unsubscribe(req.user!.id, body.endpoint));
  }),
);
