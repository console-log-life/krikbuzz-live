import type { ExtraType, WicketKind } from '../core/scoreboard.js';

export type OutcomeKind =
  | 'dot'
  | 'one'
  | 'two'
  | 'three'
  | 'four'
  | 'six'
  | 'wicket'
  | 'wide'
  | 'no-ball'
  | 'bye'
  | 'leg-bye';

export interface WeightedOutcome {
  kind: OutcomeKind;
  weight: number;
}

/** Roughly T20-shaped: a dot or a single most balls, a boundary now and then. */
export const OUTCOME_WEIGHTS: readonly WeightedOutcome[] = [
  { kind: 'dot', weight: 34 },
  { kind: 'one', weight: 24 },
  { kind: 'two', weight: 8 },
  { kind: 'three', weight: 1.5 },
  { kind: 'four', weight: 11 },
  { kind: 'six', weight: 5.5 },
  { kind: 'wicket', weight: 5 },
  { kind: 'wide', weight: 4.5 },
  { kind: 'no-ball', weight: 1.5 },
  { kind: 'bye', weight: 1 },
  { kind: 'leg-bye', weight: 2.5 },
];

const WICKET_WEIGHTS: readonly { kind: WicketKind; weight: number }[] = [
  { kind: 'caught', weight: 40 },
  { kind: 'bowled', weight: 25 },
  { kind: 'lbw', weight: 15 },
  { kind: 'run-out', weight: 10 },
  { kind: 'stumped', weight: 6 },
  { kind: 'caught-and-bowled', weight: 2 },
  { kind: 'hit-wicket', weight: 2 },
];

export type Rng = () => number;

export function pickWeighted<T extends { weight: number }>(items: readonly T[], rng: Rng): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = rng() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return items[items.length - 1] as T;
}

export function pickOutcome(rng: Rng): OutcomeKind {
  return pickWeighted(OUTCOME_WEIGHTS, rng).kind;
}

export function pickWicketKind(rng: Rng): WicketKind {
  return pickWeighted(WICKET_WEIGHTS, rng).kind;
}

export interface DeliveryShape {
  isLegal: boolean;
  runsBat: number;
  extras: { type: ExtraType | null; runs: number };
  wicketKind: WicketKind | null;
}

/**
 * Turns an outcome into the numbers of a delivery.
 *
 * Wides and no-balls carry a one-run penalty plus anything run off them; byes and
 * leg-byes are legal deliveries whose runs belong to the team, not the batter.
 */
export function shapeDelivery(kind: OutcomeKind, rng: Rng): DeliveryShape {
  const none = { type: null, runs: 0 };
  switch (kind) {
    case 'dot':
      return { isLegal: true, runsBat: 0, extras: none, wicketKind: null };
    case 'one':
      return { isLegal: true, runsBat: 1, extras: none, wicketKind: null };
    case 'two':
      return { isLegal: true, runsBat: 2, extras: none, wicketKind: null };
    case 'three':
      return { isLegal: true, runsBat: 3, extras: none, wicketKind: null };
    case 'four':
      return { isLegal: true, runsBat: 4, extras: none, wicketKind: null };
    case 'six':
      return { isLegal: true, runsBat: 6, extras: none, wicketKind: null };
    case 'wicket':
      return { isLegal: true, runsBat: 0, extras: none, wicketKind: pickWicketKind(rng) };
    case 'wide': {
      // Mostly a single wide; occasionally runs are taken as well.
      const extra = rng() < 0.12 ? 1 + Math.floor(rng() * 2) : 0;
      return { isLegal: false, runsBat: 0, extras: { type: 'wide', runs: 1 + extra }, wicketKind: null };
    }
    case 'no-ball': {
      // The penalty is an extra; anything hit off it still counts to the batter.
      const offBat = rng() < 0.45 ? [1, 2, 4, 6][Math.floor(rng() * 4)] ?? 1 : 0;
      return {
        isLegal: false,
        runsBat: offBat,
        extras: { type: 'no-ball', runs: 1 },
        wicketKind: null,
      };
    }
    case 'bye': {
      const runs = rng() < 0.75 ? 1 : 4;
      return { isLegal: true, runsBat: 0, extras: { type: 'bye', runs }, wicketKind: null };
    }
    case 'leg-bye': {
      const runs = rng() < 0.8 ? 1 : 2;
      return { isLegal: true, runsBat: 0, extras: { type: 'leg-bye', runs }, wicketKind: null };
    }
    default:
      return { isLegal: true, runsBat: 0, extras: none, wicketKind: null };
  }
}
