import { Schema, model, type InferSchemaType } from 'mongoose';

const extrasSchema = new Schema(
  {
    type: { type: String, enum: ['wide', 'no-ball', 'bye', 'leg-bye', null], default: null },
    runs: { type: Number, required: true, default: 0 },
  },
  { _id: false },
);

const wicketSchema = new Schema(
  {
    kind: { type: String, required: true },
    playerOut: { type: String, required: true },
    bowlerCredited: { type: Boolean, required: true, default: true },
  },
  { _id: false },
);

const scoreSchema = new Schema(
  {
    runs: { type: Number, required: true },
    wickets: { type: Number, required: true },
    overs: { type: String, required: true },
    runRate: { type: Number, required: true },
  },
  { _id: false },
);

const ballSchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    /** Per-match, strictly increasing, never reused and never reset. */
    seq: { type: Number, required: true },
    cycle: { type: Number, required: true, default: 1 },
    innings: { type: Number, required: true },
    /** Zero-based: the ball displayed as "12.3" has over 12 and ballInOver 3. */
    over: { type: Number, required: true },
    ballInOver: { type: Number, required: true },
    isLegal: { type: Boolean, required: true },
    runsBat: { type: Number, required: true, default: 0 },
    extras: { type: extrasSchema, required: true, default: () => ({ type: null, runs: 0 }) },
    wicket: { type: wicketSchema, default: null },
    batter: { type: String, required: true },
    nonStriker: { type: String, required: true },
    bowler: { type: String, required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    timestamp: { type: Date, required: true, default: () => new Date() },
    /** Team score after this ball. */
    score: { type: scoreSchema, required: true },
  },
  { collection: 'balls', versionKey: false },
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1 });

export type BallDoc = InferSchemaType<typeof ballSchema> & { _id: import('mongoose').Types.ObjectId };

export const Ball = model('Ball', ballSchema);

/** The JSON shape of a ball in API responses and WebSocket messages. */
export interface BallPayload {
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsBat: number;
  extras: { type: string | null; runs: number };
  wicket: { kind: string; playerOut: string } | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  timestamp: string;
  score: { runs: number; wickets: number; overs: string; runRate: number };
}

export function toBallPayload(ball: Record<string, any>): BallPayload {
  return {
    matchId: ball.matchId,
    seq: ball.seq,
    cycle: ball.cycle ?? 1,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    runsBat: ball.runsBat ?? 0,
    extras: { type: ball.extras?.type ?? null, runs: ball.extras?.runs ?? 0 },
    wicket: ball.wicket
      ? { kind: ball.wicket.kind, playerOut: ball.wicket.playerOut }
      : null,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    timestamp: new Date(ball.timestamp).toISOString(),
    score: {
      runs: ball.score?.runs ?? 0,
      wickets: ball.score?.wickets ?? 0,
      overs: ball.score?.overs ?? '0.0',
      runRate: ball.score?.runRate ?? 0,
    },
  };
}
