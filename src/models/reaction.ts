import { Schema, model, type InferSchemaType } from 'mongoose';

/**
 * Final reaction counts for one ball.
 *
 * Live counting happens in memory (or in Redis across instances); a ball's
 * counts are written here once it leaves the three-ball reaction window and can
 * no longer change, so the feed can still show them after a reload.
 */
const reactionSchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    cycle: { type: Number, required: true, default: 1 },
    ballSeq: { type: Number, required: true },
    /** Emoji to count. Only the allow-list in `src/core/pulse.ts` appears here. */
    counts: { type: Map, of: Number, default: () => ({}) },
    total: { type: Number, required: true, default: 0 },
  },
  { timestamps: true, collection: 'reactions', versionKey: false },
);

reactionSchema.index({ matchId: 1, ballSeq: 1 }, { unique: true });

export type ReactionDoc = InferSchemaType<typeof reactionSchema>;

export const ReactionTally = model('Reaction', reactionSchema);
