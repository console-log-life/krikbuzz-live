/**
 * Join codes for private leagues.
 *
 * Six characters from an alphabet with nothing ambiguous in it: no 0 or O, no 1
 * or I, no lowercase. A code gets read down a phone or typed off a screenshot,
 * so the cost of a confusable pair is a fan who cannot join.
 */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const CODE_LENGTH = 6;

/** 32^6, about a thousand million: collisions are rare and handled anyway. */
export function generateCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    const index = Math.floor(random() * CODE_ALPHABET.length) % CODE_ALPHABET.length;
    code += CODE_ALPHABET[index];
  }
  return code;
}

/** Uppercases and strips spaces and dashes, so "ab c-d2 3" still joins ABCD23. */
export function normaliseCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isLeagueCode(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const code = normaliseCode(value);
  if (code.length !== CODE_LENGTH) return false;
  return [...code].every((character) => CODE_ALPHABET.includes(character));
}

/** Most members a league may hold, and most leagues one fan may be in. */
export const MAX_LEAGUE_MEMBERS = 50;
export const MAX_LEAGUES_PER_FAN = 10;

export const MIN_LEAGUE_NAME = 1;
export const MAX_LEAGUE_NAME = 40;
