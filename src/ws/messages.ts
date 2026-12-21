import type { BallPayload } from '../models/ball.js';
import type { LeaderboardRow } from '../core/predictions.js';
import type { Lang } from '../features/commentaryTemplates.js';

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
  /** The language of this line. Fans only receive the one they picked. */
  lang: Lang;
  /** A wicket or a boundary: the lines a Data Saver client still receives. */
  notable: boolean;
}

/**
 * The crowd's reaction to the balls still open for reactions.
 *
 * Aggregated: at most one of these a second per match, however many fans are
 * tapping. `seq`, `counts` and `total` describe the newest ball; `balls` carries
 * every ball still inside the three-ball window, so a late tap on the previous
 * delivery reaches everyone too. `intensity` is 0-100, reactions a second over
 * the last ten seconds against a peak that decays 3% a second.
 */
export interface PulseMessage {
  type: 'pulse';
  matchId: string;
  seq: number;
  counts: Record<string, number>;
  intensity: number;
  total: number;
  balls: { seq: number; counts: Record<string, number> }[];
}

/**
 * A private league's standings, sent only to the members of that league who are
 * connected. Computed from the same scored predictions as the main leaderboard.
 */
export interface LeagueLeaderboardMessage {
  type: 'league_leaderboard';
  matchId: string;
  leagueId: string;
  leagueName: string;
  entries: LeaderboardRow[];
}

/**
 * Sent to a Data Saver client so it can show how much the mode has saved.
 * `full` is what the same messages would have cost in the normal format.
 */
export interface DataUsageMessage {
  type: 'data_usage';
  matchId: string;
  sent: number;
  full: number;
  savedPct: number;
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
  lang?: Lang;
  mode?: 'full' | 'lite';
  /** Squad names, home then away, sent only to a Data Saver client. */
  roster?: string[];
  /** Team names, home then away, sent only to a Data Saver client. */
  teams?: [string, string];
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

/** Sent to every socket just before a planned restart closes it. */
export interface ShutdownMessage {
  type: 'shutdown';
  matchId: string;
  message: string;
  reconnect: boolean;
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
  | PulseMessage
  | LeagueLeaderboardMessage
  | DataUsageMessage
  | ChatMessageEvent
  | LeaderboardMessage
  | OverEndMessage
  | InningsSummaryMessage
  | HelloMessage
  | SyncedMessage
  | PongMessage
  | ShutdownMessage
  | ErrorMessage;

/** Events that travel between instances over Redis. */
export type BusEvent = { matchId: string; payload: ServerMessage };
