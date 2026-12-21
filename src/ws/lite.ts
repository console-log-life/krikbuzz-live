import type { BallMessage, ServerMessage, WinProbabilityMessage } from './messages.js';

/**
 * Data Saver encoding.
 *
 * The contract fields stay exactly as they are named: a lite ball is still
 * `"type": "ball"` with an integer `"seq"`. Everything else is shortened — one or
 * two letter keys, codes instead of words, player positions instead of names, and
 * the three numbers the scoreboard needs instead of a formatted score object. The
 * client decodes it back into the same shape the rest of the app expects.
 */

export const EXTRA_CODES = ['none', 'wide', 'no-ball', 'bye', 'leg-bye'] as const;

export const WICKET_CODES = [
  'bowled',
  'caught',
  'lbw',
  'run-out',
  'stumped',
  'hit-wicket',
  'caught-and-bowled',
] as const;

export function extraCode(type: string | null): number {
  const index = EXTRA_CODES.indexOf((type ?? 'none') as (typeof EXTRA_CODES)[number]);
  return index < 0 ? 0 : index;
}

export function wicketCode(kind: string): number {
  const index = WICKET_CODES.indexOf(kind as (typeof WICKET_CODES)[number]);
  return index < 0 ? 0 : index;
}

/** Legal balls bowled, recovered from the "12.3" notation on the ball. */
export function legalBallsFromOvers(overs: string): number {
  const [completed, inOver] = overs.split('.');
  return Number(completed ?? 0) * 6 + Number(inOver ?? 0);
}

/** A player's position in the match roster, or their name if the roster is unknown. */
export type PlayerRef = number | string;

export interface LiteBallMessage {
  type: 'ball';
  seq: number;
  /** Innings, over, ball in over. */
  i: number;
  o: number;
  b: number;
  /** 1 when the delivery was legal. */
  l: 0 | 1;
  /** Runs off the bat, extra runs, extra type code. */
  r: number;
  x: number;
  xt: number;
  /** Wicket kind code and the player out, present only on a wicket. */
  w?: number;
  p?: PlayerRef;
  /** Batter, non-striker, bowler. */
  bt: PlayerRef;
  ns: PlayerRef;
  bo: PlayerRef;
  /** Runs, wickets, legal balls. Overs and run rate are derived by the client. */
  s: [number, number, number];
  /** Milliseconds since the epoch, so latency can still be measured. */
  t: number;
  /** Marks a ball replayed from the database on connect. */
  rp?: 1;
}

export interface LiteWinProbabilityMessage {
  type: 'win_probability';
  seq: number;
  /** The batting side's chance; the bowling side is the remainder. */
  pc: number;
  i: number;
}

export type RosterLookup = (name: string) => PlayerRef;

export function toLiteBall(message: BallMessage, player: RosterLookup): LiteBallMessage {
  const ball = message.ball;
  const lite: LiteBallMessage = {
    type: 'ball',
    seq: message.seq,
    i: ball.innings,
    o: ball.over,
    b: ball.ballInOver,
    l: ball.isLegal ? 1 : 0,
    r: ball.runsBat,
    x: ball.extras.runs,
    xt: extraCode(ball.extras.type),
    bt: player(ball.batter),
    ns: player(ball.nonStriker),
    bo: player(ball.bowler),
    s: [ball.score.runs, ball.score.wickets, legalBallsFromOvers(ball.score.overs)],
    t: Date.parse(ball.timestamp),
  };
  if (ball.wicket) {
    lite.w = wicketCode(ball.wicket.kind);
    lite.p = player(ball.wicket.playerOut);
  }
  if (message.replay) lite.rp = 1;
  return lite;
}

export function toLiteWinProbability(
  message: WinProbabilityMessage,
): LiteWinProbabilityMessage {
  return {
    type: 'win_probability',
    seq: message.seq,
    pc: message.battingTeamPct,
    i: message.innings,
  };
}

/**
 * The lite form of any message, or null when the message should not be sent to a
 * Data Saver client at all.
 */
export function toLite(message: ServerMessage, player: RosterLookup): object | null {
  switch (message.type) {
    case 'ball':
      return toLiteBall(message, player);
    case 'win_probability':
      return toLiteWinProbability(message);
    case 'commentary':
      // Only the deliveries worth a line on a metered connection.
      return message.notable
        ? { type: 'commentary', ballSeq: message.ballSeq, text: message.text, lang: message.lang }
        : null;
    default:
      return message;
  }
}
