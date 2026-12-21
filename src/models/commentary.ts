import { Schema, model, type InferSchemaType } from 'mongoose';

const commentarySchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    /** The seq of the ball this line describes. */
    ballSeq: { type: Number, required: true },
    text: { type: String, required: true },
    source: { type: String, enum: ['llm', 'template'], required: true },
  },
  { timestamps: true, collection: 'commentary', versionKey: false },
);

commentarySchema.index({ matchId: 1, ballSeq: 1 }, { unique: true });

export type CommentaryDoc = InferSchemaType<typeof commentarySchema>;

export const Commentary = model('Commentary', commentarySchema);
