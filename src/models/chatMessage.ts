import { Schema, model, type InferSchemaType } from 'mongoose';

const chatMessageSchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    userName: { type: String, required: true },
    text: { type: String, required: true, maxlength: 280 },
    /** How the message was cleared: by the model, or by the local fallback filter. */
    moderatedBy: { type: String, enum: ['llm', 'fallback'], required: true, default: 'fallback' },
  },
  { timestamps: true, collection: 'chat_messages', versionKey: false },
);

chatMessageSchema.index({ matchId: 1, createdAt: -1 });

export type ChatMessageDoc = InferSchemaType<typeof chatMessageSchema>;

export const ChatMessage = model('ChatMessage', chatMessageSchema);
