import { Schema, model, type InferSchemaType } from 'mongoose';
import { CODE_LENGTH, MAX_LEAGUE_NAME } from '../core/leagueCodes.js';

const memberSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    userName: { type: String, required: true },
    joinedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

/**
 * A private prediction league.
 *
 * A league holds nothing but its members: points come from the same scored
 * predictions as the main leaderboard, so the two can never disagree.
 */
const leagueSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: MAX_LEAGUE_NAME },
    code: { type: String, required: true, minlength: CODE_LENGTH, maxlength: CODE_LENGTH },
    ownerId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    ownerName: { type: String, required: true },
    members: { type: [memberSchema], default: [] },
  },
  { timestamps: true, collection: 'leagues', versionKey: false },
);

leagueSchema.index({ code: 1 }, { unique: true });
leagueSchema.index({ 'members.userId': 1 });

export type LeagueDoc = InferSchemaType<typeof leagueSchema>;

export const League = model('League', leagueSchema);
