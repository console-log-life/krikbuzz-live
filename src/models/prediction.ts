import { Schema, model, type InferSchemaType } from 'mongoose';
import { BUCKETS } from '../core/predictions.js';

const predictionSchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    cycle: { type: Number, required: true, default: 1 },
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    userName: { type: String, required: true },
    innings: { type: Number, required: true },
    /** Zero-based over index, matching the ball documents. */
    over: { type: Number, required: true },
    bucket: { type: String, enum: BUCKETS, required: true },
    points: { type: Number, required: true, default: 0 },
    /** Set once the over has been scored. Keeps scoring idempotent. */
    scoredAt: { type: Date, default: null },
    actualRuns: { type: Number, default: null },
    actualBucket: { type: String, default: null },
  },
  { timestamps: true, collection: 'predictions', versionKey: false },
);

// One prediction per fan per over.
predictionSchema.index({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true });
predictionSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1 });

export type PredictionDoc = InferSchemaType<typeof predictionSchema>;

export const Prediction = model('Prediction', predictionSchema);
