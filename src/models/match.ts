import { Schema, model, type InferSchemaType } from 'mongoose';

export const MATCH_STATUSES = ['scheduled', 'live', 'paused', 'completed'] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

const teamSchema = new Schema(
  {
    name: { type: String, required: true },
    short: { type: String, required: true },
    players: { type: [String], required: true, default: [] },
  },
  { _id: false },
);

const matchSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    venue: { type: String, default: 'Krikbuzz Arena' },
    format: { type: String, default: 'T20' },
    oversPerInnings: { type: Number, required: true, default: 20 },
    status: { type: String, enum: MATCH_STATUSES, default: 'live', required: true },
    /**
     * Incremented every time the demo match restarts. Ball sequence numbers keep
     * climbing across cycles; the cycle tells us which balls belong to the game
     * currently on screen.
     */
    cycle: { type: Number, required: true, default: 1 },
    teams: {
      home: { type: teamSchema, required: true },
      away: { type: teamSchema, required: true },
    },
    /** 1 or 2. Which innings the simulator is in right now. */
    currentInnings: { type: Number, required: true, default: 1 },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    target: { type: Number, default: null },
    result: { type: String, default: null },
    startedAt: { type: Date, default: () => new Date() },
    ballIntervalMs: { type: Number, required: true, default: 2500 },
  },
  { timestamps: true, collection: 'matches', versionKey: false, _id: false },
);

export type MatchDoc = InferSchemaType<typeof matchSchema> & { _id: string };

export const Match = model('Match', matchSchema);
