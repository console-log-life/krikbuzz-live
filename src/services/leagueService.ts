import { Types } from 'mongoose';
import { League, type LeagueDoc } from '../models/league.js';
import { Prediction } from '../models/prediction.js';
import { buildLeaderboard, type LeaderboardRow } from '../core/predictions.js';
import {
  MAX_LEAGUES_PER_FAN,
  MAX_LEAGUE_MEMBERS,
  generateCode,
  normaliseCode,
} from '../core/leagueCodes.js';
import { conflict, forbidden, notFound } from '../util/errors.js';
import { logger } from '../util/logger.js';

export interface LeagueView {
  id: string;
  name: string;
  code: string;
  ownerId: string;
  ownerName: string;
  memberCount: number;
  isOwner: boolean;
  joinedAt: string | null;
}

export interface LeagueMemberView {
  userId: string;
  userName: string;
  joinedAt: string;
  isOwner: boolean;
}

type LeagueRecord = LeagueDoc & { _id: Types.ObjectId };

function viewFor(league: LeagueRecord, userId: string): LeagueView {
  const member = league.members.find((entry) => String(entry.userId) === userId);
  return {
    id: String(league._id),
    name: league.name,
    code: league.code,
    ownerId: String(league.ownerId),
    ownerName: league.ownerName,
    memberCount: league.members.length,
    isOwner: String(league.ownerId) === userId,
    joinedAt: member ? new Date(member.joinedAt).toISOString() : null,
  };
}

export function membersOf(league: LeagueRecord): LeagueMemberView[] {
  return [...league.members]
    .sort((a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime())
    .map((member) => ({
      userId: String(member.userId),
      userName: member.userName,
      joinedAt: new Date(member.joinedAt).toISOString(),
      isOwner: String(member.userId) === String(league.ownerId),
    }));
}

export function isMember(league: LeagueRecord, userId: string): boolean {
  return league.members.some((member) => String(member.userId) === userId);
}

async function loadLeague(leagueId: string): Promise<LeagueRecord> {
  if (!Types.ObjectId.isValid(leagueId)) throw notFound('That league does not exist.');
  const league = await League.findById(leagueId).lean();
  if (!league) throw notFound('That league does not exist.');
  return league as LeagueRecord;
}

/** Loads a league the caller belongs to, or refuses with a 403. */
export async function loadLeagueForMember(
  leagueId: string,
  userId: string,
): Promise<LeagueRecord> {
  const league = await loadLeague(leagueId);
  if (!isMember(league, userId)) {
    throw forbidden('You are not a member of this league.');
  }
  return league;
}

async function assertRoom(userId: string): Promise<void> {
  const count = await League.countDocuments({ 'members.userId': new Types.ObjectId(userId) });
  if (count >= MAX_LEAGUES_PER_FAN) {
    throw conflict(
      'league_limit_reached',
      `You can be in at most ${MAX_LEAGUES_PER_FAN} leagues. Leave one to join another.`,
    );
  }
}

/**
 * Creates a league with the caller as owner and first member.
 *
 * The code is random; a collision with an existing one is caught by the unique
 * index and retried, which is cheaper and safer than checking first.
 */
export async function createLeague(
  userId: string,
  userName: string,
  name: string,
): Promise<LeagueView> {
  await assertRoom(userId);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateCode();
    try {
      const created = await League.create({
        name,
        code,
        ownerId: new Types.ObjectId(userId),
        ownerName: userName,
        members: [{ userId: new Types.ObjectId(userId), userName, joinedAt: new Date() }],
      });
      logger.info('league created', { leagueId: String(created._id), code });
      return viewFor(created.toObject() as LeagueRecord, userId);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) continue;
      throw err;
    }
  }
  throw conflict('code_unavailable', 'Could not allocate a join code. Try again.');
}

export async function joinLeague(
  userId: string,
  userName: string,
  code: string,
): Promise<LeagueView> {
  const league = (await League.findOne({ code: normaliseCode(code) }).lean()) as LeagueRecord | null;
  if (!league) throw notFound('No league has that code.');

  if (isMember(league, userId)) {
    throw conflict('already_member', 'You are already in this league.');
  }
  if (league.members.length >= MAX_LEAGUE_MEMBERS) {
    throw conflict('league_full', `This league already has ${MAX_LEAGUE_MEMBERS} members.`);
  }
  await assertRoom(userId);

  // Guarded by the member count, so two fans racing for the last place cannot
  // both get in.
  const updated = (await League.findOneAndUpdate(
    { _id: league._id, [`members.${MAX_LEAGUE_MEMBERS - 1}`]: { $exists: false } },
    { $addToSet: { members: { userId: new Types.ObjectId(userId), userName, joinedAt: new Date() } } },
    { new: true },
  ).lean()) as LeagueRecord | null;

  if (!updated) throw conflict('league_full', `This league already has ${MAX_LEAGUE_MEMBERS} members.`);
  return viewFor(updated, userId);
}

