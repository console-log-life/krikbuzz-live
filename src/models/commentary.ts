import { Schema, model, type InferSchemaType } from 'mongoose';

const commentarySchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    /** The seq of the ball this line describes. */
    ballSeq: { type: Number, required: true },
    /** The language this line is written in. */
    lang: { type: String, enum: ['en', 'hi', 'hinglish'], required: true, default: 'en' },
    text: { type: String, required: true },
    source: { type: String, enum: ['llm', 'template'], required: true },
  },
  { timestamps: true, collection: 'commentary', versionKey: false },
);

// One line per ball per language.
commentarySchema.index({ matchId: 1, ballSeq: 1, lang: 1 }, { unique: true });

export type CommentaryDoc = InferSchemaType<typeof commentarySchema>;

export const Commentary = model('Commentary', commentarySchema);
