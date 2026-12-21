import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * One browser's push endpoint, per fan and per match.
 *
 * The endpoint is the identity: a browser that re-subscribes gets the same row
 * back rather than a duplicate, and an endpoint the push service has retired
 * (404 or 410) is deleted the first time a send fails.
 */
const pushSubscriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    matchId: { type: String, required: true, index: true },
    endpoint: { type: String, required: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    userAgent: { type: String, default: '' },
    lastSentAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'push_subscriptions', versionKey: false },
);

pushSubscriptionSchema.index({ endpoint: 1 }, { unique: true });

export type PushSubscriptionDoc = InferSchemaType<typeof pushSubscriptionSchema>;

export const PushSubscription = model('PushSubscription', pushSubscriptionSchema);