export async function listLeagues(userId: string): Promise<LeagueView[]> {
  const leagues = (await League.find({ 'members.userId': new Types.ObjectId(userId) })
    .sort({ createdAt: 1 })
    .lean()) as LeagueRecord[];
  return leagues.map((league) => viewFor(league, userId));
}

export async function getLeague(leagueId: string, userId: string): Promise<{
  league: LeagueView;
  members: LeagueMemberView[];
}> {
  const league = await loadLeagueForMember(leagueId, userId);
  return { league: viewFor(league, userId), members: membersOf(league) };
}

export async function renameLeague(
  leagueId: string,
  userId: string,
  name: string,
): Promise<LeagueView> {
  const league = await loadLeague(leagueId);
  if (String(league.ownerId) !== userId) throw forbidden('Only the owner can rename this league.');

  const updated = (await League.findByIdAndUpdate(
    leagueId,
    { $set: { name } },
    { new: true },
  ).lean()) as LeagueRecord;
  return viewFor(updated, userId);
}

/**
 * Removes a member.
 *
 * A fan may always remove themselves. The owner may remove anyone else. When the
 * owner leaves, the league passes to whoever joined first; when the last member
 * leaves, the league is deleted rather than left as an orphan.
 */
export async function removeMember(
  leagueId: string,
  callerId: string,
  memberId: string,
): Promise<{ removed: boolean; deleted: boolean }> {
  const league = await loadLeague(leagueId);
  const isOwner = String(league.ownerId) === callerId;
  if (callerId !== memberId && !isOwner) {
    throw forbidden('Only the owner can remove another member.');
  }
  if (!isMember(league, memberId)) throw notFound('That fan is not in this league.');

  const remaining = league.members.filter((member) => String(member.userId) !== memberId);
  if (remaining.length === 0) {
    await League.deleteOne({ _id: league._id });
    logger.info('league deleted', { leagueId });
    return { removed: true, deleted: true };
  }

  const update: Record<string, unknown> = {
    $pull: { members: { userId: new Types.ObjectId(memberId) } },
  };
  if (String(league.ownerId) === memberId) {
    const heir = [...remaining].sort(
      (a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
    )[0]!;
    update['$set'] = { ownerId: heir.userId, ownerName: heir.userName };
  }
  await League.updateOne({ _id: league._id }, update);
  return { removed: true, deleted: false };
}

/**
 * One league's standings for one match.
 *
 * Computed from the members' own scored predictions with the same aggregation
 * and the same tie-break as the main leaderboard, so a fan's points are
 * identical in both places by construction.
 */
export async function leagueLeaderboard(
  league: LeagueRecord,
  matchId: string,
): Promise<LeaderboardRow[]> {
  const memberIds = league.members.map((member) => new Types.ObjectId(String(member.userId)));
  if (memberIds.length === 0) return [];

  const rows = await Prediction.aggregate<{
    _id: Types.ObjectId;
    userName: string;
    points: number;
    predictions: number;
    firstPredictionAt: Date;
  }>([
    { $match: { matchId, userId: { $in: memberIds } } },
    {
      $group: {
        _id: '$userId',
        userName: { $last: '$userName' },
        points: { $sum: '$points' },
        predictions: { $sum: 1 },
        firstPredictionAt: { $min: '$createdAt' },
      },
    },
  ]);

  return buildLeaderboard(
    rows.map((row) => ({
      userId: String(row._id),
      userName: row.userName,
      points: row.points,
      predictions: row.predictions,
      firstPredictionAt: new Date(row.firstPredictionAt ?? 0).getTime(),
    })),
  );
}

/** Every league holding at least one of these fans, for the live push. */
export async function leaguesWithMembers(userIds: readonly string[]): Promise<LeagueRecord[]> {
  const ids = userIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
  if (ids.length === 0) return [];
  return (await League.find({ 'members.userId': { $in: ids } }).lean()) as LeagueRecord[];
}

export { viewFor as leagueView };
