import type { Ball, WinProbabilityPoint } from './types';

/**
 * Data Saver decoding.
 *
 * Mirrors `src/ws/lite.ts` on the server. A lite ball still arrives as
 * `"type": "ball"` with an integer `"seq"`; everything else is short keys and
 * codes. Decoding happens here, at the edge of the feed, so every component below
 * keeps working with the same `Ball` shape it always had.
 */

const EXTRA_CODES = ['none', 'wide', 'no-ball', 'bye', 'leg-bye'] as const;

const WICKET_CODES = [
  'bowled',
  'caught',
  'lbw',
  'run-out',
  'stumped',
  'hit-wicket',
  'caught-and-bowled',
] as const;

export type PlayerRef = number | string;

export interface LiteBall {
  type: 'ball';
  seq: number;
  i: number;
  o: number;
  b: number;
  l: 0 | 1;
  r: number;
  x: number;
  xt: number;
  w?: number;
  p?: PlayerRef;
  bt: PlayerRef;
  ns: PlayerRef;
  bo: PlayerRef;
  s: [number, number, number];
  t: number;
  rp?: 1;
}

export interface LiteWinProbability {
  type: 'win_probability';
  seq: number;
  pc: number;
  i: number;
}

export interface LiteContext {
  matchId: string;
  /** Sent once in the `hello` message: the home squad then the away squad. */
  roster: string[];
  teams: [string, string];
}

/** A compact ball sends a squad position; an unknown roster falls back to the name. */
export function decodePlayer(ref: PlayerRef | undefined, roster: string[]): string {
  if (ref === undefined) return '';
  if (typeof ref === 'string') return ref;
  return roster[ref] ?? `Player ${ref}`;
}

export function formatOversFromLegalBalls(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRateFromScore(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

/** Spots a compact ball: the normal one carries a nested `ball` object instead. */
export function isLiteBall(message: Record<string, unknown>): boolean {
  return message['type'] === 'ball' && message['ball'] === undefined;
}

export function decodeLiteBall(lite: LiteBall, context: LiteContext): Ball {
  const [runs, wickets, legalBalls] = lite.s;
  const extraType = EXTRA_CODES[lite.xt] ?? 'none';

  return {
    matchId: context.matchId,
    seq: lite.seq,
    cycle: 1,
    innings: lite.i,
    over: lite.o,
    ballInOver: lite.b,
    isLegal: lite.l === 1,
    runsBat: lite.r,
    extras: { type: extraType === 'none' ? null : extraType, runs: lite.x },
    wicket:
      lite.w === undefined
        ? null
        : {
            kind: WICKET_CODES[lite.w] ?? 'bowled',
            playerOut: decodePlayer(lite.p, context.roster),
          },
    batter: decodePlayer(lite.bt, context.roster),
    nonStriker: decodePlayer(lite.ns, context.roster),
    bowler: decodePlayer(lite.bo, context.roster),
    battingTeam: lite.i === 1 ? context.teams[0] : context.teams[1],
    bowlingTeam: lite.i === 1 ? context.teams[1] : context.teams[0],
    timestamp: new Date(lite.t).toISOString(),
    score: {
      runs,
      wickets,
      overs: formatOversFromLegalBalls(legalBalls),
      runRate: runRateFromScore(runs, legalBalls),
    },
  };
}

/**
 * A compact reading carries only the percentage; the over and the batting side
 * come from the ball it belongs to, which has already arrived.
 */
export function decodeLiteWinProbability(
  lite: LiteWinProbability,
  ball: Ball | undefined,
): WinProbabilityPoint {
  return {
    seq: lite.seq,
    innings: lite.i,
    over: ball?.over ?? 0,
    ballInOver: ball?.ballInOver ?? 0,
    battingTeamPct: lite.pc,
    bowlingTeamPct: 100 - lite.pc,
    battingTeam: ball?.battingTeam ?? '',
  };
}

export function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}
