import { Types } from 'mongoose';
import { ChatMessage } from '../models/chatMessage.js';
import { Match } from '../models/match.js';
import { eventBus } from '../bus/eventBus.js';
import { moderateChat } from '../features/moderation.js';
import { chatLimiter } from './rateLimiter.js';
import { notFound, tooManyRequests, unprocessable } from '../util/errors.js';

export const MAX_CHAT_LENGTH = 280;

export interface ChatView {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface PostChatInput {
  matchId: string;
  userId: string;
  userName: string;
  text: string;
}

/**
 * Rate limit, then moderate, then store, then broadcast. A message that fails
 * moderation is never stored and never reaches another fan.
 */
export async function postChatMessage(input: PostChatInput): Promise<ChatView> {
  const match = await Match.exists({ _id: input.matchId });
  if (!match) throw notFound(`Match ${input.matchId} does not exist.`);

  const decision = await chatLimiter.check(`${input.matchId}:${input.userId}`);
  if (!decision.allowed) {
    throw tooManyRequests('Slow down: 5 messages per 10 seconds.', {
      retryAfterMs: decision.retryAfterMs,
    });
  }

  const verdict = await moderateChat(input.text);
  if (!verdict.allowed) {
    throw unprocessable('message_rejected', verdict.reason || 'Message was rejected by moderation.');
  }

  const stored = await ChatMessage.create({
    matchId: input.matchId,
    userId: new Types.ObjectId(input.userId),
    userName: input.userName,
    text: input.text,
    moderatedBy: verdict.source === 'llm' ? 'llm' : 'fallback',
  });

  const view: ChatView = {
    id: String(stored._id),
    matchId: input.matchId,
    userId: input.userId,
    userName: input.userName,
    text: input.text,
    createdAt: stored.createdAt?.toISOString() ?? new Date().toISOString(),
  };

  eventBus.publishEvent(input.matchId, {
    type: 'chat',
    matchId: input.matchId,
    message: {
      id: view.id,
      userId: view.userId,
      userName: view.userName,
      text: view.text,
      createdAt: view.createdAt,
    },
  });

  return view;
}

export async function listChatMessages(matchId: string, limit = 50): Promise<ChatView[]> {
  const docs = await ChatMessage.find({ matchId }).sort({ createdAt: -1 }).limit(limit).lean();
  return docs
    .map((doc) => ({
      id: String(doc._id),
      matchId: doc.matchId,
      userId: String(doc.userId),
      userName: doc.userName,
      text: doc.text,
      createdAt: new Date(doc.createdAt ?? Date.now()).toISOString(),
    }))
    .reverse();
}
