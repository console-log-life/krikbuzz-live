import { Types } from 'mongoose';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { metrics } from './metrics.js';
import { PushSubscription } from '../models/pushSubscription.js';
import type { BallPayload } from '../models/ball.js';
import { AppError } from '../util/errors.js';

/** How many pushes are in flight at once. Enough to be quick, not a flood. */
export const PUSH_CONCURRENCY = 10;

/** Nobody needs a wicket alert from an hour ago. */
export const PUSH_TTL_SECONDS = 600;

export interface WebPushKeys {
  p256dh: string;
  auth: string;
}

export interface WebPushSubscription {
  endpoint: string;
  keys: WebPushKeys;
}

export interface PushSendResult {
  statusCode: number;
}

/** The transport. Swapped for a fake in tests, so no test ever leaves the machine. */
export type PushSender = (
  subscription: WebPushSubscription,
  payload: string,
) => Promise<PushSendResult>;

export interface NotifyOutcome {
  sent: number;
  removed: number;
  failed: number;
}

export interface SubscribeInput {
  userId: string;
  matchId: string;
  subscription: WebPushSubscription;
  userAgent?: string;
}

function isGone(statusCode: number): boolean {
  return statusCode === 404 || statusCode === 410;
}

/**
 * Wicket alerts over the Web Push protocol.
 *
 * Everything here runs after a ball has been broadcast and is never awaited by
 * the simulator, so a slow push service cannot sit between a wicket and the
 * people watching. With no VAPID keys configured the feature reports itself as
 * off and the endpoints say so plainly, rather than failing at send time.
 */
export class PushService {
  private sender: PushSender | null = null;
  private configured = false;

  get isConfigured(): boolean {
    return this.configured;
  }

  /** Why the feature is off, for the API and the UI to show. */
  get status(): { enabled: boolean; reason: string | null; publicKey: string | null } {
    if (this.configured) {
      return { enabled: true, reason: null, publicKey: env.vapidPublicKey };
    }
    return {
      enabled: false,
      reason: 'Push alerts are off: the server has no VAPID keys configured.',
      publicKey: null,
    };
  }

  async init(): Promise<void> {
    if (!env.vapidPublicKey || !env.vapidPrivateKey) {
      logger.info('web push: off (VAPID keys not set)');
      return;
    }
    try {
      // web-push 4 is ESM with named exports and no default export, so the
      // namespace object is what to call; `.default` here would be undefined.
      const webPush = await import('web-push');
      webPush.setVapidDetails(env.vapidSubject, env.vapidPublicKey, env.vapidPrivateKey);
      this.sender = async (subscription, payload) => {
        const result = await webPush.sendNotification(
          { endpoint: subscription.endpoint, keys: subscription.keys },
          payload,
          { TTL: PUSH_TTL_SECONDS, urgency: 'high' },
        );
        return { statusCode: result.statusCode };
      };
      this.configured = true;
      logger.info('web push: ready', { subject: env.vapidSubject });
    } catch (err) {
      logger.warn('web push: could not start', { error: (err as Error).message });
      this.configured = false;
    }
  }

  /** Test seam: a sender that records calls instead of reaching the network. */
  setSender(sender: PushSender | null): void {
    this.sender = sender;
    this.configured = sender !== null;
  }

  async subscribe(input: SubscribeInput): Promise<{ subscribed: true }> {
    if (!this.configured) {
      throw new AppError(503, 'push_disabled', this.status.reason as string);
    }
    await PushSubscription.findOneAndUpdate(
      { endpoint: input.subscription.endpoint },
      {
        $set: {
          userId: new Types.ObjectId(input.userId),
          matchId: input.matchId,
          endpoint: input.subscription.endpoint,
          keys: input.subscription.keys,
          userAgent: input.userAgent ?? '',
        },
      },
      { upsert: true },
    );
    return { subscribed: true };
  }

  /** Removing a subscription works whether or not push is configured. */
  async unsubscribe(userId: string, endpoint: string): Promise<{ removed: number }> {
    const result = await PushSubscription.deleteOne({
      endpoint,
      userId: new Types.ObjectId(userId),
    });
    return { removed: result.deletedCount ?? 0 };
  }

  async countFor(userId: string, matchId: string): Promise<number> {
    return PushSubscription.countDocuments({ userId: new Types.ObjectId(userId), matchId });
  }

  /**
   * Alerts every subscribed fan of this match that a wicket has fallen.
   *
   * Only wickets: a push for every delivery would be unusable and would burn a
   * fan's battery. Sends run a few at a time, and an endpoint the push service
   * has retired is deleted rather than retried for ever.
   */
  async notifyWicket(matchId: string, ball: BallPayload): Promise<NotifyOutcome> {
    const outcome: NotifyOutcome = { sent: 0, removed: 0, failed: 0 };
    if (!this.configured || !this.sender || !ball.wicket) return outcome;

    const subscriptions = await PushSubscription.find({ matchId }).lean();
    if (subscriptions.length === 0) return outcome;

    const payload = JSON.stringify({
      title: 'Wicket!',
      body: `${ball.wicket.playerOut} ${ball.wicket.kind.replace(/-/g, ' ')} \u00b7 ${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs}`,
      matchId,
      seq: ball.seq,
      url: `/match/${matchId}`,
    });

    const expired: string[] = [];
    const queue = [...subscriptions];

    const worker = async (): Promise<void> => {
      for (;;) {
        const subscription = queue.shift();
        if (!subscription) return;
        if (!subscription.keys?.p256dh || !subscription.keys.auth) {
          expired.push(subscription.endpoint);
          continue;
        }
        try {
          const result = await (this.sender as PushSender)(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
            },
            payload,
          );
          if (isGone(Number(result?.statusCode ?? 200))) expired.push(subscription.endpoint);
          else outcome.sent += 1;
        } catch (err) {
          const statusCode = Number((err as { statusCode?: number }).statusCode ?? 0);
          if (isGone(statusCode)) expired.push(subscription.endpoint);
          else outcome.failed += 1;
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(PUSH_CONCURRENCY, queue.length) }, () => worker()),
    );

    if (expired.length > 0) {
      const result = await PushSubscription.deleteMany({ endpoint: { $in: expired } });
      outcome.removed = result.deletedCount ?? 0;
      logger.info('push subscriptions removed', { matchId, removed: outcome.removed });
    }

    if (outcome.sent > 0) {
      await PushSubscription.updateMany({ matchId }, { $set: { lastSentAt: new Date() } });
    }
    logger.debug('wicket push', { matchId, seq: ball.seq, ...outcome });
    metrics.recordPush(outcome);
    return outcome;
  }
}

export const pushService = new PushService();
