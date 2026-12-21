import type { BallPayload } from '../models/ball.js';
import { completeOrFallback } from '../llm/index.js';
import { checkNumbers } from './guardrail.js';
import { logger } from '../util/logger.js';

/** Below this, a fan has missed a couple of balls and does not need a recap. */
export const MIN_RECAP_BALLS = 6;

export interface CatchupFacts {
  fromSeq: number;
  toSeq: number;
  balls: number;
  legalBalls: number;
  runs: number;
  wickets: number;
  fours: number;
  sixes: number;
  extras: number;
  dismissals: { playerOut: string; kind: string }[];
  topScorer: { name: string; runs: number; balls: number } | null;
  topBowler: { name: string; wickets: number } | null;
  battingTeam: string;
  scoreAfter: { runs: number; wickets: number; overs: string };
  /** The batting side's chance before and after the gap, when known. */
  winProbabilityFrom: number | null;
  winProbabilityTo: number | null;
}

/**
 * Everything that happened while a fan was away, worked out from the balls
 * themselves. No model is involved in producing these numbers.
 */
export function buildCatchupFacts(
  balls: readonly BallPayload[],
  winProbabilityFrom: number | null = null,
  winProbabilityTo: number | null = null,
): CatchupFacts | null {
  if (balls.length === 0) return null;

  const first = balls[0] as BallPayload;
  const last = balls[balls.length - 1] as BallPayload;

  const batterRuns = new Map<string, { runs: number; balls: number }>();
  const bowlerWickets = new Map<string, number>();
  const dismissals: { playerOut: string; kind: string }[] = [];

  let runs = 0;
  let wickets = 0;
  let fours = 0;
  let sixes = 0;
  let extras = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    runs += ball.runsBat + ball.extras.runs;
    extras += ball.extras.runs;
    if (ball.isLegal) legalBalls += 1;
    if (ball.runsBat === 4) fours += 1;
    if (ball.runsBat === 6) sixes += 1;

    if (ball.extras.type !== 'wide') {
      const current = batterRuns.get(ball.batter) ?? { runs: 0, balls: 0 };
      current.runs += ball.runsBat;
      current.balls += 1;
      batterRuns.set(ball.batter, current);
    }

    if (ball.wicket) {
      wickets += 1;
      dismissals.push({ playerOut: ball.wicket.playerOut, kind: ball.wicket.kind });
      // A run-out is not the bowler's.
      if (ball.wicket.kind !== 'run-out') {
        bowlerWickets.set(ball.bowler, (bowlerWickets.get(ball.bowler) ?? 0) + 1);
      }
    }
  }

  const topScorerEntry = [...batterRuns.entries()].sort(
    (a, b) => b[1].runs - a[1].runs || a[1].balls - b[1].balls,
  )[0];
  const topBowlerEntry = [...bowlerWickets.entries()].sort((a, b) => b[1] - a[1])[0];

  return {
    fromSeq: first.seq - 1,
    toSeq: last.seq,
    balls: balls.length,
    legalBalls,
    runs,
    wickets,
    fours,
    sixes,
    extras,
    dismissals,
    topScorer:
      topScorerEntry && topScorerEntry[1].runs > 0
        ? { name: topScorerEntry[0], runs: topScorerEntry[1].runs, balls: topScorerEntry[1].balls }
        : null,
    topBowler: topBowlerEntry ? { name: topBowlerEntry[0], wickets: topBowlerEntry[1] } : null,
    battingTeam: last.battingTeam,
    scoreAfter: { runs: last.score.runs, wickets: last.score.wickets, overs: last.score.overs },
    winProbabilityFrom,
    winProbabilityTo,
  };
}

/** The recap a fan always gets, assembled from the facts with no model. */
export function templateRecap(facts: CatchupFacts): string {
  const parts: string[] = [
    `${facts.balls} balls, ${facts.runs} run${facts.runs === 1 ? '' : 's'}, ${facts.wickets} wicket${facts.wickets === 1 ? '' : 's'}.`,
  ];

  if (facts.fours > 0 || facts.sixes > 0) {
    const boundaries: string[] = [];
    if (facts.fours > 0) boundaries.push(`${facts.fours} four${facts.fours === 1 ? '' : 's'}`);
    if (facts.sixes > 0) boundaries.push(`${facts.sixes} six${facts.sixes === 1 ? '' : 'es'}`);
    parts.push(`${boundaries.join(' and ')} in that time.`);
  }

  if (facts.topScorer) {
    parts.push(`${facts.topScorer.name} made ${facts.topScorer.runs} off ${facts.topScorer.balls}.`);
  }

  if (facts.topBowler) {
    parts.push(
      `${facts.topBowler.name} took ${facts.topBowler.wickets} wicket${facts.topBowler.wickets === 1 ? '' : 's'}.`,
    );
  } else if (facts.dismissals.length > 0) {
    const first = facts.dismissals[0];
    if (first) parts.push(`${first.playerOut} fell ${first.kind.replace(/-/g, ' ')}.`);
  }

  parts.push(
    `${facts.battingTeam} are ${facts.scoreAfter.runs}/${facts.scoreAfter.wickets} after ${facts.scoreAfter.overs}.`,
  );

  if (facts.winProbabilityFrom !== null && facts.winProbabilityTo !== null) {
    parts.push(
      `Their win chance moved from ${facts.winProbabilityFrom}% to ${facts.winProbabilityTo}%.`,
    );
  }

  return `While you were away: ${parts.join(' ')}`;
}

const SYSTEM_PROMPT = [
  'You write a two sentence catch-up for a cricket fan who missed part of a match.',
  'Use ONLY the JSON facts you are given. Every number you write must appear in that',
  'JSON. Do not add context, opinions, predictions or anything about other matches.',
  'Plain text, no markdown, at most 45 words.',
].join(' ');

export interface Recap {
  text: string;
  facts: CatchupFacts;
  source: 'llm' | 'template';
}

/**
 * The recap as it is sent. The template version is always ready; the model is
 * only ever allowed to rephrase those same facts, and its wording is dropped if
 * it states a number the facts do not contain.
 */
export async function writeRecap(facts: CatchupFacts): Promise<Recap> {
  const template = templateRecap(facts);

  const outcome = await completeOrFallback<string>(
    {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(facts) },
      ],
      temperature: 0.4,
      maxTokens: 120,
      timeoutMs: 2_000,
      label: 'catchup_recap',
    },
    (text) => {
      const line = text.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ');
      if (line.length < 10) throw new Error('recap too short');
      return line;
    },
    () => template,
  );

  if (outcome.source !== 'llm') return { text: template, facts, source: 'template' };

  const check = checkNumbers(outcome.value, facts);
  if (!check.ok) {
    logger.warn('catch-up recap rejected by the guardrail', { unsupported: check.unsupported });
    return { text: template, facts, source: 'template' };
  }

  return { text: outcome.value, facts, source: 'llm' };
}
