import type { BallPayload } from '../models/ball.js';
import type { LeaderboardRow } from '../core/predictions.js';

/**
 * A client advances its feed position from the `seq` of a "ball" message and
 * nothing else. Other message types that describe a particular delivery carry its
 * number too, for reference: "commentary" as `ballSeq`, "win_probability" as
 * `seq`. Neither is feed progress, and the client only ever moves its high-water
 * mark on a "ball".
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

/**
 * The chance each side wins, after the ball with this `seq`. This is a reading
 * about a delivery, not a position in the feed.
 */
export interface WinProbabilityMessage {
  type: 'win_probability';
  seq: number;
  matchId: string;
  battingTeamPct: number;
  bowlingTeamPct: number;
  innings: number;
  over: number;
  ballInOver: number;
  battingTeam: string;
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

/**
 * Sent to one socket only, after a reconnect that replayed enough balls to be
 * worth summarising. It describes the gap, so it carries no feed position.
 */
export interface CatchupMessage {
  type: 'catchup';
  matchId: string;
  fromSeq: number;
  toSeq: number;
  text: string;
  source: 'llm' | 'template';
  facts: Record<string, unknown>;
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
  | WinProbabilityMessage
  | CatchupMessage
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
