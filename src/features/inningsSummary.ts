import { batterLines, bowlerLines, snapshot } from '../core/scoreboard.js';
import type { InningsRuntime } from '../sim/engine.js';
import { completeOrFallback, parseJsonObject } from '../llm/index.js';
import { Ball } from '../models/ball.js';

export interface InningsSummary {
  highlights: string[];
  source: 'llm' | 'template';
}

const SYSTEM_PROMPT = [
  'You summarise one innings of a cricket match in exactly three highlights.',
  'Use ONLY the JSON facts given. Never invent names, numbers or events.',
  'Each highlight is one short sentence.',
  'Reply with JSON only: {"highlights": ["...", "...", "..."]}',
].join(' ');

/** Three highlights assembled from the innings data, with no model involved. */
export function templateHighlights(runtime: InningsRuntime, extras: {
  fours: number;
  sixes: number;
  wides: number;
}): string[] {
  const score = snapshot(runtime.state);
  const batters = batterLines(runtime.state);
  const bowlers = bowlerLines(runtime.state).filter((b) => b.legalBalls > 0);
  const topBatter = batters[0];
  const topBowler = bowlers[0];

  return [
    `${runtime.battingTeam.name} finished on ${score.runs}/${score.wickets} from ${score.overs} overs at ${score.runRate} an over.`,
    topBatter && topBatter.balls > 0
      ? `${topBatter.name} top scored with ${topBatter.runs} off ${topBatter.balls} balls.`
      : `No batter settled: the innings produced ${extras.fours} fours and ${extras.sixes} sixes.`,
    topBowler
      ? `${topBowler.name} was the pick of the bowlers with ${topBowler.wickets} for ${topBowler.runsConceded} from ${topBowler.overs} overs.`
      : `The bowling side conceded ${extras.wides} runs in wides.`,
  ];
}

/**
 * G2: a three-point summary of an innings, grounded in that innings' balls. Falls
 * back to the template version whenever the model is slow, absent or off-format.
 */
export async function summariseInnings(
  matchId: string,
  cycle: number,
  innings: number,
  runtime: InningsRuntime,
): Promise<InningsSummary> {
  const balls = await Ball.find({ matchId, cycle, innings })
    .select({ extras: 1, runsBat: 1, wicket: 1, batter: 1, bowler: 1 })
    .lean();

  const extras = {
    fours: runtime.state.fours,
    sixes: runtime.state.sixes,
    wides: balls.reduce(
      (sum, ball) => sum + (ball.extras?.type === 'wide' ? (ball.extras?.runs ?? 0) : 0),
      0,
    ),
  };

  const fallback = () => templateHighlights(runtime, extras);
  const score = snapshot(runtime.state);

  const facts = {
    innings,
    battingTeam: runtime.battingTeam.name,
    bowlingTeam: runtime.bowlingTeam.name,
    final: score,
    batters: batterLines(runtime.state)
      .filter((b) => b.balls > 0)
      .slice(0, 5)
      .map((b) => ({ name: b.name, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes })),
    bowlers: bowlerLines(runtime.state)
      .filter((b) => b.legalBalls > 0)
      .slice(0, 4)
      .map((b) => ({ name: b.name, wickets: b.wickets, runsConceded: b.runsConceded, overs: b.overs })),
    boundaries: { fours: extras.fours, sixes: extras.sixes },
    deliveries: balls.length,
  };

  const outcome = await completeOrFallback<string[]>(
    {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(facts) },
      ],
      json: true,
      temperature: 0.5,
      maxTokens: 260,
      timeoutMs: 6_000,
      label: 'innings_summary',
    },
    (raw) => {
      const parsed = parseJsonObject<{ highlights?: unknown }>(raw);
      if (!Array.isArray(parsed.highlights)) throw new Error('highlights missing');
      const lines = parsed.highlights
        .filter((line): line is string => typeof line === 'string' && line.trim().length > 0)
        .map((line) => line.trim());
      if (lines.length < 3) throw new Error('need exactly three highlights');
      return lines.slice(0, 3);
    },
    fallback,
  );

  return { highlights: outcome.value, source: outcome.source === 'llm' ? 'llm' : 'template' };
}
