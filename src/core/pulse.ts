/**
 * Crowd Pulse: the maths behind the stadium noise meter.
 *
 * Pure functions only. Reactions themselves are counted elsewhere; everything
 * here is deterministic and unit-tested, so the number on the meter can be
 * explained rather than tuned by feel.
 */

/** The only reactions a fan may send. Anything else is rejected with a 400. */
export const REACTIONS = ['\u{1F525}', '\u{1F631}', '\u{1F44F}', '\u{1F602}', '\u{1F494}'] as const;

export type Reaction = (typeof REACTIONS)[number];

/** How many balls back a fan may still react to. */
export const REACTION_WINDOW_BALLS = 3;

/** The noise meter smooths over this much of the recent past. */
export const PULSE_WINDOW_MS = 10_000;

/**
 * A quiet crowd should not read as a full house. The peak used for scaling never
 * drops below this many reactions a second, so the first few taps of a match do
 * not pin the meter at 100.
 */
export const PEAK_FLOOR_PER_SECOND = 2;

/** At most one pulse message per match per second, however many fans tap. */
export const PULSE_INTERVAL_MS = 1_000;

export function isReaction(value: unknown): value is Reaction {
  return typeof value === 'string' && (REACTIONS as readonly string[]).includes(value);
}

/** Reactions a second over the smoothing window. */
export function ratePerSecond(times: readonly number[], now: number): number {
  const cutoff = now - PULSE_WINDOW_MS;
  let count = 0;
  for (const at of times) if (at > cutoff) count += 1;
  return count / (PULSE_WINDOW_MS / 1_000);
}

/**
 * The meter reading, 0-100, as this rate against the loudest the match has been.
 * Relative by design: a slow over in a tense chase should still look quieter
 * than the six that preceded it.
 */
export function intensityFrom(rate: number, peakRate: number): number {
  if (rate <= 0) return 0;
  const peak = Math.max(peakRate, PEAK_FLOOR_PER_SECOND);
  return Math.max(0, Math.min(100, Math.round((rate / peak) * 100)));
}

export type ReactionCounts = Partial<Record<Reaction, number>>;

/** Loudest reaction first, ties broken by the fixed emoji order, so it is stable. */
export function topReactions(
  counts: ReactionCounts,
  limit: number = REACTIONS.length,
): { emoji: Reaction; count: number }[] {
  return REACTIONS.map((emoji) => ({ emoji, count: counts[emoji] ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || REACTIONS.indexOf(a.emoji) - REACTIONS.indexOf(b.emoji))
    .slice(0, limit);
}

export function totalReactions(counts: ReactionCounts): number {
  let total = 0;
  for (const emoji of REACTIONS) total += counts[emoji] ?? 0;
  return total;
}

/**
 * Applies one fan's tap to a ball's counts.
 *
 * A fan has one reaction per ball: tapping a different emoji moves their vote,
 * tapping the same one again leaves everything as it was. Returns the counts to
 * apply as deltas, so the same logic drives the in-memory map and the Redis
 * hash without being written twice.
 */
export function reactionDelta(
  previous: Reaction | null,
  next: Reaction,
): { changed: boolean; increment: Reaction | null; decrement: Reaction | null } {
  if (previous === next) return { changed: false, increment: null, decrement: null };
  return { changed: true, increment: next, decrement: previous };
}

/** True when `seq` is still inside the window of balls fans may react to. */
export function isWithinWindow(seq: number, latestSeq: number): boolean {
  if (!Number.isInteger(seq) || seq < 1) return false;
  if (seq > latestSeq) return false;
  return seq > latestSeq - REACTION_WINDOW_BALLS;
}
