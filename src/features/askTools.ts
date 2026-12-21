import {
  batterLines,
  bowlerLines,
  chaseMath,
  formatOvers,
  round2,
  snapshot,
  type ScoreState,
} from '../core/scoreboard.js';
import type { MatchStats } from '../services/statsService.js';

export interface ToolResult {
  /** The numbers the answer is allowed to use. */
  data: Record<string, unknown>;
  /** A complete answer built from the data, with no model involved. */
  template: string;
}

export interface StatTool {
  name: string;
  description: string;
  /** Parameter names the model may supply, with a plain-language hint. */
  params: Record<string, string>;
  run(stats: MatchStats, args: Record<string, unknown>): ToolResult;
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

function int(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = Number(args[key]);
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

function currentState(stats: MatchStats): ScoreState {
  return (
    stats.states[stats.currentInnings] ??
    stats.states[1] ?? {
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      extras: 0,
      fours: 0,
      sixes: 0,
      batters: {},
      bowlers: {},
    }
  );
}

/** Finds a player by a loose name match, so "Deshmukh" resolves to "R. Deshmukh". */
function matchName(candidates: string[], query: string): string | null {
  if (!query) return null;
  const needle = query.toLowerCase().replace(/[^a-z ]/g, '').trim();
  if (!needle) return null;
  const exact = candidates.find((name) => name.toLowerCase() === query.toLowerCase());
  if (exact) return exact;
  const partial = candidates.find((name) => {
    const plain = name.toLowerCase().replace(/[^a-z ]/g, '').trim();
    return plain.includes(needle) || needle.includes(plain);
  });
  return partial ?? null;
}

export const STAT_TOOLS: StatTool[] = [
  {
    name: 'current_score',
    description: 'Runs, wickets, overs and run rate for the innings in progress.',
    params: {},
    run(stats) {
      const state = currentState(stats);
      const score = snapshot(state);
      return {
        data: {
          battingTeam: stats.battingTeam,
          innings: stats.currentInnings,
          runs: score.runs,
          wickets: score.wickets,
          overs: score.overs,
          runRate: score.runRate,
        },
        template: `${stats.battingTeam} are ${score.runs}/${score.wickets} after ${score.overs} overs, a run rate of ${score.runRate}.`,
      };
    },
  },
  {
    name: 'top_scorers',
    description: 'The highest run scorers in the innings in progress.',
    params: { limit: 'how many batters to list, default 3' },
    run(stats, args) {
      const limit = Math.min(Math.max(int(args, 'limit', 3), 1), 11);
      const lines = batterLines(currentState(stats)).slice(0, limit);
      return {
        data: {
          batters: lines.map((b) => ({
            name: b.name,
            runs: b.runs,
            balls: b.balls,
            fours: b.fours,
            sixes: b.sixes,
            out: b.out,
          })),
        },
        template:
          lines.length === 0
            ? 'No batter has faced a ball in this innings yet.'
            : `Top scoring: ${lines
                .map((b) => `${b.name} ${b.runs} off ${b.balls}`)
                .join(', ')}.`,
      };
    },
  },
  {
    name: 'top_wicket_takers',
    description: 'The leading wicket takers in the innings in progress.',
    params: { limit: 'how many bowlers to list, default 3' },
    run(stats, args) {
      const limit = Math.min(Math.max(int(args, 'limit', 3), 1), 11);
      const lines = bowlerLines(currentState(stats))
        .filter((b) => b.legalBalls > 0)
        .slice(0, limit);
      return {
        data: {
          bowlers: lines.map((b) => ({
            name: b.name,
            wickets: b.wickets,
            runsConceded: b.runsConceded,
            overs: b.overs,
            economy: b.economy,
          })),
        },
        template:
          lines.length === 0
            ? 'No bowler has completed a delivery in this innings yet.'
            : `Leading bowlers: ${lines
                .map((b) => `${b.name} ${b.wickets} for ${b.runsConceded}`)
                .join(', ')}.`,
      };
    },
  },
  {
    name: 'batter_stats',
    description: "One batter's runs, balls faced, fours and sixes in this innings.",
    params: { player: 'batter name as it appears on the scorecard' },
    run(stats, args) {
      const state = currentState(stats);
      const name = matchName(Object.keys(state.batters), str(args, 'player'));
      if (!name) {
        return {
          data: { found: false, player: str(args, 'player') },
          template: `${str(args, 'player') || 'That player'} has not batted in this innings.`,
        };
      }
      const line = batterLines(state).find((b) => b.name === name);
      if (!line) {
        return { data: { found: false, player: name }, template: `${name} has not batted in this innings.` };
      }
      return {
        data: {
          found: true,
          name: line.name,
          runs: line.runs,
          balls: line.balls,
          fours: line.fours,
          sixes: line.sixes,
          strikeRate: line.strikeRate,
          out: line.out,
          dismissal: line.dismissal,
        },
        template: `${line.name} has ${line.runs} off ${line.balls} balls with ${line.fours} fours and ${line.sixes} sixes${line.out ? `, out ${String(line.dismissal).replace(/-/g, ' ')}` : ', not out'}.`,
      };
    },
  },
  {
    name: 'bowler_figures',
    description: "One bowler's overs, runs conceded, wickets and economy in this innings.",
    params: { player: 'bowler name as it appears on the scorecard' },
    run(stats, args) {
      const state = currentState(stats);
      const name = matchName(Object.keys(state.bowlers), str(args, 'player'));
      if (!name) {
        return {
          data: { found: false, player: str(args, 'player') },
          template: `${str(args, 'player') || 'That player'} has not bowled in this innings.`,
        };
      }
      const line = bowlerLines(state).find((b) => b.name === name);
      if (!line) {
        return { data: { found: false, player: name }, template: `${name} has not bowled in this innings.` };
      }
      return {
        data: {
          found: true,
          name: line.name,
          overs: line.overs,
          runsConceded: line.runsConceded,
          wickets: line.wickets,
          economy: line.economy,
        },
        template: `${line.name} has ${line.wickets} for ${line.runsConceded} from ${line.overs} overs, an economy of ${line.economy}.`,
      };
    },
  },
  {
    name: 'required_run_rate',
    description: 'Runs still needed, balls left and the required rate in a chase.',
    params: {},
    run(stats) {
      const state = currentState(stats);
      if (stats.currentInnings !== 2 || stats.target === null) {
        return {
          data: { chaseInProgress: false, innings: stats.currentInnings },
          template: 'There is no chase yet: this is the first innings, so no target has been set.',
        };
      }
      const chase = chaseMath(state, stats.target, stats.oversPerInnings);
      return {
        data: {
          chaseInProgress: true,
          target: stats.target,
          runsNeeded: chase.runsNeeded,
          ballsRemaining: chase.ballsRemaining,
          requiredRunRate: chase.requiredRunRate,
        },
        template: `${stats.battingTeam} need ${chase.runsNeeded} from ${chase.ballsRemaining} balls, a required rate of ${chase.requiredRunRate}.`,
      };
    },
  },
  {
    name: 'boundaries_count',
    description: 'How many fours and sixes have been hit in the innings in progress.',
    params: {},
    run(stats) {
      const state = currentState(stats);
      return {
        data: { fours: state.fours, sixes: state.sixes, boundaryRuns: state.fours * 4 + state.sixes * 6 },
        template: `This innings has ${state.fours} fours and ${state.sixes} sixes, worth ${state.fours * 4 + state.sixes * 6} runs.`,
      };
    },
  },
  {
    name: 'extras_breakdown',
    description: 'Extras conceded in the innings in progress, by type.',
    params: {},
    run(stats) {
      const balls = stats.currentBalls;
      const tally = { wide: 0, 'no-ball': 0, bye: 0, 'leg-bye': 0 } as Record<string, number>;
      for (const ball of balls) {
        if (ball.extras.type) tally[ball.extras.type] = (tally[ball.extras.type] ?? 0) + ball.extras.runs;
      }
      const total = Object.values(tally).reduce((a, b) => a + b, 0);
      return {
        data: { total, wides: tally['wide'], noBalls: tally['no-ball'], byes: tally['bye'], legByes: tally['leg-bye'] },
        template: `Extras total ${total}: ${tally['wide']} from wides, ${tally['no-ball']} from no-balls, ${tally['bye']} byes and ${tally['leg-bye']} leg-byes.`,
      };
    },
  },
  {
    name: 'last_balls',
    description: 'What happened on the most recent deliveries.',
    params: { n: 'how many deliveries to describe, default 6' },
    run(stats, args) {
      const n = Math.min(Math.max(int(args, 'n', 6), 1), 24);
      const recent = stats.currentBalls.slice(-n);
      return {
        data: {
          balls: recent.map((ball) => ({
            over: `${ball.over}.${ball.ballInOver}`,
            bowler: ball.bowler,
            batter: ball.batter,
            runsOffBat: ball.runsBat,
            extras: ball.extras,
            wicket: ball.wicket,
          })),
        },
        template:
          recent.length === 0
            ? 'No deliveries have been bowled in this innings yet.'
            : `Last ${recent.length} deliveries: ${recent
                .map((ball) =>
                  ball.wicket
                    ? 'W'
                    : ball.extras.type
                      ? `${ball.extras.runs}${ball.extras.type === 'wide' ? 'wd' : ball.extras.type === 'no-ball' ? 'nb' : ball.extras.type === 'bye' ? 'b' : 'lb'}`
                      : String(ball.runsBat),
                )
                .join(', ')}.`,
      };
    },
  },
  {
    name: 'partnership',
    description: 'The current unbroken partnership: runs added and balls faced.',
    params: {},
    run(stats) {
      const balls = stats.currentBalls;
      let lastWicketIndex = -1;
      for (let i = balls.length - 1; i >= 0; i -= 1) {
        if (balls[i]?.wicket) {
          lastWicketIndex = i;
          break;
        }
      }
      const since = balls.slice(lastWicketIndex + 1);
      const runs = since.reduce((sum, ball) => sum + ball.runsBat + ball.extras.runs, 0);
      const legal = since.filter((ball) => ball.isLegal).length;
      const last = balls[balls.length - 1];
      const pair = last ? [last.batter, last.nonStriker] : [];
      return {
        data: { runs, balls: legal, batters: pair, wicketsDown: currentState(stats).wickets },
        template:
          pair.length === 2
            ? `${pair[0]} and ${pair[1]} have added ${runs} runs off ${legal} balls in the current partnership.`
            : 'No partnership has started in this innings yet.',
      };
    },
  },
  {
    name: 'over_runs',
    description: 'Runs scored in one particular over, extras included.',
    params: { innings: 'innings number, 1 or 2', over: 'zero-based over number' },
    run(stats, args) {
      const innings = int(args, 'innings', stats.currentInnings);
      const over = int(args, 'over', 0);
      const balls = stats.allBalls.filter((ball) => ball.innings === innings && ball.over === over);
      const runs = balls.reduce((sum, ball) => sum + ball.runsBat + ball.extras.runs, 0);
      const wickets = balls.filter((ball) => ball.wicket).length;
      return {
        data: { innings, over, runs, wickets, deliveries: balls.length },
        template:
          balls.length === 0
            ? `Over ${over} of innings ${innings} has not been bowled yet.`
            : `Over ${over} of innings ${innings} went for ${runs} runs from ${balls.length} deliveries, with ${wickets} wickets.`,
      };
    },
  },
  {
    name: 'match_info',
    description: 'Teams, venue, format, status and the target if one has been set.',
    params: {},
    run(stats) {
      return {
        data: {
          match: stats.matchName,
          venue: stats.venue,
          status: stats.status,
          oversPerInnings: stats.oversPerInnings,
          innings: stats.currentInnings,
          battingTeam: stats.battingTeam,
          bowlingTeam: stats.bowlingTeam,
          target: stats.target,
        },
        template: `${stats.matchName} at ${stats.venue}: a ${stats.oversPerInnings} over game, currently innings ${stats.currentInnings} with ${stats.battingTeam} batting.`,
      };
    },
  },
];

export function findTool(name: string): StatTool | undefined {
  return STAT_TOOLS.find((tool) => tool.name === name);
}

/** The tool catalogue handed to the model when it picks one. */
export function toolCatalogue(): string {
  return STAT_TOOLS.map((tool) => {
    const params = Object.entries(tool.params)
      .map(([key, hint]) => `${key} (${hint})`)
      .join('; ');
    return `- ${tool.name}: ${tool.description}${params ? ` Arguments: ${params}.` : ' No arguments.'}`;
  }).join('\n');
}
