import type { BallPayload } from '../models/ball.js';
import type { LeaderboardRow } from '../core/predictions.js';

/**
 * Only "ball" messages carry `seq`. A client advances its feed position from
 * that field alone, so every other message type references a ball through
 * `ballSeq` instead and can never be mistaken for feed progress.
 */
export interface BallMessage {
  type: 'ball';
  seq: number;
  matchId: string;
  ball: BallPayload;
  /** Set while a reconnecting client is being caught up from the database. */
  replay?: boolean;
}

export interface CommentaryMessage {
  type: 'commentary';
  matchId: string;
  ballSeq: number;
  text: string;
  source: 'llm' | 'template';
}

export interface ChatMessageEvent {
  type: 'chat';
  matchId: string;
  message: { id: string; userId: string; userName: string; text: string; createdAt: string };
}

export interface LeaderboardMessage {
  type: 'leaderboard';
  matchId: string;
  entries: LeaderboardRow[];
}

export interface OverEndMessage {
  type: 'over_end';
  matchId: string;
  innings: number;
  over: number;
  runsInOver: number;
  bucket: string;
  score: { runs: number; wickets: number; overs: string; runRate: number };
}

export interface InningsSummaryMessage {
  type: 'innings_summary';
  matchId: string;
  innings: number;
  highlights: string[];
  source: 'llm' | 'template';
  score: { runs: number; wickets: number; overs: string; runRate: number };
}

export interface HelloMessage {
  type: 'hello';
  matchId: string;
  since: number;
  instanceId: string;
}

export interface SyncedMessage {
  type: 'synced';
  matchId: string;
  lastSeq: number;
  replayed: number;
}

export interface PongMessage {
  type: 'pong';
}

export interface ErrorMessage {
  type: 'error';
  error: { code: string; message: string };
}

export type ServerMessage =
  | BallMessage
  | CommentaryMessage
  | ChatMessageEvent
  | LeaderboardMessage
  | OverEndMessage
  | InningsSummaryMessage
  | HelloMessage
  | SyncedMessage
  | PongMessage
  | ErrorMessage;

/** Events that travel between instances over Redis. */
export type BusEvent = { matchId: string; payload: ServerMessage };
