import { Schema, model, type InferSchemaType } from 'mongoose';

const winProbabilitySchema = new Schema(
  {
    matchId: { type: String, required: true, index: true },
    /** The seq of the ball this reading follows. */
    ballSeq: { type: Number, required: true },
    cycle: { type: Number, required: true, default: 1 },
    innings: { type: Number, required: true },
    over: { type: Number, required: true },
    ballInOver: { type: Number, required: true },
    battingTeam: { type: String, required: true },
    battingTeamPct: { type: Number, required: true },
    bowlingTeamPct: { type: Number, required: true },
  },
  { timestamps: true, collection: 'win_probabilities', versionKey: false },
);

winProbabilitySchema.index({ matchId: 1, ballSeq: 1 }, { unique: true });
winProbabilitySchema.index({ matchId: 1, cycle: 1, ballSeq: 1 });

export type WinProbabilityDoc = InferSchemaType<typeof winProbabilitySchema>;

export const WinProbabilityReading = model('WinProbabilityReading', winProbabilitySchema);
