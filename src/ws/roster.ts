import { Match } from '../models/match.js';
import { logger } from '../util/logger.js';
import type { PlayerRef } from './lite.js';

/**
 * Player names, by match, in a fixed order: the home squad then the away squad.
 *
 * Data Saver messages send a player's position in this list instead of their
 * name, and the roster is handed to the client once, in the `hello` message. A
 * name the roster does not contain is sent as the name itself, so the encoding
 * can never lose information.
 */
const rosters = new Map<string, string[]>();
const indexes = new Map<string, Map<string, number>>();
/** Home team name first, away second: innings 1 is the home side batting. */
const teamNames = new Map<string, [string, string]>();

export async function loadRoster(matchId: string): Promise<string[]> {
  const cached = rosters.get(matchId);
  if (cached) return cached;

  try {
    const match = await Match.findById(matchId).select({ teams: 1 }).lean();
    const home = match?.teams?.home?.players ?? [];
    const away = match?.teams?.away?.players ?? [];
    const roster = [...home, ...away];
    if (roster.length > 0) {
      rosters.set(matchId, roster);
      indexes.set(matchId, new Map(roster.map((name, index) => [name, index])));
      teamNames.set(matchId, [match?.teams?.home?.name ?? '', match?.teams?.away?.name ?? '']);
    }
    return roster;
  } catch (err) {
    logger.warn('roster not loaded', { matchId, error: (err as Error).message });
    return [];
  }
}

export function getRoster(matchId: string): string[] {
  return rosters.get(matchId) ?? [];
}

/** The two team names, so a compact ball needs to carry only the innings number. */
export function getTeams(matchId: string): [string, string] {
  return teamNames.get(matchId) ?? ['', ''];
}

/** A lookup that turns a name into its position, falling back to the name. */
export function rosterLookup(matchId: string): (name: string) => PlayerRef {
  const index = indexes.get(matchId);
  if (!index) return (name) => name;
  return (name) => index.get(name) ?? name;
}

/** Called when a match's squads change, such as a new cycle. */
export function clearRoster(matchId?: string): void {
  if (matchId) {
    rosters.delete(matchId);
    indexes.delete(matchId);
    teamNames.delete(matchId);
    return;
  }
  rosters.clear();
  indexes.clear();
  teamNames.clear();
}
