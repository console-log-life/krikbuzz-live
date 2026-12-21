import { buildLeaderboard } from '../core/predictions.js';
import { League } from '../models/league.js';
import { eventBus } from '../bus/eventBus.js';
import { logger } from '../util/logger.js';
import { leaderboardRows } from './predictionService.js';

/**
 * Pushes every affected private league's standings after an over is scored.
 *
 * One aggregation for the whole match, filtered per league in memory, so the
 * cost does not grow with the number of leagues and a fan's points are the same
 * number in their league as on the main board. Each league's message is
 * addressed to its members: fans who are not connected receive nothing, and
 * nobody learns about a league they are not in.
 *
 * This runs after the over has been scored and the main leaderboard pushed, so
 * it is never between a ball and the people watching.
 */
export async function publishLeagueLeaderboards(matchId: string): Promise<number> {
  const rows = await leaderboardRows(matchId);
  if (rows.length === 0) return 0;

  const participants = rows.map((row) => row.userId);
  const leagues = await League.find({ 'members.userId': { $in: participants } }).lean();
  if (leagues.length === 0) return 0;

  let published = 0;
  for (const league of leagues) {
    const memberIds = new Set(league.members.map((member) => String(member.userId)));
    const entries = buildLeaderboard(rows.filter((row) => memberIds.has(row.userId)));

    eventBus.publishToUsers(matchId, [...memberIds], {
      type: 'league_leaderboard',
      matchId,
      leagueId: String(league._id),
      leagueName: league.name,
      entries,
    });
    published += 1;
  }

  logger.debug('league leaderboards pushed', { matchId, leagues: published });
  return published;
}
